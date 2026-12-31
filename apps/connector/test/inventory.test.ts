import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MockAdapter, type MockSession } from '@crewboard/adapter-mock';
import { HeartbeatRequestSchema, InventoryRequestSchema } from '@crewboard/protocol';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { collectInventory, contentOf, createAdapters, statusOf } from '../src/adapters.js';
import type { Context } from '../src/context.js';
import { writeCredentials } from '../src/credentials.js';
import { main } from '../src/main.js';
import { isPrivateFolder, preparePrivateFolder } from '../src/private-folder.js';
import type { Timing } from '../src/session.js';
import { start } from '../src/start.js';
import { openStore } from '../src/store.js';
import { apiError, fakeServer, type Answer, type Handler, type Received } from './fake-server.js';

vi.setConfig({ testTimeout: 60_000 });
const until = (check: () => void) => vi.waitFor(check, { timeout: 30_000, interval: 10 });

const HOST_ID = '5d0c2a8e-93c3-4f0e-8a51-7c0b8f1f9b22';
const FAST: Timing = {
  heartbeatMs: 20,
  retryMs: 5,
  maxRetryMs: 10,
  rotateRetryMs: 5,
  activeMs: 5,
  idleMs: 5,
  refreshMs: 60_000,
  ordersMs: 5,
  effectMs: 60_000,
};
const APPLIED: Answer = { status: 200, body: { schemaVersion: 1, applied: true } };
const NO_CONTENT: Answer = { status: 204 };

const session = (externalId: string, changes: Partial<MockSession> = {}): MockSession => ({
  externalId,
  kind: 'chat',
  agentType: 'claude',
  state: 'working',
  repositoryRef: 'demo',
  ...changes,
});

let base: string;
let folder: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'crewboard-test-')));
  folder = join(base, 'home');
  // Registered first, so it runs last: Windows does not delete files in use.
  onTestFinished(() => rm(base, { recursive: true, force: true }));
});

function context(createAdapters: Context['createAdapters'] = () => []) {
  const stop = new AbortController();
  const lines: string[] = [];
  const value: Context = {
    env: { CREWBOARD_HOME: folder },
    out: (text) => lines.push(text),
    err: (text) => lines.push(text),
    readLine: () => Promise.reject(new Error('not expected')),
    signal: stop.signal,
    createAdapters,
  };
  return { value, stop, output: () => lines.join('\n') };
}

const inventoriesOf = (received: readonly Received[]) =>
  received
    .filter(({ path }) => path === 'inventory')
    .map(({ body }) => InventoryRequestSchema.parse(JSON.parse(body)));

/** A paired machine that publishes `demo`. */
async function setUp(answer: Handler = () => APPLIED) {
  const server = await fakeServer((request) =>
    request.path === 'inventory' ? answer(request) : NO_CONTENT,
  );
  await preparePrivateFolder(folder);
  await writeCredentials(folder, {
    server: server.origin,
    orgId: '0b8f3c1e-6f0f-4a57-9d3c-0a1f5f7f2a11',
    hostId: HOST_ID,
    deviceToken: `cbd_${'a'.repeat(43)}`,
    rotateAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  await writeFile(
    join(folder, 'config.json'),
    JSON.stringify({ version: 1, repositories: [{ localRef: 'demo', path: base }] }),
    { mode: 0o600 },
  );
  const mock = new MockAdapter({ sessions: [session('a')] });
  const run = (timing: Partial<Timing> = {}) => {
    const io = context(() => [mock]);
    const running = start(io.value, 'monitor', { ...FAST, ...timing });
    const finished = running.catch(() => undefined);
    const stop = async () => {
      io.stop.abort();
      await finished;
    };
    onTestFinished(stop);
    return { ...io, stop, running };
  };
  return { server, mock, run, inventories: () => inventoriesOf(server.received) };
}

/** Enough turns of the loop for anything unexpected to have been sent. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('publishing', () => {
  it('registers the adapter, labelled and read-only, before its first inventory', async () => {
    const { server, mock, run, inventories } = await setUp();
    mock.update({
      capabilities: { listSessions: true, launch: true, sendMessage: true, cancel: true },
    });
    const { output } = run({ heartbeatMs: 60_000 });
    await until(() => expect(inventories()).toHaveLength(1));
    expect(server.paths().slice(0, 2)).toEqual(['heartbeat', 'inventory']);
    const heartbeat = HeartbeatRequestSchema.parse(JSON.parse(server.received[0]?.body ?? ''));
    expect(heartbeat.adapters).toEqual([
      {
        adapterType: 'mock',
        simulated: true,
        availability: {
          available: true,
          version: 'mock-1',
          versionTested: true,
          capabilities: { listSessions: true, launch: false, sendMessage: false, cancel: false },
        },
      },
    ]);
    expect(output()).toContain('SIMULATED');
  });

  it('sends only what changes, and everything after a while', async () => {
    const { mock, run, inventories } = await setUp();
    const { stop } = run();
    await until(() => expect(inventories()).toHaveLength(1));
    await aWhile();
    expect(inventories()).toHaveLength(1);
    mock.update({ sessions: [session('a', { state: 'done' })] });
    await until(() => expect(inventories()).toHaveLength(2));
    const [first, second] = inventories();
    expect([first?.sequence, second?.sequence]).toEqual([1, 2]);
    expect(second?.epoch).toBe(first?.epoch);
    expect(second?.inventory.sessions).toMatchObject([{ state: 'done' }]);
    await stop();
    run({ refreshMs: 0 });
    await until(() => expect(inventories().length).toBeGreaterThan(4));
    // The counter survives a restart.
    expect(inventories()[2]).toMatchObject({ epoch: first?.epoch, sequence: 3 });
  });

  it('never publishes other repositories', async () => {
    const { server, mock, run, inventories } = await setUp();
    const secret = session('secret', { repositoryRef: 'secret-project' });
    const unattributed = session('unattributed');
    delete unattributed.repositoryRef;
    mock.update({ sessions: [session('a'), secret, unattributed] });
    run();
    await until(() => expect(inventories()).toHaveLength(1));
    expect(inventories()[0]?.inventory).toMatchObject({
      sessions: [{ externalId: 'a' }],
      omissions: [],
    });
    expect(JSON.stringify(server.received)).not.toMatch(/secret|unattributed/);
    // Changes in them are not news either.
    mock.update({ sessions: [session('a'), { ...secret, state: 'done' }] });
    await aWhile();
    expect(inventories()).toHaveLength(1);
  });

  it('does not send a pending snapshot of a repository that was removed', async () => {
    const { server, mock, run, inventories } = await setUp();
    const store = openStore(folder);
    store.save(HOST_ID, 'mock', {
      observedAt: '2026-12-31T10:00:00.000Z',
      sessions: [
        {
          ...session('old', { repositoryRef: 'removed' }),
          observedAt: '2026-12-31T10:00:00.000Z',
        },
      ],
      omissions: [],
    });
    store.close();
    mock.update({ unavailable: 'runtime_unreachable' });
    run();
    await until(() => expect(inventories()).toHaveLength(1));
    expect(inventories()[0]?.inventory.sessions).toEqual([]);
    expect(JSON.stringify(server.received)).not.toContain('removed');
  });

  it('sends nothing when the runtime cannot be read, and says so in the heartbeat', async () => {
    const { server, mock, run, inventories } = await setUp();
    const { output } = run();
    await until(() => expect(inventories()).toHaveLength(1));
    mock.update({ unavailable: 'runtime_unreachable' });
    await until(() =>
      expect(server.received.at(-1)?.body).toContain('"reason":"runtime_unreachable"'),
    );
    await aWhile();
    expect(inventories()).toHaveLength(1);
    expect(output().match(/could not be read/g)).toHaveLength(1);

    // Empty and complete is something else, and it is sent.
    mock.update({ unavailable: undefined, sessions: [] });
    await until(() => expect(inventories()).toHaveLength(2));
    expect(inventories()[1]?.inventory).toMatchObject({ sessions: [], omissions: [] });
    expect(output()).toContain('can be read again');
  });

  it('without connection keeps only the last one, also after a restart', async () => {
    let online = false;
    const { mock, run, inventories } = await setUp(() => (online ? APPLIED : 'lost'));
    const { stop } = run();
    await until(() => expect(inventories().length).toBeGreaterThan(1));
    mock.update({ sessions: [session('a', { state: 'waiting_input' })] });
    await until(() =>
      expect(inventories().at(-1)?.inventory.sessions[0]?.state).toBe('waiting_input'),
    );
    await stop();
    const store = openStore(folder);
    const pending = store.last(HOST_ID, 'mock');
    store.close();
    expect(pending).toMatchObject({
      delivered: false,
      inventory: { sessions: [{ state: 'waiting_input' }] },
    });

    // The runtime is gone when the connector comes back, but the last snapshot still arrives.
    online = true;
    mock.update({ unavailable: 'not_installed' });
    const before = inventories().length;
    const { stop: stopAgain } = run();
    // Not by counting requests: a late one of the first run would pass for the delivery of this one.
    await until(() => {
      const saved = openStore(folder);
      try {
        expect(saved.last(HOST_ID, 'mock')?.delivered).toBe(true);
      } finally {
        saved.close();
      }
    });
    expect(inventories().length).toBeGreaterThan(before);
    await aWhile();
    const delivered = inventories().length;
    await aWhile();
    expect(inventories()).toHaveLength(delivered);
    // A request that was cut when stopping may arrive late, but it is the same snapshot.
    for (const inventory of inventories().slice(before)) {
      expect(inventory).toMatchObject({
        epoch: pending?.epoch,
        sequence: pending?.sequence,
        inventory: pending?.inventory,
      });
    }
    await stopAgain();
    const after = openStore(folder);
    expect(after.last(HOST_ID, 'mock')).toEqual({ ...pending, delivered: true });
    after.close();
  });

  it('starts another epoch if the server does not know it', async () => {
    const answers = [apiError(409, 'inventory_epoch_mismatch')];
    const { run, inventories } = await setUp(() => answers.shift() ?? APPLIED);
    const store = openStore(folder);
    for (let i = 0; i < 3; i += 1) {
      store.save(HOST_ID, 'mock', {
        observedAt: '2026-12-31T10:00:00.000Z',
        sessions: [],
        omissions: [],
      });
    }
    store.close();
    run();
    await until(() => expect(inventories()).toHaveLength(2));
    const [refused, accepted] = inventories();
    expect([refused?.sequence, accepted?.sequence]).toEqual([4, 1]);
    expect(accepted?.epoch).not.toBe(refused?.epoch);
    expect(accepted?.inventory).toEqual(refused?.inventory);
  });

  it('registers the adapter again and repeats the same inventory', async () => {
    const answers = [apiError(409, 'adapter_not_registered')];
    const { server, run, inventories } = await setUp(() => answers.shift() ?? APPLIED);
    run({ heartbeatMs: 60_000 });
    await until(() => expect(inventories()).toHaveLength(2));
    expect(server.paths()).toEqual(['heartbeat', 'inventory', 'heartbeat', 'inventory']);
    expect(inventories()[1]).toEqual(inventories()[0]);
  });

  it('keeps trying after an error of the server, and stops with a 401', async () => {
    const answers = [apiError(503, 'unavailable'), apiError(429, 'rate_limited'), APPLIED];
    const { mock, run, inventories } = await setUp(
      () => answers.shift() ?? apiError(401, 'unauthenticated'),
    );
    const { running, output } = run();
    await until(() => expect(inventories()).toHaveLength(3));
    expect(output().match(/could not be published/g)).toHaveLength(1);
    mock.update({ sessions: [] });
    await expect(running).rejects.toThrow('no longer accepts');
  });
});

describe('reading an adapter', () => {
  const config = { version: 1 as const, repositories: [{ localRef: 'demo', path: '/demo' }] };

  it('turns what it does not understand into an error, not into an empty list', async () => {
    const adapter = (listSessions: () => Promise<unknown>) =>
      Object.assign(new MockAdapter(), { listSessions, probe: listSessions }) as MockAdapter;
    for (const broken of [
      adapter(() => Promise.reject(new Error('C:\\private'))),
      adapter(() => Promise.resolve({ sessions: 'none' })),
    ]) {
      await expect(collectInventory(broken, config)).rejects.toMatchObject({
        code: 'unexpected_response',
      });
      expect((await statusOf(broken)).availability).toEqual({
        available: false,
        reason: 'unexpected_response',
      });
    }
  });

  it('compares inventories without the time or the order', async () => {
    const read = (sessions: MockSession[], now: string) =>
      collectInventory(new MockAdapter({ sessions, now: () => new Date(now) }), config);
    const first = contentOf(await read([session('a'), session('b')], '2026-12-31T10:00:00Z'));
    expect(contentOf(await read([session('b'), session('a')], '2026-12-31T11:00:00Z'))).toBe(first);
    expect(contentOf(await read([session('a')], '2026-12-31T10:00:00Z'))).not.toBe(first);
  });
});

describe('the local policy', () => {
  it('publishes nothing by default', async () => {
    const { value, output } = context();
    expect(await main(['repositories'], value)).toBe(0);
    expect(output()).toContain('nothing about your agents is published');
  });

  it('is changed only by the owner, in a private file', async () => {
    const [repository, executable] = [join(base, 'demo'), join(base, 'orca.exe')];
    await mkdir(repository);
    await writeFile(executable, '');
    const { value, output } = context(createAdapters);
    expect(await main(['repositories', 'add', repository, '--ref', 'demo'], value)).toBe(0);
    expect(await main(['orca', executable], value)).toBe(0);
    const saved = () => readFile(join(folder, 'config.json'), 'utf8').then(JSON.parse);
    const expected = {
      version: 1,
      orca: { executable },
      repositories: [{ localRef: 'demo', path: repository }],
    };
    expect(await saved()).toEqual(expected);
    if (process.platform !== 'win32') {
      expect((await stat(join(folder, 'config.json'))).mode & 0o777).toBe(0o600);
    }

    for (const refused of [
      ['repositories', 'add', repository, '--ref', 'demo'],
      ['repositories', 'add', repository, '--ref', 'another-name-for-the-same'],
      ['repositories', 'add', repository, '--ref', '../demo'],
      ['repositories', 'add', join(base, 'missing'), '--ref', 'missing'],
      ['repositories', 'remove', 'missing'],
      ['orca', join(base, 'missing.exe')],
    ]) {
      expect(await main(refused, value), refused.join(' ')).toBe(1);
    }
    expect(await saved()).toEqual(expected);

    expect(await main(['repositories', 'remove', 'demo'], value)).toBe(0);
    expect(await main(['orca', 'off'], value)).toBe(0);
    expect(await saved()).toEqual({ version: 1, repositories: [] });
    expect(output()).not.toContain('Usage');
  });

  it('says where Herdr is, with the Git of PATH', async () => {
    const name = process.platform === 'win32' ? 'git.exe' : 'git';
    const [executable, git] = [join(base, 'herdr.exe'), join(base, name)];
    await writeFile(executable, '');
    const { value, output } = context(createAdapters);
    value.env = { ...value.env, PATH: ['.', base].join(delimiter) };
    expect(await main(['herdr', executable], value)).toBe(1);
    expect(output()).toContain('Git was not found');

    // It cannot run, so it cannot say that it refuses embedded repositories.
    await writeFile(git, '');
    expect(await main(['herdr', executable, '--model', '--other'], value)).toBe(2);
    expect(await main(['herdr', executable, '--model=--other'], value)).toBe(1);
    expect(await main(['herdr', executable, '--max-open', '0'], value)).toBe(1);
    expect(output()).not.toContain('safe.bareRepository');
    const herdr = ['herdr', executable, '--model', 'haiku', '--max-open', '3'];
    expect(await main(herdr, value)).toBe(0);
    expect(output()).toContain('git config --global safe.bareRepository explicit');
    const saved = () => readFile(join(folder, 'config.json'), 'utf8').then(JSON.parse);
    expect(await saved()).toEqual({
      version: 1,
      repositories: [],
      herdr: { executable, git, model: 'haiku', maxOpen: 3 },
    });
    expect(createAdapters(await saved(), folder).map(({ id }) => id)).toEqual(['herdr']);

    const repository = join(base, 'demo');
    await mkdir(repository);
    expect(await main(['repositories', 'add', repository, '--ref', 'demo'], value)).toBe(0);
    const allow = ['control', 'demo', '--allow', 'launch_agent', '--agents', 'claude'];
    expect(await main(allow, value)).toBe(0);
    expect(output()).toContain('"demo" is not the root of a Git repository');

    expect(await main(['repositories', 'remove', 'demo'], value)).toBe(0);
    expect(await main(['herdr', 'off'], value)).toBe(0);
    expect(await saved()).toEqual({ version: 1, repositories: [] });
  });

  it('keeps the folder of the worktrees private', async () => {
    await setUp();
    const control = { allowed: ['launch_agent'], agentTypes: ['claude'] };
    await writeFile(
      join(folder, 'config.json'),
      JSON.stringify({
        version: 1,
        herdr: { executable: join(base, 'herdr.exe'), git: join(base, 'git.exe') },
        repositories: [{ localRef: 'demo', path: base, control }],
      }),
    );
    const worktrees = `${folder}-worktrees`;
    const started = async () => {
      const { value, stop, output } = context();
      const running = main(['start', '--control'], value);
      await Promise.race([running, until(() => expect(output()).toContain('Connected'))]);
      stop.abort();
      return { code: await running, output: output() };
    };
    expect((await started()).code).toBe(0);
    expect(await isPrivateFolder(worktrees)).toBe(true);

    await rm(worktrees, { recursive: true });
    await mkdir(worktrees);
    if (process.platform !== 'win32') await chmod(worktrees, 0o755);
    await writeFile(join(worktrees, 'file'), '');
    const refused = await started();
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('others may read it');
  });

  it('is refused whole if it has something unknown', async () => {
    const { server } = await setUp();
    await writeFile(
      join(folder, 'config.json'),
      JSON.stringify({ version: 1, repositories: [], repository: 'demo' }),
    );
    const { value, output } = context();
    expect(await main(['start'], value)).toBe(1);
    expect(output()).toContain('is not valid');
    expect(server.received).toEqual([]);
  });
});

describe('the local database', () => {
  it('is emptied by unpair, and the policy stays', async () => {
    const { run, inventories } = await setUp();
    const { stop } = run();
    await until(() => expect(inventories()).toHaveLength(1));
    await stop();
    expect(await main(['unpair'], context().value)).toBe(0);
    const store = openStore(folder);
    expect(store.last(HOST_ID, 'mock')).toBeNull();
    store.close();
    expect(await readFile(join(folder, 'config.json'), 'utf8')).toContain('demo');
  });

  it('is not used if it is damaged or newer', async () => {
    await mkdir(folder);
    await writeFile(join(folder, 'state.db'), 'not a database'.repeat(100));
    expect(() => openStore(folder)).toThrow('delete it');
    await rm(join(folder, 'state.db'));
    const db = new DatabaseSync(join(folder, 'state.db'));
    db.exec('PRAGMA user_version = 3');
    db.close();
    expect(() => openStore(folder)).toThrow('newer version');
  });
});
