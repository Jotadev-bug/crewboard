import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AdapterError, type LaunchResult, type RequestResult } from '@crewboard/adapter-core';
import { MockAdapter } from '@crewboard/adapter-mock';
import {
  canTransitionCommand,
  CommandReceiptSchema,
  type CommandReceipt,
  type CommandState,
} from '@crewboard/protocol';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Context } from '../src/context.js';
import { credentialsFile, writeCredentials } from '../src/credentials.js';
import { main } from '../src/main.js';
import { preparePrivateFolder } from '../src/private-folder.js';
import type { Timing } from '../src/session.js';
import { start } from '../src/start.js';
import { lockControl, openStore, type JournalEntry } from '../src/store.js';
import { apiError, fakeServer, type Answer } from './fake-server.js';

vi.setConfig({ testTimeout: 60_000 });
const until = (check: () => void) => vi.waitFor(check, { timeout: 30_000, interval: 10 });
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 150));

const HOST_ID = '5d0c2a8e-93c3-4f0e-8a51-7c0b8f1f9b22';
const RUN_ID = '3f1de6f0-55f6-4f0a-8b0a-3f1f6f9f1a01';
const COMMAND_ID = '7a0f3f86-6a55-4a54-9d0e-0f7a4c1b2c01';
const OTHER_ID = '7a0f3f86-6a55-4a54-9d0e-0f7a4c1b2c02';
const leaseOf = (n: number) => `7a0f3f86-6a55-4a54-9d0e-0f7a4c1b3c0${n}`;
const FAST: Timing = {
  heartbeatMs: 20,
  retryMs: 5,
  maxRetryMs: 10,
  rotateRetryMs: 5,
  activeMs: 5,
  idleMs: 5,
  refreshMs: 60_000,
  ordersMs: 5,
  effectMs: 30_000,
};

const launch = {
  commandId: COMMAND_ID,
  kind: 'launch_agent',
  payload: {
    runId: RUN_ID,
    adapterType: 'mock',
    repositoryRef: 'demo',
    agentType: 'claude',
    taskTitle: 'SECRET title',
    taskInstructions: 'SECRET instructions',
  },
};

let folder: string;

beforeEach(async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'crewboard-test-')));
  folder = join(base, 'home');
  onTestFinished(() => rm(base, { recursive: true, force: true }));
});

/** The part of the API about orders: one at a time, with the table of receipts of the contract. */
function fakeOrders() {
  const queue: { commandId: string; kind: string; payload: object }[] = [];
  const states = new Map<string, CommandState>();
  const receipts: CommandReceipt[] = [];
  const leases = new Map<string, string>();
  let leased = 0;
  const api = {
    receipts,
    statuses: () => receipts.map(({ status }) => status),
    state: (commandId = COMMAND_ID) => states.get(commandId),
    /** Overrides the answer to a receipt. `applied`: the server took it all the same. */
    intercept: null as ((receipt: CommandReceipt, applied: () => Answer) => Answer | 'lost') | null,
    enqueue(command: (typeof queue)[number]) {
      states.set(command.commandId, 'queued');
      queue.push(command);
    },
    answer({ path, body }: { path: string; body: string }): Answer | 'lost' {
      if (path === 'heartbeat') return { status: 204 };
      if (path === 'inventory') return { status: 200, body: { schemaVersion: 1, applied: true } };
      if (path === 'commands/next') {
        const command = queue.shift();
        if (!command) return { status: 204 };
        leased += 1;
        states.set(command.commandId, 'leased');
        leases.set(command.commandId, leaseOf(leased));
        return {
          status: 200,
          body: {
            schemaVersion: 1,
            leaseId: leaseOf(leased),
            leaseExpiresInMs: 60_000,
            ...command,
          },
        };
      }
      const commandId = path.split('/')[1] ?? '';
      const receipt = CommandReceiptSchema.parse(JSON.parse(body));
      receipts.push(receipt);
      const applied = (): Answer => {
        const state = states.get(commandId) ?? 'queued';
        if (receipt.leaseId !== leases.get(commandId)) return apiError(409, 'lease_lost');
        if (state !== receipt.status) {
          if (!canTransitionCommand(state, receipt.status)) {
            return apiError(422, 'invalid_transition');
          }
          states.set(commandId, receipt.status);
        }
        return { status: 200, body: { schemaVersion: 1, commandId, state: receipt.status } };
      };
      return api.intercept?.(receipt, applied) ?? applied();
    },
  };
  return api;
}

async function setUp() {
  const orders = fakeOrders();
  const server = await fakeServer((request) => orders.answer(request));
  await preparePrivateFolder(folder);
  await writeCredentials(folder, {
    server: server.origin,
    orgId: '0b8f3c1e-6f0f-4a57-9d3c-0a1f5f7f2a11',
    hostId: HOST_ID,
    deviceToken: `cbd_${'a'.repeat(43)}`,
    rotateAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const control = {
    allowed: ['launch_agent', 'send_message', 'cancel_agent'],
    agentTypes: ['claude'],
  };
  await writeFile(
    join(folder, 'config.json'),
    JSON.stringify({ version: 1, repositories: [{ localRef: 'demo', path: folder, control }] }),
    { mode: 0o600 },
  );
  const mock = new MockAdapter({
    capabilities: { listSessions: true, launch: true, sendMessage: true, cancel: true },
  });
  const launches = vi.spyOn(mock, 'launch');
  const run = (mode: 'monitor' | 'control' = 'control', timing: Partial<Timing> = {}) => {
    const stop = new AbortController();
    const lines: string[] = [];
    const io: Context = {
      env: { CREWBOARD_HOME: folder },
      out: (text) => lines.push(text),
      err: (text) => lines.push(text),
      readLine: () => Promise.reject(new Error('not expected')),
      signal: stop.signal,
      createAdapters: () => [mock],
    };
    const running = start(io, mode, { ...FAST, ...timing });
    const finished = running.catch(() => undefined);
    const end = async () => {
      stop.abort();
      await finished;
    };
    onTestFinished(end);
    return { io, running, end, abort: () => stop.abort(), output: () => lines.join('\n') };
  };
  return { orders, server, mock, launches, run };
}

const withStore = <T>(work: (store: ReturnType<typeof openStore>) => T): T => {
  const store = openStore(folder);
  try {
    return work(store);
  } finally {
    store.close();
  }
};

/** What a connector that was killed left behind. */
const leftBehind = (changes: Partial<JournalEntry>) =>
  withStore((store) =>
    store.saveCommand({
      commandId: COMMAND_ID,
      hostId: HOST_ID,
      leaseId: leaseOf(9),
      runId: RUN_ID,
      kind: 'launch_agent',
      adapterType: 'mock',
      repositoryRef: 'demo',
      stage: 'intent',
      accepted: false,
      receipt: null,
      ...changes,
    }),
  );

describe('orders', () => {
  it('launches, writes and cancels, without saving what they say', async () => {
    const { orders, mock, launches, run } = await setUp();
    const { output, end } = run();
    orders.enqueue(launch);
    await until(() => expect(orders.state()).toBe('succeeded'));
    expect(orders.statuses()).toEqual(['acknowledged', 'executing', 'succeeded']);
    expect(launches).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ operationId: COMMAND_ID, taskInstructions: 'SECRET instructions' }),
    );
    const externalSessionId = `mock-launch-${COMMAND_ID}`;
    expect(orders.receipts[2]).toMatchObject({ result: { externalSessionId } });
    expect(output()).toContain('launch_agent in demo (SIMULATED): succeeded');

    const target = { runId: RUN_ID, adapterType: 'mock', externalSessionId };
    const sent = vi.spyOn(mock, 'sendMessage');
    orders.enqueue({
      commandId: OTHER_ID,
      kind: 'send_message',
      payload: { ...target, message: 'SECRET message' },
    });
    await until(() => expect(orders.state(OTHER_ID)).toBe('succeeded'));
    expect(sent).toHaveBeenCalledOnce();
    const third = '7a0f3f86-6a55-4a54-9d0e-0f7a4c1b2c03';
    orders.enqueue({ commandId: third, kind: 'cancel_agent', payload: target });
    await until(() => expect(orders.state(third)).toBe('succeeded'));

    // The same session, but of another run.
    const fourth = '7a0f3f86-6a55-4a54-9d0e-0f7a4c1b2c04';
    orders.enqueue({
      commandId: fourth,
      kind: 'cancel_agent',
      payload: { ...target, runId: OTHER_ID },
    });
    await until(() => expect(orders.state(fourth)).toBe('rejected'));
    expect(orders.receipts.at(-1)).toMatchObject({ reason: 'session_not_launched_here' });
    await end();
    expect((await readFile(join(folder, 'state.db'))).toString('latin1')).not.toContain('SECRET');
    expect(output()).not.toContain('SECRET');
  });

  it('shows what an order changed without waiting for the next idle reading', async () => {
    const { orders, server, run } = await setUp();
    run('control', { idleMs: 60_000 });
    const inventories = () =>
      server.received.filter(({ path }) => path === 'inventory').map(({ body }) => body);
    await until(() => expect(inventories()).toHaveLength(1));
    orders.enqueue(launch);
    await until(() => expect(inventories().at(-1)).toContain(`mock-launch-${COMMAND_ID}`));
  });

  it('asks for none in monitor mode', async () => {
    const { orders, server, launches, run } = await setUp();
    orders.enqueue(launch);
    run('monitor');
    await until(() => expect(server.paths()).toContain('inventory'));
    await aWhile();
    expect(server.paths().filter((path) => path.startsWith('commands'))).toEqual([]);
    expect(launches).not.toHaveBeenCalled();
  });

  it('refuses before acknowledging, and reports it once', async () => {
    const { orders, launches, run } = await setUp();
    run();
    orders.enqueue({ ...launch, kind: 'run_shell' });
    await until(() => expect(orders.state()).toBe('rejected'));
    await aWhile();
    expect(orders.statuses()).toEqual(['rejected']);
    expect(launches).not.toHaveBeenCalled();
  });

  it('obeys "control --off" and an unpairing while it runs', async () => {
    const { orders, launches, run } = await setUp();
    const { io, running, output } = run();
    const stopped = expect(running).rejects.toThrow('not paired');
    await until(() => expect(output()).toContain('Connected in control mode'));
    expect(await main(['control', 'demo', '--off'], io)).toBe(0);
    orders.enqueue(launch);
    await until(() => expect(orders.state()).toBe('rejected'));
    expect(orders.receipts.at(-1)).toMatchObject({ reason: 'repository_not_allowed' });

    // As "unpair" without connection: the server still accepts the token.
    await rm(credentialsFile(folder));
    orders.enqueue({ ...launch, commandId: OTHER_ID });
    await stopped;
    expect(orders.state(OTHER_ID)).toBe('leased');
    expect(launches).not.toHaveBeenCalled();
  });

  it('asks again for a permission whose answer was lost, and launches once', async () => {
    const { orders, launches, run } = await setUp();
    let lost = 0;
    orders.intercept = (receipt, applied) => {
      const answer = applied();
      if (receipt.status === 'executing' && lost < 2) {
        lost += 1;
        expect(launches).not.toHaveBeenCalled();
        return 'lost';
      }
      return answer;
    };
    run();
    orders.enqueue(launch);
    await until(() => expect(orders.state()).toBe('succeeded'));
    expect(orders.statuses().filter((status) => status === 'executing')).toHaveLength(3);
    expect(launches).toHaveBeenCalledOnce();
  });

  it.each<[string, Answer]>([
    ['a lost lease', apiError(409, 'lease_lost')],
    ['an error', apiError(500, 'internal_error')],
    [
      'another state',
      { status: 200, body: { schemaVersion: 1, commandId: COMMAND_ID, state: 'unknown' } },
    ],
    ['something else', { status: 200, body: { ok: true } }],
  ])('does not launch if the permission is answered with %s', async (_name, answer) => {
    const { orders, launches, run } = await setUp();
    orders.intercept = ({ status }, applied) => (status === 'executing' ? answer : applied());
    run();
    orders.enqueue(launch);
    await until(() => expect(orders.statuses()).toContain('failed'));
    expect(orders.receipts.at(-1)).toMatchObject({ code: 'operation_failed' });
    expect(launches).not.toHaveBeenCalled();

    // There was no effect, so the server can give the same order again.
    orders.intercept = null;
    orders.enqueue(launch);
    await until(() => expect(orders.state()).toBe('succeeded'));
    expect(launches).toHaveBeenCalledOnce();
  });

  it('stops without launching if the host is revoked before the permission', async () => {
    const { orders, launches, run } = await setUp();
    orders.intercept = ({ status }, applied) =>
      status === 'executing' ? apiError(401, 'unauthenticated') : applied();
    orders.enqueue(launch);
    await expect(run().running).rejects.toThrow('no longer accepts this machine');
    expect(launches).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<LaunchResult>, object]>([
    [
      'no effect',
      () => Promise.reject(new AdapterError('timeout', 'none')),
      { status: 'failed', code: 'timeout' },
    ],
    [
      'a doubt',
      () => Promise.reject(new AdapterError('timeout', 'unknown')),
      { status: 'unknown', code: 'timeout' },
    ],
    ['an exception', () => Promise.reject(new Error('C:\\secret')), { status: 'unknown' }],
    ['unknown', () => Promise.resolve({ outcome: 'unknown' }), { status: 'unknown' }],
    ['silence', () => new Promise(() => undefined), { status: 'unknown', code: 'timeout' }],
    [
      'an unidentified session',
      () => Promise.resolve({ outcome: 'pending_discovery' }),
      { status: 'succeeded', result: { kind: 'launch_agent' } },
    ],
    [
      'a path',
      () => Promise.resolve({ outcome: 'started', externalSessionId: 'C:\\x' }),
      { status: 'unknown', code: 'unexpected_response' },
    ],
  ])('reports %s of the runtime as what it is, once', async (_name, effect, expected) => {
    const { orders, launches, run } = await setUp();
    launches.mockImplementation(effect);
    const { output } = run('control', { effectMs: 50 });
    orders.enqueue(launch);
    await until(() => expect(orders.receipts).toHaveLength(3));
    await aWhile();
    expect(orders.receipts).toHaveLength(3);
    const { schemaVersion, leaseId, occurredAt, ...outcome } = orders.receipts[2] ?? {};
    expect([schemaVersion, leaseId, typeof occurredAt]).toEqual([1, leaseOf(1), 'string']);
    expect(outcome).toEqual(expected);
    expect(launches).toHaveBeenCalledOnce();
    // The owner is told what a person has to settle.
    expect(output().includes('It is not launched again')).toBe(orders.state() === 'unknown');
    expect(output().includes('choose it on the web')).toBe(orders.state() === 'succeeded');
  });

  const target = { runId: RUN_ID, adapterType: 'mock', externalSessionId: 's-1' };
  const message = {
    commandId: OTHER_ID,
    kind: 'send_message',
    payload: { ...target, message: 'Hello' },
  };
  const launchedBefore = () =>
    leftBehind({
      stage: 'finished',
      accepted: true,
      receipt: {
        schemaVersion: 1,
        leaseId: leaseOf(9),
        occurredAt: '2026-12-31T10:00:00.000Z',
        status: 'succeeded',
        result: { kind: 'launch_agent', externalSessionId: 's-1' },
      },
    });

  it.each<[string, () => Promise<RequestResult>, object, string]>([
    [
      'accepted',
      () => Promise.resolve({ outcome: 'accepted' }),
      { status: 'succeeded', result: { kind: 'send_message' } },
      'Delivered. It does not mean that the agent has answered.',
    ],
    [
      'unknown',
      () => Promise.resolve({ outcome: 'unknown' }),
      { status: 'unknown' },
      'It may have been delivered. It is not sent again.',
    ],
    [
      'silence',
      () => new Promise(() => undefined),
      { status: 'unknown', code: 'timeout' },
      'It may have been delivered. It is not sent again.',
    ],
    [
      'a missing session',
      () => Promise.reject(new AdapterError('session_not_found', 'none')),
      { status: 'failed', code: 'session_not_found' },
      'send_message in demo (SIMULATED): failed.',
    ],
  ])('sends a message once and reports %s as what it is', async (_name, effect, expected, said) => {
    const { orders, mock, run } = await setUp();
    // Launched before this connector was restarted.
    launchedBefore();
    const sent = vi.spyOn(mock, 'sendMessage').mockImplementation(effect);
    const { output } = run('control', { effectMs: 50 });
    orders.enqueue(message);
    const final = () => orders.receipts.filter(({ leaseId }) => leaseId === leaseOf(1))[2];
    await until(() => expect(final()).toMatchObject(expected));
    expect(output()).toContain(said);
    await aWhile();
    expect(sent).toHaveBeenCalledOnce();
  });

  it('refuses a message that the runtime does not support', async () => {
    const { orders, mock, run } = await setUp();
    launchedBefore();
    mock.update({
      capabilities: { listSessions: true, launch: true, sendMessage: false, cancel: false },
    });
    const sent = vi.spyOn(mock, 'sendMessage');
    run();
    orders.enqueue(message);
    await until(() => expect(orders.state(OTHER_ID)).toBe('rejected'));
    expect(orders.receipts.at(-1)).toMatchObject({ reason: 'unsupported_capability' });
    expect(sent).not.toHaveBeenCalled();
  });

  it('takes no more orders until the result of the last one is delivered', async () => {
    const { orders, server, launches, run } = await setUp();
    let online = false;
    orders.intercept = ({ status }, applied) =>
      status === 'succeeded' && !online ? 'lost' : applied();
    const { end } = run();
    orders.enqueue(launch);
    await until(() => expect(orders.statuses().length).toBeGreaterThan(4));
    const asked = () => server.paths().filter((path) => path === 'commands/next').length;
    const before = asked();
    await aWhile();
    expect(asked()).toBe(before);

    // Also after a restart: the result is sent, not the launch repeated.
    await end();
    online = true;
    run();
    await until(() => expect(orders.state()).toBe('succeeded'));
    await until(() => expect(asked()).toBeGreaterThan(before));
    expect(launches).toHaveBeenCalledOnce();
  });

  it('waits for the runtime when it is stopped, and saves the result', async () => {
    const { orders, launches, run } = await setUp();
    let finish: (result: LaunchResult) => void = () => undefined;
    launches.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { abort, running } = run();
    orders.enqueue(launch);
    await until(() => expect(launches).toHaveBeenCalled());
    abort();
    await aWhile();
    finish({ outcome: 'started', externalSessionId: 's-1' });
    await running;
    expect(withStore((store) => store.command(COMMAND_ID))).toMatchObject({
      stage: 'finished',
      accepted: true,
      receipt: { status: 'succeeded', result: { externalSessionId: 's-1' } },
    });
  });
});

describe('after a crash', () => {
  const succeeded: CommandReceipt = {
    schemaVersion: 1,
    leaseId: leaseOf(9),
    occurredAt: '2026-12-31T10:00:00.000Z',
    status: 'succeeded',
    result: { kind: 'launch_agent', externalSessionId: 's-1' },
  };

  it.each<[string, Partial<JournalEntry>, object]>([
    ['without permission: no effect', {}, { status: 'failed', code: 'operation_failed' }],
    ['with permission: not known', { stage: 'accepted', accepted: true }, { status: 'unknown' }],
    [
      'with a result: it is sent',
      { stage: 'finished', accepted: true, receipt: succeeded },
      succeeded,
    ],
  ])('%s', async (_name, entry, expected) => {
    const { orders, server, launches, run } = await setUp();
    leftBehind(entry);
    run();
    // Refused with 409, because the server gave another lease meanwhile: it is not insisted on.
    await until(() => expect(server.paths()).toContain('commands/next'));
    expect(orders.receipts).toHaveLength(1);
    expect(orders.receipts[0]).toMatchObject({ leaseId: leaseOf(9), ...expected });
    const paths = server.paths();
    const reported = paths.indexOf(`commands/${COMMAND_ID}/result`);
    expect(paths.indexOf('heartbeat')).toBeLessThan(reported);
    expect(reported).toBeLessThan(paths.indexOf('commands/next'));
    expect(launches).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<JournalEntry>, object]>([
    ['the saved result', { stage: 'finished', receipt: succeeded }, succeeded],
    ['unknown', { stage: 'accepted' }, { status: 'unknown' }],
  ])('answers %s to an order that it had already carried out', async (_name, entry, expected) => {
    const { orders, launches, run } = await setUp();
    leftBehind({ accepted: true, ...entry });
    orders.enqueue(launch);
    run();
    await until(() => expect(orders.receipts).toHaveLength(4));
    expect(orders.statuses().slice(1, 3)).toEqual(['acknowledged', 'executing']);
    expect(orders.receipts[3]).toMatchObject({ ...expected, leaseId: leaseOf(1) });
    expect(launches).not.toHaveBeenCalled();
  });
});

describe('the journal', () => {
  it('is added to a database of the previous version, and keeps its inventories', async () => {
    await preparePrivateFolder(folder);
    withStore((store) =>
      store.save(HOST_ID, 'mock', {
        observedAt: '2026-12-31T10:00:00.000Z',
        sessions: [],
        omissions: [],
      }),
    );
    const db = new DatabaseSync(join(folder, 'state.db'));
    db.exec('DROP TABLE commands; PRAGMA user_version = 1');
    db.close();
    leftBehind({});
    withStore((store) => {
      expect(store.last(HOST_ID, 'mock')).toMatchObject({ sequence: 1 });
      expect(store.unreportedCommands(HOST_ID)).toHaveLength(1);
      store.clear();
      expect(store.command(COMMAND_ID)).toBeNull();
    });
  });

  it('forgets what was reported 30 days ago, except launches still listed', async () => {
    await preparePrivateFolder(folder);
    const finished = (commandId: string, externalSessionId: string) =>
      leftBehind({
        commandId,
        stage: 'finished',
        accepted: true,
        receipt: {
          schemaVersion: 1,
          leaseId: leaseOf(9),
          occurredAt: '2026-12-31T10:00:00.000Z',
          status: 'succeeded',
          result: { kind: 'launch_agent', externalSessionId },
        },
      });
    finished(COMMAND_ID, 'listed');
    finished(OTHER_ID, 'gone');
    const pending = leaseOf(8);
    finished(pending, 'gone');
    withStore((store) => {
      const observedAt = '2026-12-31T10:00:00.000Z';
      store.save(HOST_ID, 'mock', {
        observedAt,
        sessions: [
          { externalId: 'listed', kind: 'chat', agentType: 'claude', state: 'idle', observedAt },
        ],
        omissions: [],
      });
      store.markReported(COMMAND_ID);
      store.markReported(OTHER_ID);
      const days = (n: number) => Date.now() + n * 86_400_000;
      store.purgeCommands(days(29));
      expect(store.command(OTHER_ID)).not.toBeNull();
      store.purgeCommands(days(31));
      expect(store.command(OTHER_ID)).toBeNull();
      expect(store.command(COMMAND_ID)).not.toBeNull();
      expect(store.command(pending)).not.toBeNull();
    });
  });

  it('counts its recent launches that are not listed and were not seen to end', async () => {
    await preparePrivateFolder(folder);
    const finished = (commandId: string, receipt: object) =>
      leftBehind({
        commandId,
        stage: 'finished',
        accepted: true,
        receipt: CommandReceiptSchema.parse({
          schemaVersion: 1,
          leaseId: leaseOf(9),
          occurredAt: '2026-12-31T10:00:00.000Z',
          ...receipt,
        }),
      });
    const result = { kind: 'launch_agent', externalSessionId: 's-1' };
    finished(COMMAND_ID, { status: 'succeeded', result });
    finished(OTHER_ID, { status: 'unknown' });
    finished(leaseOf(8), { status: 'failed', code: 'timeout' });
    const observedAt = '2026-12-31T10:00:00.000Z';
    const listed = (state: 'working' | 'done') => [
      { externalId: 's-1', kind: 'chat' as const, agentType: 'claude', state, observedAt },
    ];
    withStore((store) => {
      expect(store.unlistedLaunches('mock', [])).toBe(2);
      expect(store.unlistedLaunches('mock', listed('working'))).toBe(1);
      expect(store.unlistedLaunches('mock', [], Date.now() + 16 * 60_000)).toBe(0);
      store.noteEnds('mock', listed('done'));
      expect(store.unlistedLaunches('mock', [])).toBe(1);
    });
  });

  it('is used by one connector at a time', async () => {
    const { run } = await setUp();
    const unlock = lockControl(folder);
    await expect(run().running).rejects.toThrow('already running');
    unlock();
    lockControl(folder)();
  });
});
