// The real stack for the acceptance walkthrough: built API and web, a throwaway PostgreSQL database
// and connectors with the simulated adapter. Needs `pnpm build`, DATABASE_URL (a role that may create
// databases) and the PostgreSQL client tools on PATH or in PG_BIN.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = resolve(fileURLToPath(import.meta.url), '../../../../..');
const apiDist = join(root, 'apps/api/dist');
const mockCli = join(root, 'apps/connector/dist/mock-cli.js');
const nextBin = createRequire(join(root, 'apps/web/package.json')).resolve('next/dist/bin/next');

/** It must never reach the server: it stands for the AI credentials of the machine. */
export const CANARY = `sk-ant-canary-${randomBytes(12).toString('hex')}`;

const freePort = () =>
  new Promise<number>((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });

const pgTool = (name: string) => join(process.env['PG_BIN'] ?? '', name);

const databaseUrl = (name: string) => {
  const url = new URL(process.env['DATABASE_URL'] as string);
  url.pathname = `/${name}`;
  return url.href;
};

export async function sql(database: string, query: string): Promise<string> {
  const { stdout } = await run(pgTool('psql'), [
    '-X',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    query,
    databaseUrl(database),
  ]);
  return stdout.trim().replaceAll('\r', '');
}

export const pg = async (tool: 'pg_dump' | 'pg_restore', args: string[]) =>
  (await run(pgTool(tool), args, { maxBuffer: 64 * 1024 * 1024 })).stdout;

export { databaseUrl };

export interface Running {
  child: ChildProcess;
  output: () => string;
  exit: Promise<number | null>;
}

const children = new Set<ChildProcess>();

function start(args: string[], env: NodeJS.ProcessEnv, cwd = root): Running {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  let text = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => (text += chunk.toString()));
  }
  const exit = new Promise<number | null>((done) =>
    child.on('exit', (code) => {
      children.delete(child);
      done(code);
    }),
  );
  return { child, output: () => text, exit };
}

export async function stop(running: Running | undefined): Promise<void> {
  if (!running || running.child.exitCode !== null) return;
  running.child.kill();
  await running.exit;
}

async function answers(url: string, running: Running): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (running.child.exitCode !== null) break;
    if (
      await fetch(url).then(
        () => true,
        () => false,
      )
    )
      return;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`${url} did not answer:\n${running.output()}`);
}

export async function createStack() {
  if (!process.env['DATABASE_URL']) throw new Error('Set DATABASE_URL.');
  const folder = await mkdtemp(join(tmpdir(), 'crewboard-acceptance-'));
  const suffix = randomBytes(5).toString('hex');
  const database = `crewboard_test_accept_${suffix}`;
  const restored = `${database}_restored`;
  const webPort = await freePort();
  const apiPort = await freePort();
  const origin = `http://localhost:${webPort}`;
  const secrets = {
    auth: randomBytes(32).toString('base64url'),
    webhook: randomBytes(32).toString('base64url'),
  };
  const apiEnv = (db: string): NodeJS.ProcessEnv => ({
    ...process.env,
    NODE_ENV: 'development',
    PUBLIC_BASE_URL: origin,
    API_HOST: '127.0.0.1',
    API_PORT: String(apiPort),
    DATABASE_URL: databaseUrl(db),
    AUTH_SECRET: secrets.auth,
    GITHUB_WEBHOOK_KEY: secrets.webhook,
    DEVICE_OFFLINE_AFTER_SECONDS: '30',
    LOG_LEVEL: 'warn',
  });

  await sql('postgres', `CREATE DATABASE ${database}`);
  await run(process.execPath, [join(root, 'packages/database/dist/migrate-cli.js')], {
    env: apiEnv(database),
  });

  let api: Running | undefined;
  const startApi = async (db: string) => {
    await stop(api);
    api = start([join(apiDist, 'server.js')], apiEnv(db));
    await answers(`http://127.0.0.1:${apiPort}/api/v1/me`, api);
  };
  await startApi(database);

  const webEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    API_URL: `http://127.0.0.1:${apiPort}`,
  };
  const web = start([nextBin, 'start', '-p', String(webPort)], webEnv, join(root, 'apps/web'));
  await answers(`${origin}/login`, web);

  const operator = async (db: string, args: string[]) =>
    (await run(process.execPath, [join(apiDist, 'operator-cli.js'), ...args], { env: apiEnv(db) }))
      .stdout;

  /** One machine: its own CREWBOARD_HOME, one repository folder and its own simulated scenario. */
  const machine = async (name: string) => {
    const home = join(folder, name, 'home');
    const repository = join(folder, name, 'private-checkout');
    const scenarioFile = join(folder, name, 'scenario.json');
    await mkdir(repository, { recursive: true });
    await mkdir(home);
    const scenario = async (value: object) => {
      await writeFile(`${scenarioFile}.tmp`, JSON.stringify(value));
      await rename(`${scenarioFile}.tmp`, scenarioFile);
    };
    await scenario({});
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'development',
      CREWBOARD_HOME: home,
      CREWBOARD_MOCK_SCENARIO: scenarioFile,
      ANTHROPIC_API_KEY: CANARY,
    };
    delete env['DATABASE_URL'];
    const cli = async (args: string[], input?: string) => {
      const running = start([mockCli, ...args], env);
      running.child.stdin?.end(input ?? '');
      const code = await running.exit;
      return { code, output: running.output() };
    };
    let connector: Running | undefined;
    return {
      name,
      home,
      repository,
      scenario,
      cli,
      async connect(args: string[] = []) {
        await stop(connector);
        connector = start([mockCli, 'start', ...args], env);
        return connector;
      },
      disconnect: () => stop(connector),
      connector: () => connector,
    };
  };

  return {
    origin,
    folder,
    database,
    restored,
    secrets,
    operator,
    machine,
    startApi,
    stopApi: () => stop(api),
    async destroy() {
      await Promise.all(
        [...children].map((child) => {
          const gone = new Promise((done) => child.on('exit', done));
          child.kill();
          return gone;
        }),
      );
      for (const name of [database, restored]) {
        await sql('postgres', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      }
      // The connector restricts who may read its folder: the owner can still delete it.
      await rm(folder, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
