import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AdapterCapabilities } from '@crewboard/adapter-core';
import { MockAdapter, type MockSession } from '@crewboard/adapter-mock';
import { HeartbeatRequestSchema } from '@crewboard/protocol';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Config } from '../src/config.js';
import type { Context } from '../src/context.js';
import { writeCredentials } from '../src/credentials.js';
import { main } from '../src/main.js';
import { decide, type PolicyInput } from '../src/policy.js';
import { preparePrivateFolder } from '../src/private-folder.js';
import { fakeServer } from './fake-server.js';

vi.setConfig({ testTimeout: 60_000 });
const until = (check: () => void) => vi.waitFor(check, { timeout: 30_000, interval: 10 });

const RUN_ID = '3f1de6f0-55f6-4f0a-8b0a-3f1f6f9f1a01';
const ALL: AdapterCapabilities = {
  listSessions: true,
  launch: true,
  sendMessage: true,
  cancel: true,
};
const CONFIG: Config = {
  version: 1,
  repositories: [
    {
      localRef: 'demo',
      path: '/demo',
      control: { allowed: ['launch_agent', 'send_message'], agentTypes: ['claude'] },
    },
    { localRef: 'read-only', path: '/read-only' },
  ],
};

const order = (kind: string, payload: object, changes: object = {}) => ({
  schemaVersion: 1,
  commandId: '7a0f3f86-6a55-4a54-9d0e-0f7a4c1b2c01',
  leaseId: '7a0f3f86-6a55-4a54-9d0e-0f7a4c1b2c02',
  leaseExpiresInMs: 60_000,
  kind,
  payload: { runId: RUN_ID, adapterType: 'mock', ...payload },
  ...changes,
});
const launch = (payload: object = {}) =>
  order('launch_agent', {
    repositoryRef: 'demo',
    agentType: 'claude',
    taskTitle: 'Title',
    taskInstructions: 'Instructions',
    ...payload,
  });
const message = () => order('send_message', { externalSessionId: 's-1', message: 'Hello' });
const cancel = () => order('cancel_agent', { externalSessionId: 's-1' });

const session = (externalId: string, state: MockSession['state']): MockSession => ({
  externalId,
  kind: 'chat',
  agentType: 'claude',
  state,
  repositoryRef: 'read-only',
});

describe('accepting an order', () => {
  const check = async (
    received: unknown,
    changes: Partial<PolicyInput> = {},
    scenario: ConstructorParameters<typeof MockAdapter>[0] = {},
  ) => {
    const mock = new MockAdapter({ capabilities: ALL, ...scenario });
    const effects = [vi.spyOn(mock, 'launch'), vi.spyOn(mock, 'sendMessage')];
    effects.push(vi.spyOn(mock, 'cancel') as never);
    const decision = await decide(received, {
      mode: 'control',
      config: CONFIG,
      adapters: [mock],
      launchedIn: () => 'demo',
      unlistedLaunches: () => 0,
      ...changes,
    });
    for (const effect of effects) expect(effect).not.toHaveBeenCalled();
    return decision && (decision.accepted ? decision.repositoryRef : decision.reason);
  };

  it('accepts what the local policy allows', async () => {
    expect(await check(launch())).toBe('demo');
    expect(await check(message())).toBe('demo');
    // Only the ones that are busy count.
    expect(await check(launch(), {}, { sessions: [session('a', 'done')] })).toBe('demo');
  });

  it('refuses everything else, for the first reason that applies', async () => {
    const busy = { sessions: [session('a', 'waiting_input')] };
    const reasons = {
      'unknown kind': await check(order('run_shell', { command: 'whoami' })),
      'invalid payload': await check(launch({ repositoryRef: 'C:\\work' })),
      'monitor mode': await check(launch(), { mode: 'monitor' }),
      'another adapter': await check(launch({ adapterType: 'orca' })),
      'runtime down': await check(launch(), {}, { unavailable: 'runtime_unreachable' }),
      'capability off': await check(launch(), {}, { capabilities: { ...ALL, launch: false } }),
      'session of someone else': await check(message(), { launchedIn: () => null }),
      'repository not configured': await check(launch({ repositoryRef: 'other' })),
      'repository without control': await check(launch({ repositoryRef: 'read-only' })),
      'launched where control was removed': await check(message(), {
        launchedIn: () => 'read-only',
      }),
      'action not allowed': await check(cancel()),
      'agent not allowed': await check(launch({ agentType: 'codex' })),
      'one already at work': await check(launch(), {}, busy),
      'two, with a limit of two': await check(
        launch(),
        { config: { ...CONFIG, maxActiveAgents: 2 } },
        { sessions: [session('a', 'working'), session('b', 'working')] },
      ),
      'one that may be at work': await check(launch(), {}, { sessions: [session('a', 'unknown')] }),
      'one launched and not listed': await check(launch(), { unlistedLaunches: () => 1 }),
      'an incomplete list': await check(launch(), {}, { omissions: ['truncated'] }),
      'cannot count': await check(launch(), {}, { capabilities: { ...ALL, listSessions: false } }),
    };
    expect(reasons).toEqual({
      'unknown kind': 'unsupported_command',
      'invalid payload': 'unsupported_command',
      'monitor mode': 'policy_denied',
      'another adapter': 'adapter_unavailable',
      'runtime down': 'adapter_unavailable',
      'capability off': 'unsupported_capability',
      'session of someone else': 'session_not_launched_here',
      'repository not configured': 'repository_not_allowed',
      'repository without control': 'repository_not_allowed',
      'launched where control was removed': 'repository_not_allowed',
      'action not allowed': 'policy_denied',
      'agent not allowed': 'agent_type_not_allowed',
      'one already at work': 'concurrency_limit',
      'two, with a limit of two': 'concurrency_limit',
      'one that may be at work': 'concurrency_limit',
      'one launched and not listed': 'concurrency_limit',
      'an incomplete list': 'adapter_unavailable',
      'cannot count': 'adapter_unavailable',
    });
    expect(await check({ kind: 'launch_agent' })).toBeNull();
  });

  it('counts the agents at work before a message, unless it goes to one of them', async () => {
    const [target, other] = [session('s-1', 'done'), session('a', 'working')];
    expect(await check(message(), {}, { sessions: [target] })).toBe('demo');
    expect(await check(message(), {}, { sessions: [target, other] })).toBe('concurrency_limit');
    expect(await check(message(), {}, { sessions: [session('s-1', 'working'), other] })).toBe(
      'demo',
    );
  });

  it('does not control a version of the runtime that was not tested', async () => {
    const mock = new MockAdapter({ capabilities: ALL });
    vi.spyOn(mock, 'probe').mockResolvedValue({
      available: true,
      version: 'mock-2',
      versionTested: false,
      capabilities: ALL,
    });
    expect(await check(launch(), { adapters: [mock] })).toBe('unsupported_capability');
  });
});

describe('the command line', () => {
  let folder: string;
  let repository: string;
  let file: string;

  beforeEach(async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'crewboard-test-')));
    onTestFinished(() => rm(base, { recursive: true, force: true }));
    folder = join(base, 'home');
    repository = join(base, 'demo');
    file = join(folder, 'config.json');
    await mkdir(repository);
  });

  function context(capabilities = ALL) {
    const stop = new AbortController();
    const lines: string[] = [];
    const value: Context = {
      env: { CREWBOARD_HOME: folder },
      out: (text) => lines.push(text),
      err: (text) => lines.push(text),
      readLine: () => Promise.reject(new Error('not expected')),
      signal: stop.signal,
      createAdapters: () => [new MockAdapter({ capabilities })],
    };
    return { value, stop, output: () => lines.join('\n') };
  }

  it('changes what each repository accepts, and explains it', async () => {
    const { value, output } = context();
    const saved = () => readFile(file, 'utf8').then(JSON.parse);
    const control = (...args: string[]) => main(['control', ...args], value);
    await main(['repositories', 'add', repository, '--ref', 'demo'], value);
    expect(await saved()).toEqual({
      version: 1,
      repositories: [{ localRef: 'demo', path: repository }],
    });

    const allow = ['--allow', 'launch_agent,send_message', '--agents', 'claude'];
    expect(await control('demo', ...allow)).toBe(0);
    expect(await control('--max-agents', '3')).toBe(0);
    expect(await main(['orca', 'off'], value)).toBe(0);
    const expected = {
      version: 1,
      maxActiveAgents: 3,
      repositories: [
        {
          localRef: 'demo',
          path: repository,
          control: { allowed: ['launch_agent', 'send_message'], agentTypes: ['claude'] },
        },
      ],
    };
    expect(await saved()).toEqual(expected);
    expect(output()).toContain('with any instructions');

    for (const refused of [
      ['missing', ...allow],
      ['demo', '--allow', 'launch_agent'],
      ['demo', '--allow', 'send_message', '--agents', 'claude'],
      ['demo', '--allow', '*', '--agents', 'claude'],
      ['demo', '--allow', ''],
      ['--max-agents', '0'],
      ['--max-agents', '21'],
    ]) {
      expect(await control(...refused), refused.join(' ')).toBe(1);
    }
    for (const misused of [[], ['demo'], ['demo', '--off', ...allow], ['--off']]) {
      expect(await control(...misused), misused.join(' ')).toBe(2);
    }
    expect(await saved()).toEqual(expected);

    expect(await control('demo', '--off')).toBe(0);
    expect((await saved()).repositories).toEqual([{ localRef: 'demo', path: repository }]);
  });

  it('controls only with --control and something allowed, and the server cannot change it', async () => {
    const server = await fakeServer(({ path }) =>
      path === 'heartbeat'
        ? { status: 204 }
        : { status: 200, body: { schemaVersion: 1, applied: true, mode: 'control', control: [] } },
    );
    await preparePrivateFolder(folder);
    await writeCredentials(folder, {
      server: server.origin,
      orgId: '0b8f3c1e-6f0f-4a57-9d3c-0a1f5f7f2a11',
      hostId: '5d0c2a8e-93c3-4f0e-8a51-7c0b8f1f9b22',
      deviceToken: `cbd_${'a'.repeat(43)}`,
      rotateAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const text = (withControl: boolean) =>
      JSON.stringify({
        ...CONFIG,
        repositories: CONFIG.repositories.map(({ control, ...repository }) => ({
          ...repository,
          ...(withControl && control && { control }),
        })),
      });

    let printed = '';
    const heartbeatOf = async (args: string[]) => {
      const { value, stop, output } = context();
      const before = server.received.length;
      const running = main(args, value);
      await until(() => expect(server.received.length).toBeGreaterThan(before + 1));
      stop.abort();
      expect(await running).toBe(0);
      printed = output();
      return HeartbeatRequestSchema.parse(JSON.parse(server.received[before]?.body ?? ''));
    };
    const only = (changes: Partial<AdapterCapabilities>) => [
      {
        availability: {
          capabilities: {
            listSessions: true,
            launch: false,
            sendMessage: false,
            cancel: false,
            ...changes,
          },
        },
      },
    ];

    await writeFile(file, text(false), { mode: 0o600 });
    const refused = context();
    expect(await main(['start', '--control'], refused.value)).toBe(1);
    expect(refused.output()).toContain('No repository accepts orders');
    expect(server.received).toEqual([]);

    await writeFile(file, text(true));
    const monitor = await heartbeatOf(['start']);
    expect(monitor).toMatchObject({ mode: 'monitor', adapters: only({}) });
    expect(monitor.control).toBeUndefined();
    expect(printed).not.toContain('does not support');
    expect(await heartbeatOf(['start', '--control'])).toMatchObject({
      mode: 'control',
      adapters: only({ launch: true, sendMessage: true }),
      control: [
        {
          repositoryRef: 'demo',
          allowed: ['launch_agent', 'send_message'],
          agentTypes: ['claude'],
        },
      ],
    });
    expect(printed).not.toContain('does not support');
    expect(await readFile(file, 'utf8')).toBe(text(true));

    // What was allowed and the runtime cannot do is said, not only left out of the heartbeat.
    const limited = context({ ...ALL, launch: false });
    const running = main(['start', '--control'], limited.value);
    await until(() => expect(limited.output()).toContain('mock does not support: launch_agent.\n'));
    limited.stop.abort();
    expect(await running).toBe(0);
  });
});
