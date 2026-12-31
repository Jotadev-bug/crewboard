import { execFile } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HeartbeatRequestSchema, PairRequestSchema } from '@crewboard/protocol';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Context } from '../src/context.js';
import { writeCredentials } from '../src/credentials.js';
import { main } from '../src/main.js';
import { isPrivateAcl, isPrivateFileAcl, preparePrivateFolder } from '../src/private-folder.js';
import { parseServer } from '../src/server.js';
import { retryDelay, type Timing } from '../src/session.js';
import { start } from '../src/start.js';
import { apiError, fakeServer, type Answer } from './fake-server.js';

// Each check of permissions starts processes on Windows, and a busy machine takes seconds.
vi.setConfig({ testTimeout: 60_000 });
const until = (check: () => void) => vi.waitFor(check, { timeout: 30_000, interval: 10 });

const run = promisify(execFile);
const isWindows = process.platform === 'win32';

const CODE = '7K3M-Q9TX-2BHD';
const TOKEN = `cbd_${'a'.repeat(43)}`;
const NEW_TOKEN = `cbd_${'b'.repeat(43)}`;
const ORG_ID = '0b8f3c1e-6f0f-4a57-9d3c-0a1f5f7f2a11';
const HOST_ID = '5d0c2a8e-93c3-4f0e-8a51-7c0b8f1f9b22';
const DAY_MS = 24 * 60 * 60 * 1_000;

const PAIRED: Answer = {
  status: 201,
  body: {
    schemaVersion: 1,
    hostId: HOST_ID,
    orgId: ORG_ID,
    organizationName: 'Acme',
    ownerDisplayName: 'Ada',
    deviceToken: TOKEN,
    rotateAfterSeconds: 2_592_000,
  },
};
const ROTATED: Answer = {
  status: 201,
  body: { schemaVersion: 1, deviceToken: NEW_TOKEN, rotateAfterSeconds: 2_592_000 },
};
const NO_CONTENT: Answer = { status: 204 };

const FAST: Timing = {
  heartbeatMs: 10,
  retryMs: 5,
  maxRetryMs: 10,
  rotateRetryMs: 5,
  activeMs: 5,
  idleMs: 5,
  refreshMs: 60_000,
  ordersMs: 5,
  effectMs: 60_000,
};

let base: string;
let folder: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'crewboard-test-')));
  folder = join(base, 'home');
  // Registered first, so it runs last: Windows does not delete files in use.
  onTestFinished(() => rm(base, { recursive: true, force: true }));
});

const credentialFile = () => join(folder, 'credentials.json');
const savedToken = async () =>
  (JSON.parse(await readFile(credentialFile(), 'utf8')) as { deviceToken: string }).deviceToken;

function context(overrides: Partial<Context> = {}) {
  const stop = new AbortController();
  const lines: string[] = [];
  const readLine = vi.fn(() => Promise.resolve(CODE));
  const value: Context = {
    env: { CREWBOARD_HOME: folder },
    out: (text) => lines.push(text),
    err: (text) => lines.push(text),
    readLine,
    signal: stop.signal,
    createAdapters: () => [],
    ...overrides,
  };
  return { value, stop, readLine, output: () => lines.join('\n') };
}

async function saveCredentials(server: string, rotateAt = Date.now() + 10 * DAY_MS) {
  await preparePrivateFolder(folder);
  await writeCredentials(folder, {
    server,
    orgId: ORG_ID,
    hostId: HOST_ID,
    deviceToken: TOKEN,
    rotateAt: new Date(rotateAt).toISOString(),
  });
}

/** Runs `start` in the background and stops it when the test ends. */
function startConnector() {
  const io = context();
  const running = start(io.value, 'monitor', FAST);
  const finished = running.catch(() => undefined);
  onTestFinished(async () => {
    io.stop.abort();
    await finished;
  });
  return { ...io, running };
}

describe('crewboard pair', () => {
  it('saves the credential and shows whose organization it is', async () => {
    const server = await fakeServer(() => PAIRED);
    const { value, output } = context({ readLine: () => Promise.resolve(' 7k3m q9tx-2bhd\r') });

    expect(await main(['pair', '--server', server.origin, '--label', 'Laptop'], value)).toBe(0);

    const request = server.received[0];
    expect(PairRequestSchema.parse(JSON.parse(request?.body ?? ''))).toMatchObject({
      code: CODE,
      label: 'Laptop',
    });
    expect(request?.headers.authorization).toBeUndefined();
    expect(JSON.parse(await readFile(credentialFile(), 'utf8'))).toEqual({
      version: 1,
      server: server.origin,
      orgId: ORG_ID,
      hostId: HOST_ID,
      deviceToken: TOKEN,
      rotateAt: expect.any(String) as string,
    });
    expect(output()).toContain('Acme');
    expect(output()).toContain('Ada');
    expect(output()).toContain('including your agents');
    expect(output()).not.toContain(TOKEN);
    expect(output()).not.toContain(CODE);
  });

  it('leaves the folder and the file readable only by the user', async () => {
    const server = await fakeServer(() => PAIRED);
    expect(await main(['pair', '--server', server.origin], context().value)).toBe(0);
    expect(await readdir(folder)).toEqual(['credentials.json']);

    if (isWindows) {
      for (const path of [folder, credentialFile()]) {
        const { stdout } = await run('icacls.exe', [path]);
        // One entry in all, and it is for this user.
        expect(stdout.match(/:\(/g)).toHaveLength(1);
        expect(stdout.toLowerCase()).toContain(`\\${userInfo().username.toLowerCase()}:(`);
      }
    } else {
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      expect((await stat(credentialFile())).mode & 0o777).toBe(0o600);
    }
  });

  // S-1-1-0 is Everyone, S-1-5-18 is SYSTEM and S-1-5-32-544 is Administrators, in any language.
  it.runIf(isWindows).each([[['S-1-1-0']], [['S-1-5-18', 'S-1-5-32-544']]])(
    'removes the explicit permissions of %j',
    async (others) => {
      const server = await fakeServer(() => PAIRED);
      await mkdir(folder);
      const own = `${userInfo().username}:(OI)(CI)F`;
      const grants = [own, ...others.map((sid) => `*${sid}:(OI)(CI)F`)];
      await run('icacls.exe', [folder, '/inheritance:r', '/grant', ...grants]);
      expect(await main(['pair', '--server', server.origin], context().value)).toBe(0);
      for (const path of [folder, credentialFile()]) {
        const { stdout } = await run('icacls.exe', [path]);
        expect(stdout.match(/:\(/g)).toHaveLength(1);
        expect(stdout.toLowerCase()).toContain(`\\${userInfo().username.toLowerCase()}:(`);
      }
    },
  );

  it('refuses if there is a credential, even a damaged one', async () => {
    const server = await fakeServer(() => PAIRED);
    await mkdir(folder);
    await writeFile(credentialFile(), 'damaged');
    const { value, readLine, output } = context();

    expect(await main(['pair', '--server', server.origin], value)).toBe(1);

    expect(output()).toContain('already paired');
    expect(readLine).not.toHaveBeenCalled();
    expect(server.received).toEqual([]);
  });

  it('refuses http outside localhost before asking for the code', async () => {
    const { value, readLine, output } = context();
    expect(await main(['pair', '--server', 'http://crewboard.example.com'], value)).toBe(1);
    expect(output()).toContain('must use https');
    expect(readLine).not.toHaveBeenCalled();
  });

  it('refuses a folder that it cannot protect, without sending the code', async () => {
    const server = await fakeServer(() => PAIRED);
    const occupied = join(base, 'occupied');
    await mkdir(occupied);
    await writeFile(join(occupied, 'notes.txt'), '');
    if (!isWindows) await chmod(occupied, 0o755);

    // The second one is inside a file.
    for (const home of [occupied, join(occupied, 'notes.txt', 'home')]) {
      const { value, readLine } = context({ env: { CREWBOARD_HOME: home } });
      expect(await main(['pair', '--server', server.origin], value)).toBe(1);
      expect(readLine).not.toHaveBeenCalled();
    }
    expect(server.received).toEqual([]);
  });

  it('refuses to run without certificate checks', async () => {
    const env = { CREWBOARD_HOME: folder, NODE_TLS_REJECT_UNAUTHORIZED: '0' };
    const { value, readLine } = context({ env });
    expect(await main(['pair', '--server', 'https://localhost'], value)).toBe(1);
    expect(readLine).not.toHaveBeenCalled();
  });

  it('does not send something that is not a code, nor repeat it', async () => {
    const server = await fakeServer(() => PAIRED);
    const { value, output } = context({ readLine: () => Promise.resolve('hunter2') });
    expect(await main(['pair', '--server', server.origin], value)).toBe(1);
    expect(server.received).toEqual([]);
    expect(output()).not.toContain('hunter2');
  });

  it('does not repeat a request whose answer was lost', async () => {
    const server = await fakeServer(() => 'lost');
    const { value, output } = context();
    expect(await main(['pair', '--server', server.origin], value)).toBe(1);
    expect(server.paths()).toEqual(['pair']);
    expect(output()).toContain('revoke it');
  });

  it('revokes the host if the credential cannot be saved', async () => {
    const server = await fakeServer(({ path }) => (path === 'pair' ? PAIRED : NO_CONTENT));
    const { value, output } = context({
      // Something takes the place of the temporary file after the checks.
      readLine: async () => {
        await mkdir(join(folder, 'credentials.json.tmp'));
        return CODE;
      },
    });
    expect(await main(['pair', '--server', server.origin], value)).toBe(1);
    expect(server.paths()).toEqual(['pair', 'unpair']);
    expect(server.received[1]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(output()).toContain('The host was revoked');
  });
});

describe('crewboard start', () => {
  it('sends heartbeats in monitor mode, without adapters', async () => {
    const server = await fakeServer(() => NO_CONTENT);
    await saveCredentials(server.origin);
    const { stop, running, output } = startConnector();
    await until(() => expect(server.received.length).toBeGreaterThan(2));
    stop.abort();
    await running;

    const [first] = server.received;
    expect(HeartbeatRequestSchema.parse(JSON.parse(first?.body ?? ''))).toMatchObject({
      mode: 'monitor',
      adapters: [],
    });
    expect(first?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(output().match(/Connected/g)).toHaveLength(1);
  });

  it('does not send the token to where a redirection points', async () => {
    const other = await fakeServer(() => NO_CONTENT);
    const server = await fakeServer(() => ({
      status: 307,
      headers: { location: `${other.origin}/api/v1/connector/heartbeat` },
    }));
    await saveCredentials(server.origin);
    startConnector();
    await until(() => expect(server.received.length).toBeGreaterThan(1));
    expect(other.received).toEqual([]);
  });

  it('stops with a 401 of the API and keeps the credential', async () => {
    const server = await fakeServer(() => apiError(401, 'unauthenticated'));
    await saveCredentials(server.origin);
    await expect(startConnector().running).rejects.toThrow('no longer accepts');
    expect(server.paths()).toEqual(['heartbeat']);
    expect(await savedToken()).toBe(TOKEN);
  });

  it('goes on after a 503, a 429, a 401 of a proxy and a cut connection', async () => {
    const answers: (Answer | 'lost')[] = [
      apiError(503, 'unavailable'),
      apiError(429, 'rate_limited'),
      { status: 401, body: 'Proxy login' },
      'lost',
    ];
    const server = await fakeServer(() => answers.shift() ?? NO_CONTENT);
    await saveCredentials(server.origin);
    const { output } = startConnector();
    await until(() => expect(output()).toContain('Connected'));
    expect(output().match(/Not connected/g)).toHaveLength(1);
    expect(output()).not.toContain('text of the server');
  });

  it('survives losing the answer of a rotation and saves the new token before using it', async () => {
    let rotations = 0;
    const savedWhenUsed: Promise<string>[] = [];
    const server = await fakeServer(({ path, headers }) => {
      if (path === 'rotate') return ++rotations === 1 ? 'lost' : ROTATED;
      if (headers.authorization === `Bearer ${NEW_TOKEN}`) savedWhenUsed.push(savedToken());
      return NO_CONTENT;
    });
    await saveCredentials(server.origin, Date.now() - 1);
    startConnector();
    await until(() => expect(savedWhenUsed.length).toBeGreaterThan(1));

    expect(await savedWhenUsed[0]).toBe(NEW_TOKEN);
    // In between, it kept working with the old token, and it stopped rotating.
    expect(server.paths().slice(0, 2)).toEqual(['rotate', 'heartbeat']);
    expect(server.received[1]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(rotations).toBe(2);
  });

  it('rotates if the saved date is impossibly far', async () => {
    const server = await fakeServer(({ path }) => (path === 'rotate' ? ROTATED : NO_CONTENT));
    await saveCredentials(server.origin, Date.now() + 400 * DAY_MS);
    startConnector();
    await until(() => expect(server.paths()).toContain('heartbeat'));
    expect(server.paths()[0]).toBe('rotate');
  });

  it('uses the token that another process saved', async () => {
    let accepted = TOKEN;
    const server = await fakeServer(({ headers }) =>
      headers.authorization === `Bearer ${accepted}`
        ? NO_CONTENT
        : apiError(401, 'unauthenticated'),
    );
    await saveCredentials(server.origin);
    startConnector();
    await until(() => expect(server.received.length).toBeGreaterThan(0));

    const saved = await readFile(credentialFile(), 'utf8');
    await writeFile(credentialFile(), saved.replace(TOKEN, NEW_TOKEN));
    accepted = NEW_TOKEN;
    await until(() =>
      expect(server.received.at(-1)?.headers.authorization).toBe(`Bearer ${NEW_TOKEN}`),
    );
  });

  it('does not move to another pairing that appears on the disk', async () => {
    let accepted = TOKEN;
    const server = await fakeServer(({ headers }) =>
      headers.authorization === `Bearer ${accepted}`
        ? NO_CONTENT
        : apiError(401, 'unauthenticated'),
    );
    await saveCredentials(server.origin);
    const { running } = startConnector();
    const stopped = expect(running).rejects.toThrow('paired again');
    await until(() => expect(server.received.length).toBeGreaterThan(0));

    const saved = await readFile(credentialFile(), 'utf8');
    const another = saved.replace(TOKEN, NEW_TOKEN).replace(ORG_ID, HOST_ID);
    await writeFile(credentialFile(), another);
    accepted = NEW_TOKEN;
    await stopped;
    const used = server.received.map(({ headers }) => headers.authorization);
    expect(used).not.toContain(`Bearer ${NEW_TOKEN}`);
  });

  it('refuses to start if others can read the credential', async () => {
    const server = await fakeServer(() => NO_CONTENT);
    await saveCredentials(server.origin);
    if (isWindows) {
      // S-1-1-0 is Everyone, in any language.
      await run('icacls.exe', [folder, '/grant', '*S-1-1-0:(OI)(CI)R']);
    } else {
      await chmod(credentialFile(), 0o640);
    }
    const { value, output } = context();
    expect(await main(['start'], value)).toBe(1);
    expect(output()).toContain(isWindows ? 'icacls' : 'chmod');
    expect(server.received).toEqual([]);
  });

  it.each(['credentials.json', 'config.json'])(
    'refuses to start if others can use only %s',
    async (name) => {
      const server = await fakeServer(() => NO_CONTENT);
      await saveCredentials(server.origin);
      const file = join(folder, name);
      if (name === 'config.json') {
        await writeFile(file, '{"version":1,"repositories":[]}', { mode: 0o600 });
      }
      if (isWindows) await run('icacls.exe', [file, '/grant', '*S-1-1-0:M']);
      else await chmod(file, 0o660);
      const { value, output } = context();
      expect(await main(['start'], value)).toBe(1);
      expect(output()).toContain(isWindows ? '/reset' : 'chmod 600');
      expect(server.received).toEqual([]);
    },
  );

  it('explains that the machine is not paired', async () => {
    const { value, output } = context();
    expect(await main(['start'], value)).toBe(1);
    expect(output()).toContain('not paired');
  });
});

describe('crewboard unpair', () => {
  it.each([
    ['confirms it', NO_CONTENT],
    ['answers that the token no longer works', apiError(401, 'unauthenticated')],
  ])('deletes the credential when the server %s', async (_, answer) => {
    const server = await fakeServer(() => answer);
    await saveCredentials(server.origin);
    const { value, output } = context();
    expect(await main(['unpair'], value)).toBe(0);
    expect(server.received[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(await readdir(folder)).toEqual([]);
    expect(output()).toContain('Unpaired');
  });

  it('deletes the credential without connection, and warns', async () => {
    const server = await fakeServer(() => NO_CONTENT);
    await saveCredentials(server.origin);
    await server.close();
    const { value, output } = context();
    expect(await main(['unpair'], value)).toBe(1);
    expect(await readdir(folder)).toEqual([]);
    expect(output()).toContain('Revoke it in the web');
  });

  it('deletes a damaged credential, and warns', async () => {
    await mkdir(folder);
    await writeFile(credentialFile(), '{}');
    const { value, output } = context();
    expect(await main(['unpair'], value)).toBe(1);
    expect(await readdir(folder)).toEqual([]);
    expect(output()).toContain('Revoke it in the web');
  });
});

describe('details', () => {
  it('shows the usage, without repeating what was typed', async () => {
    for (const args of [[], ['pair'], ['start', 'x'], ['pair', '--code', CODE]]) {
      const { value, output } = context();
      expect(await main(args, value)).toBe(2);
      expect(output()).toContain('Usage');
      expect(output()).not.toContain(CODE);
    }
  });

  it('accepts only origins', () => {
    expect(parseServer('https://Crew.example.com:8443/')).toBe('https://crew.example.com:8443');
    expect(parseServer('http://localhost:3001')).toBe('http://localhost:3001');
    expect(parseServer('http://[::1]:3001')).toBe('http://[::1]:3001');
    for (const text of [
      'crew.example.com',
      'ftp://localhost',
      'https://crew.example.com/api',
      'https://crew.example.com/?a',
      'https://ada@crew.example.com',
      'http://localhost.example.com',
      'http://192.168.1.10',
    ]) {
      expect(() => parseServer(text), text).toThrow();
    }
  });

  it('waits longer after each failure, up to a maximum', () => {
    const timing = { ...FAST, retryMs: 5_000, maxRetryMs: 60_000 };
    vi.spyOn(Math, 'random').mockReturnValue(1);
    onTestFinished(() => void vi.restoreAllMocks());
    expect([1, 2, 3, 4, 5, 5_000].map((n) => retryDelay(n, timing))).toEqual([
      5_000, 10_000, 20_000, 40_000, 60_000, 60_000,
    ]);
  });

  it('reads Windows permissions', () => {
    const sid = 'S-1-5-21-1-2-3-1001';
    const user = `(A;OICI;FA;;;${sid})`;
    const acl = (text: string, owner = sid) => isPrivateAcl(`O:${owner}G:SY${text}`, sid);
    expect(acl(`D:PAI${user}`)).toBe(true);
    expect(acl(`D:PAI${user}(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`)).toBe(true);
    expect(acl(`D:PAI${user}`, 'BA')).toBe(true);
    // Someone else owns it, and could change the permissions.
    expect(acl(`D:PAI${user}`, `${sid}2`)).toBe(false);
    expect(isPrivateAcl(`D:PAI${user}`, sid)).toBe(false);
    // Inherited, open to more people, without a list (everybody) or unreadable.
    expect(acl(`D:AI${user}`)).toBe(false);
    expect(acl(`D:PAI${user}(A;OICI;FR;;;WD)`)).toBe(false);
    expect(acl(`D:PAI(A;OICI;FA;;;${sid}2)`)).toBe(false);
    expect(acl('D:NO_ACCESS_CONTROL')).toBe(false);
    expect(acl('')).toBe(false);

    const fileAcl = (text: string) => isPrivateFileAcl(`O:${sid}G:SY${text}`, sid);
    expect(fileAcl(`D:AI(A;ID;FA;;;${sid})`)).toBe(true);
    expect(fileAcl(`D:AI(A;;FR;;;WD)(A;ID;FA;;;${sid})`)).toBe(false);
    expect(fileAcl('D:NO_ACCESS_CONTROL')).toBe(false);
    expect(fileAcl('')).toBe(false);
  });
});
