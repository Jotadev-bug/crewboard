import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { AdapterError } from '@crewboard/adapter-core';
import { adapterContractCases } from '@crewboard/adapter-core/contract-tests';
import { LIMITS, SessionInventorySchema } from '@crewboard/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrcaAdapter, type OrcaRepository } from './index.js';
import type { CommandLimits, CommandOutput } from './process.js';

// Recorded output of the real CLI (docs/spikes/orca). Everything built with `rows`, `failure` or
// `status` below is SYNTHETIC: situations that nobody has captured, or variations of one.

interface Fixture {
  meta: { args: string[]; exitCode: number };
  stdout: unknown;
}

const fixture = (name: string): Fixture =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/1.4.313/win32/${name}.json`, import.meta.url), 'utf8'),
  );

const recorded = (name: string): CommandOutput => {
  const { meta, stdout } = fixture(name);
  return { exitCode: meta.exitCode, stdout: JSON.stringify(stdout) };
};

const success = (result: unknown): CommandOutput => ({
  exitCode: 0,
  stdout: JSON.stringify({ id: 'synthetic', ok: true, result }),
});

const failure = (code: string): CommandOutput => ({
  exitCode: 1,
  stdout: JSON.stringify({
    id: 'synthetic',
    ok: false,
    error: { code, message: 'Failed at C:\\Users\\dev\\private' },
  }),
});

const status = (runtime: object): CommandOutput =>
  success({ runtime: { state: 'ready', reachable: true, appVersion: '1.4.313', ...runtime } });

const agent = (changes: object = {}) => ({
  orcaSessionId: 'session-1',
  agentType: 'claude',
  state: 'done',
  mainAgent: {},
  ...changes,
});

const row = (changes: object = {}) => ({
  worktreeId: 'repo-1::C:/Users/dev/projects/demo',
  repoId: 'repo-1',
  hostId: 'local',
  path: 'C:/Users/dev/projects/demo',
  branch: '',
  isMainWorktree: false,
  agents: [agent()],
  ...changes,
});

const rows = (worktrees: unknown[], changes: object = {}): CommandOutput =>
  success({
    worktrees,
    hostScope: { hostIds: ['local'], omittedHostIds: [] },
    truncated: false,
    ...changes,
  });

const agents = (...list: unknown[]) => rows([row({ agents: list })]);

/** Configuration that covers `row`. */
const DEMO: OrcaRepository[] = [{ localRef: 'demo', path: 'C:/Users/dev/projects/demo' }];

/** Configuration that covers every worktree with sessions in the recorded inventory. */
const RECORDED: OrcaRepository[] = [1, 3, 7, 9, 11, 13, 17, 20].map((n) => ({
  localRef: `demo-${n}`,
  path: `C:\\Users\\dev\\projects\\demo-${n}`,
}));

const WSL = '\\\\wsl.localhost\\Ubuntu\\srv\\demo';

type Reply = CommandOutput | AdapterError;
interface Call {
  executable: string;
  args: readonly string[];
  limits: CommandLimits;
}

const EXECUTABLE = 'C:\\Orca\\orca.exe';

/** The adapter with a recorded or synthetic answer for each of the two commands it runs. */
function setup(
  replies: { status?: Reply; inventory?: Reply } = {},
  repositories: OrcaRepository[] = replies.inventory ? DEMO : RECORDED,
  platform: NodeJS.Platform = 'win32',
) {
  const calls: Call[] = [];
  const adapter = new OrcaAdapter(
    { executable: platform === 'win32' ? EXECUTABLE : '/opt/orca/orca', repositories },
    {
      platform,
      now: () => new Date('2026-12-28T12:00:00Z'),
      run: async (executable, args, limits) => {
        calls.push({ executable, args, limits });
        const reply =
          args[0] === 'status'
            ? (replies.status ?? recorded('status-ready'))
            : (replies.inventory ?? recorded('worktree-ps'));
        if (reply instanceof AdapterError) throw reply;
        return reply;
      },
    },
  );
  return { adapter, calls };
}

const list = (inventory: Reply, repositories?: OrcaRepository[], platform?: NodeJS.Platform) =>
  setup({ inventory }, repositories, platform).adapter.listSessions();

const error = (code: AdapterError['code']) => new AdapterError(code, 'none');

describe('adapter contract: orca', () => {
  const both = (reply: Reply) => () => setup({ status: reply, inventory: reply }).adapter;
  const cases = adapterContractCases({
    ready: () => setup().adapter,
    empty: () => setup({ inventory: rows([row({ agents: [] })]) }).adapter,
    partial: () => setup({ inventory: rows([row()], { truncated: true }) }).adapter,
    unrecognizedState: () => setup({ inventory: agents(agent({ state: 'daydreaming' })) }).adapter,
    unavailable: {
      not_installed: both(error('not_installed')),
      runtime_unreachable: () =>
        setup({
          status: recorded('status-not-running'),
          inventory: recorded('agent-list-runtime-off'),
        }).adapter,
      incompatible_version: both(failure('incompatible_runtime')),
      permission_denied: both(error('permission_denied')),
      unexpected_response: both({
        exitCode: 0,
        stdout: readFileSync(
          new URL('../fixtures/1.4.313/win32/version-not-json.txt', import.meta.url),
          'utf8',
        ),
      }),
    },
  });
  for (const { name, run } of cases) it(name, run);
});

describe('commands', () => {
  it('runs exactly the read-only commands that were recorded, with limits', async () => {
    const { adapter, calls } = setup();
    await adapter.probe();
    await adapter.listSessions();
    const maxOutputBytes = 16 * 1024 * 1024;
    expect(calls).toEqual([
      {
        executable: EXECUTABLE,
        args: fixture('status-ready').meta.args,
        limits: { timeoutMs: 10_000, maxOutputBytes },
      },
      {
        executable: EXECUTABLE,
        args: fixture('worktree-ps').meta.args,
        limits: { timeoutMs: 15_000, maxOutputBytes },
      },
    ]);
  });

  it('shares a reading in progress instead of starting another', async () => {
    const { adapter, calls } = setup();
    await Promise.all([adapter.listSessions(), adapter.listSessions()]);
    await Promise.all([adapter.probe(), adapter.probe()]);
    expect(calls).toHaveLength(2);
    await adapter.listSessions();
    expect(calls).toHaveLength(3);
  });

  it('reads again after a failure', async () => {
    const { adapter, calls } = setup({ inventory: failure('runtime_unavailable') });
    await expect(adapter.listSessions()).rejects.toThrow(AdapterError);
    await expect(adapter.listSessions()).rejects.toThrow(AdapterError);
    expect(calls).toHaveLength(2);
  });

  it('has no operation with effects', () => {
    const { adapter } = setup();
    for (const name of ['launch', 'sendMessage', 'cancel']) expect(name in adapter).toBe(false);
  });
});

describe('configuration', () => {
  const create = (executable: string, platform: NodeJS.Platform, repositories?: OrcaRepository[]) =>
    new OrcaAdapter({ executable, ...(repositories && { repositories }) }, { platform });

  it.each([
    ['orca', 'linux'],
    ['./orca', 'darwin'],
    ['orca.exe', 'win32'],
    ['\\Orca\\orca.exe', 'win32'],
    ['C:orca.exe', 'win32'],
    ['\\\\server\\share\\orca.exe', 'win32'],
    ['//server/share/orca.exe', 'win32'],
    ['\\\\?\\C:\\Orca\\orca.exe', 'win32'],
    ['C:\\Orca\\orca.cmd', 'win32'],
    ['C:\\Orca\\orca', 'win32'],
  ] as const)('refuses the executable %s on %s', (executable, platform) => {
    expect(() => create(executable, platform)).toThrow(/executable/);
  });

  it.each([
    ['a relative path', [{ localRef: 'demo', path: 'projects/demo' }]],
    ['a reference that looks like a path', [{ localRef: 'a/b', path: '/srv/secret' }]],
    [
      'a repeated path',
      [
        { localRef: 'one', path: '/srv/secret' },
        { localRef: 'two', path: '/srv/secret/' },
      ],
    ],
    [
      'a repeated reference',
      [
        { localRef: 'one', path: '/srv/secret' },
        { localRef: 'one', path: '/srv/other' },
      ],
    ],
  ])('refuses a repository with %s, without showing the path', (_, repositories) => {
    const attempt = () => create('/opt/orca', 'linux', repositories);
    expect(attempt).toThrow(/repositor/i);
    expect(attempt).not.toThrow(/secret|projects/);
  });
});

describe('probe', () => {
  it('reports the version and only the read capability', async () => {
    expect(await setup().adapter.probe()).toEqual({
      available: true,
      version: '1.4.313',
      versionTested: true,
      capabilities: { listSessions: true, launch: false, sendMessage: false, cancel: false },
    });
  });

  it.each([
    ['another version', '1.5.0', 'win32'],
    ['another platform', '1.4.313', 'linux'],
  ] as const)('marks %s as untested but readable', async (_, appVersion, platform) => {
    const { adapter } = setup({ status: status({ appVersion }) }, [], platform);
    expect(await adapter.probe()).toMatchObject({
      available: true,
      version: appVersion,
      versionTested: false,
      capabilities: { listSessions: true, launch: false },
    });
  });

  it.each<[string, Reply, string]>([
    ['recorded: never started', recorded('status-not-running'), 'runtime_unreachable'],
    ['recorded: died', recorded('status-stale-bootstrap'), 'runtime_unreachable'],
    ['starting', status({ state: 'starting' }), 'runtime_unreachable'],
    ['graph not ready', status({ state: 'graph_not_ready' }), 'runtime_unreachable'],
    ['ready but unreachable', status({ reachable: false }), 'runtime_unreachable'],
    ['timeout', error('timeout'), 'runtime_unreachable'],
    ['error runtime_unavailable', failure('runtime_unavailable'), 'runtime_unreachable'],
    ['error runtime_access_denied', failure('runtime_access_denied'), 'permission_denied'],
    ['error incompatible_runtime', failure('incompatible_runtime'), 'incompatible_version'],
    ['error runtime_timeout', failure('runtime_timeout'), 'runtime_unreachable'],
    ['another error', failure('constructor'), 'unexpected_response'],
    ['a new state', status({ state: 'hibernating' }), 'unexpected_response'],
    ['no version', status({ appVersion: undefined }), 'unexpected_response'],
    ['a path as version', status({ appVersion: 'C:\\Orca' }), 'unexpected_response'],
    ['no runtime', success({}), 'unexpected_response'],
    ['empty output', { exitCode: 0, stdout: '' }, 'unexpected_response'],
  ])('explains why it is unavailable: %s', async (_, reply, reason) => {
    expect(await setup({ status: reply }).adapter.probe()).toEqual({ available: false, reason });
  });
});

describe('listSessions', () => {
  it('maps the recorded inventory', async () => {
    const { observedAt, sessions, omissions } = await setup().adapter.listSessions();
    expect({ observedAt, omissions }).toEqual({
      observedAt: '2026-12-28T12:00:00.000Z',
      omissions: [],
    });
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    expect(
      sessions.map((s) => [s.externalId, s.agentType, s.state, s.lastTurnOutcome, s.branch]),
    ).toEqual([
      [id(4), 'claude', 'failed', 'failed', undefined],
      [id(12), 'codex', 'done', 'cancelled', undefined],
      [id(18), 'claude', 'done', 'succeeded', undefined],
      [id(21), 'claude', 'done', 'succeeded', undefined],
      [id(24), 'codex', 'done', 'succeeded', undefined],
      [id(30), 'claude', 'done', undefined, 'feat/demo-14'],
      [id(35), 'claude', 'done', 'succeeded', 'feat/demo-18'],
      [id(40), 'claude', 'done', undefined, 'feat/demo-21'],
      [id(43), 'claude', 'failed', 'failed', 'feat/demo-21'],
    ]);
    expect(sessions.every((s) => s.kind === 'unknown' && s.repositoryRef)).toBe(true);
    expect(sessions.every((s) => /^ws-[0-9a-f]{32}$/.test(s.workspaceRef ?? ''))).toBe(true);
    // The last two share a worktree and the rest do not.
    expect(new Set(sessions.map((s) => s.workspaceRef)).size).toBe(8);
  });

  // Each capture has a session in the configured repository. In the terminal ones there is also a
  // chat, in the other repository.
  const LIVE_CHAT = [{ localRef: 'live', path: 'C:/Users/dev/projects/demo-4' }];
  const LIVE_TERMINAL = [{ localRef: 'live', path: 'C:/Users/dev/projects/demo-1' }];
  const LIVE_CASES: [string, OrcaRepository[], string][] = [
    ['chat-working', LIVE_CHAT, 'working'],
    ['chat-blocked', LIVE_CHAT, 'waiting_input'],
    ['chat-waiting', LIVE_CHAT, 'waiting_input'],
    ['chat-process-died', LIVE_CHAT, 'unknown'],
    ['terminal-new', LIVE_TERMINAL, 'idle'],
    ['terminal-working', LIVE_TERMINAL, 'working'],
    ['terminal-waiting', LIVE_TERMINAL, 'waiting_input'],
    ['terminal-done', LIVE_TERMINAL, 'done'],
    ['terminal-interrupted', LIVE_TERMINAL, 'unknown'],
    ['terminal-interrupted-later', LIVE_TERMINAL, 'idle'],
  ];

  it.each(LIVE_CASES)('maps the recorded agent: %s', async (name, repositories, state) => {
    const { sessions, omissions } = await list(recorded(`worktree-ps-${name}`), repositories);
    // Orca reports no outcome in any of them, except for the process that died.
    expect(sessions.map((s) => [s.repositoryRef, s.agentType, s.state, s.lastTurnOutcome])).toEqual(
      [['live', 'claude', state, undefined]],
    );
    expect(omissions).toEqual([]);
  });

  it('publishes only the recorded agent of the configured repository', async () => {
    const reply = recorded('worktree-ps-terminal-working');
    const read = async (path: string) =>
      (await list(reply, [{ localRef: 'live', path }])).sessions.map((s) => s.state);
    expect(await read('C:/Users/dev/projects/demo-1')).toEqual(['working']);
    expect(await read('C:/Users/dev/projects/demo-7')).toEqual(['unknown']);
  });

  // Orca keeps `working` for about two minutes after a terminal agent is interrupted.
  // `working` over a main agent that is done means that its subagents are busy.
  it.each<[string, unknown, unknown, string]>([
    ['working', 'working', { state: 'idle' }, 'unknown'],
    ['working', 'done', { state: 'idle' }, 'working'],
    ['working', undefined, { state: 'idle' }, 'working'],
    ['working', 7, { state: 'idle' }, 'working'],
    ['working', 'working', { state: 'working' }, 'working'],
    ['working', 'working', { state: 'done' }, 'working'],
    ['working', 'working', { state: 'new' }, 'working'],
    ['working', 'working', undefined, 'working'],
    ['working', 'working', null, 'working'],
    ['working', 'working', 'odd', 'working'],
    ['working', 'working', { state: 7 }, 'working'],
    ['waiting', 'waiting', { state: 'idle' }, 'waiting_input'],
    ['done', 'done', { state: 'working' }, 'done'],
  ])(
    'maps %s with the main agent %j and the program %j to %s',
    async (state, main, programStatus, expected) => {
      const row = agent({ state, mainAgent: { state: main }, programStatus });
      const { sessions, omissions } = await list(agents(row));
      expect(sessions.map((s) => s.state)).toEqual([expected]);
      expect(omissions).toEqual([]);
    },
  );

  // `prompt` is empty until the first turn. Orca may take seconds to notice that one has started.
  it.each<[string, object, string]>([
    ['nothing else', {}, 'idle'],
    ['an idle program', { programStatus: { state: 'idle' } }, 'idle'],
    ['a program that is already working', { programStatus: { state: 'working' } }, 'unknown'],
    ['a prompt', { prompt: 'Private' }, 'done'],
    ['a prompt that is not text', { prompt: 7 }, 'done'],
    ['no prompt field', { prompt: undefined }, 'done'],
    ['no live terminal', { hasLivePty: undefined }, 'done'],
    ['an odd live terminal', { hasLivePty: 'yes' }, 'done'],
    ['an outcome', { mainAgent: { state: 'done', outcome: 'success' } }, 'done'],
    ['another state', { state: 'waiting' }, 'waiting_input'],
  ])('maps a terminal without turns, with %s', async (_, changes, expected) => {
    const fresh = { mainAgent: { state: 'done' }, prompt: '', hasLivePty: true };
    const { sessions, omissions } = await list(agents(agent({ ...fresh, ...changes })));
    expect(sessions.map((s) => s.state)).toEqual([expected]);
    expect(omissions).toEqual([]);
  });

  // ADR-005, "Estados". `superseded`, `unconfirmed` and unknown states have not been captured.
  it.each<[string, string | undefined, string, string | undefined]>([
    ['working', undefined, 'working', undefined],
    ['working', 'success', 'working', undefined],
    ['blocked', undefined, 'waiting_input', undefined],
    ['waiting', undefined, 'waiting_input', undefined],
    ['done', 'success', 'done', 'succeeded'],
    ['done', 'failure', 'failed', 'failed'],
    ['done', 'cancellation', 'done', 'cancelled'],
    ['done', undefined, 'done', undefined],
    ['done', 'superseded', 'unknown', undefined],
    ['done', 'interruption', 'unknown', undefined],
    ['done', 'unconfirmed', 'unknown', undefined],
    ['done', 'toString', 'unknown', undefined],
    ['idle', undefined, 'unknown', undefined],
  ])('maps %s with outcome %s to %s and %s', async (state, outcome, expected, lastTurn) => {
    const { sessions } = await list(agents(agent({ state, mainAgent: { outcome } })));
    expect(sessions.map((s) => [s.state, s.lastTurnOutcome])).toEqual([[expected, lastTurn]]);
  });

  it.each<[string, Reply, string]>([
    ['recorded: runtime off', recorded('agent-list-runtime-off'), 'runtime_unreachable'],
    ['recorded: runtime stale', recorded('agent-list-runtime-stale'), 'runtime_unreachable'],
    ['recorded: invalid argument', recorded('agent-list-invalid-state'), 'unexpected_response'],
    ['graph not ready', failure('graph_not_ready'), 'runtime_unreachable'],
    ['access denied', failure('runtime_access_denied'), 'permission_denied'],
    ['incompatible', failure('incompatible_runtime'), 'incompatible_version'],
    ['timeout', error('timeout'), 'timeout'],
    ['timeout inside Orca', failure('runtime_timeout'), 'timeout'],
    ['no output', { exitCode: 0, stdout: '' }, 'unexpected_response'],
    ['cut JSON', { exitCode: 0, stdout: '{"ok":true,"result":{"wor' }, 'unexpected_response'],
    ['success that exits with 1', { ...rows([]), exitCode: 1 }, 'unexpected_response'],
    ['no worktrees', success({}), 'unexpected_response'],
    ['worktrees is null', rows(null as never), 'unexpected_response'],
    ['no truncated flag', rows([], { truncated: undefined }), 'unexpected_response'],
    ['no host scope', rows([], { hostScope: undefined }), 'unexpected_response'],
  ])('fails instead of returning an empty list: %s', async (_, reply, code) => {
    await expect(list(reply)).rejects.toMatchObject({ name: 'AdapterError', code, effect: 'none' });
  });

  // From Orca's source, not captured: `hostIds` only names hosts that have rows, so having no
  // worktrees looks the same as not being able to read them.
  it('does not claim that a listing without worktrees is complete', async () => {
    const reply = rows([], { hostScope: { hostIds: [], omittedHostIds: ['local'] } });
    expect(await list(reply)).toMatchObject({ sessions: [], omissions: ['hosts_omitted'] });
  });

  it('declares what Orca leaves out', async () => {
    const reply = rows([], {
      truncated: true,
      hostScope: { hostIds: ['ssh:demo'], omittedHostIds: ['local'] },
    });
    expect((await list(reply)).omissions).toEqual(['hosts_omitted', 'truncated']);
  });

  it('ignores the sessions of other hosts, valid or not', async () => {
    const other = { hostId: 'ssh:demo' };
    expect(await list(rows([row(other), { ...other, agents: 'odd' }]))).toMatchObject({
      sessions: [],
      omissions: [],
    });
  });

  it.each<[string, unknown[]]>([
    ['worktree without a path', [{ hostId: 'local' }, row()]],
    ['worktree without a host', [{ ...row(), hostId: undefined }, row()]],
    ['worktree without an id', [{ ...row(), worktreeId: undefined }, row()]],
    ['worktree that is not an object', [null, row()]],
    ['list of agents', [row({ agents: 'odd' }), row()]],
    ['agent', [row({ agents: [{ orcaSessionId: 'x' }, agent()] })]],
  ])('drops only an invalid %s and says so', async (_, worktrees) => {
    const { sessions, omissions } = await list(rows(worktrees));
    expect(sessions.map((s) => s.externalId)).toEqual(['session-1']);
    expect(omissions).toEqual(['invalid_sessions']);
  });

  it.each<[string, object]>([
    ['no path', { path: undefined }],
    ['no host', { hostId: undefined }],
    ['no id', { worktreeId: undefined }],
  ])('omits nothing when an invalid worktree has no agents: %s', async (_, changes) => {
    const reply = rows([row({ ...changes, agents: [] }), row()]);
    expect((await list(reply)).omissions).toEqual([]);
  });

  it.each([null, undefined, '', 'a/b', 'My Agent', 7])(
    'keeps a session whose agent type is %j as unknown',
    async (agentType) => {
      const { sessions, omissions } = await list(agents(agent({ agentType, state: 'working' })));
      expect(sessions.map((s) => [s.agentType, s.state])).toEqual([['unknown', 'working']]);
      expect(omissions).toEqual([]);
    },
  );

  it('declares sessions without an id', async () => {
    const { sessions, omissions } = await list(
      agents(agent({ orcaSessionId: null }), agent({ orcaSessionId: '' }), agent()),
    );
    expect(sessions).toHaveLength(1);
    expect(omissions).toEqual(['unidentified_sessions']);
  });

  it('replaces an id that does not fit the contract with a stable hash', async () => {
    const read = async () =>
      (await list(agents(agent({ orcaSessionId: 'C:\\Users\\dev\\private' })))).sessions[0];
    const session = await read();
    expect(session?.externalId).toMatch(/^sha256\.[0-9a-f]{64}$/);
    expect(await read()).toEqual(session);
  });

  it('keeps one of several identical rows', async () => {
    const { sessions, omissions } = await list(agents(agent(), agent()));
    expect(sessions).toHaveLength(1);
    expect(omissions).toEqual([]);
  });

  it('keeps one unknown session when rows with the same id contradict each other', async () => {
    const done = agent({ mainAgent: { outcome: 'success' } });
    const working = agent({ state: 'working' });
    for (const contradictory of [
      [done, working],
      [working, done, working],
      [done, done, working],
    ]) {
      const { sessions, omissions } = await list(agents(...contradictory));
      expect(sessions).toEqual([
        {
          externalId: 'session-1',
          kind: 'unknown',
          agentType: 'claude',
          state: 'unknown',
          repositoryRef: 'demo',
          workspaceRef: expect.stringMatching(/^ws-/),
          observedAt: '2026-12-28T12:00:00.000Z',
        },
      ]);
      expect(omissions).toEqual(['unidentified_sessions']);
    }
  });

  it('keeps only what contradictory rows agree on, in any order', async () => {
    const worktrees = [
      row({ branch: 'refs/heads/a' }),
      row({
        worktreeId: 'repo-2::C:/other',
        path: 'C:/other',
        branch: 'refs/heads/b',
        agents: [agent({ agentType: 'codex' })],
      }),
    ];
    const repositories = [...DEMO, { localRef: 'another', path: 'C:/other' }];
    const inventory = await list(rows(worktrees), repositories);
    expect(inventory.sessions).toEqual([
      {
        externalId: 'session-1',
        kind: 'unknown',
        agentType: 'unknown',
        state: 'unknown',
        repositoryRef: 'another',
        observedAt: '2026-12-28T12:00:00.000Z',
      },
    ]);
    expect(await list(rows(worktrees.reverse()), repositories)).toEqual(inventory);
  });

  it('omits a branch that does not fit, not the session', async () => {
    const { sessions, omissions } = await list(rows([row({ branch: 'refs/heads/a b' })]));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).not.toHaveProperty('branch');
    expect(omissions).toEqual([]);
  });

  it('cuts at the contract limit, keeping active sessions', async () => {
    const old = Array.from({ length: LIMITS.sessionsPerInventory }, (_, i) =>
      agent({ orcaSessionId: `old-${i}` }),
    );
    const inventory = await list(
      agents(...old, agent({ orcaSessionId: 'active', state: 'working' })),
    );
    expect(SessionInventorySchema.parse(inventory)).toEqual(inventory);
    expect(inventory.sessions).toHaveLength(LIMITS.sessionsPerInventory);
    expect(inventory.sessions[0]?.externalId).toBe('active');
    expect(inventory.omissions).toEqual(['truncated']);
  });
});

describe('repositories that are not configured', () => {
  const foreign = (changes: object = {}) =>
    row({ repoId: 'repo-2', isMainWorktree: true, path: 'C:/private', ...changes });

  it('returns nothing without configuration', async () => {
    const { sessions, omissions } = await list(rows([foreign()]), []);
    expect({ sessions, omissions }).toEqual({ sessions: [], omissions: [] });
  });

  it('leaves out their sessions and branches', async () => {
    const inventory = await list(
      rows([
        foreign({ branch: 'refs/heads/secret', agents: [agent({ orcaSessionId: 'x' })] }),
        foreign({ path: 'C:/linked', isMainWorktree: false, branch: 'refs/heads/secret' }),
        foreign({ path: 'C:/folder', isMainWorktree: false, workspaceKind: 'folder-workspace' }),
        row({ branch: 'refs/heads/shared' }),
      ]),
    );
    expect(inventory.sessions.map((s) => [s.repositoryRef, s.branch])).toEqual([
      ['demo', 'shared'],
    ]);
    expect(inventory.omissions).toEqual([]);
    expect(JSON.stringify(inventory)).not.toContain('secret');
  });

  it('do not affect the omissions or the limit', async () => {
    const many = Array.from({ length: LIMITS.sessionsPerInventory + 1 }, (_, i) =>
      agent({ orcaSessionId: `foreign-${i}`, state: 'working' }),
    );
    const { sessions, omissions } = await list(
      rows([
        foreign({ agents: many }),
        foreign({ agents: 'odd' }),
        foreign({ agents: [null, agent({ orcaSessionId: null })] }),
        foreign({ agents: [agent({ state: 'working' })] }),
        foreign({ hostId: undefined }),
        foreign({ worktreeId: undefined }),
        row(),
      ]),
    );
    expect(sessions.map((s) => [s.externalId, s.state])).toEqual([['session-1', 'done']]);
    expect(omissions).toEqual([]);
  });

  // Orca does not list a main worktree hidden in its sidebar.
  describe('linked worktree whose main worktree is not listed', () => {
    const orphan = row({ repoId: 'repo-3', path: 'C:/linked' });
    const main = row({ isMainWorktree: true, agents: [] });
    const other = { localRef: 'other', path: 'C:/other' };

    it.each<[string, unknown[], OrcaRepository[]]>([
      ['the only configured repository is not listed', [orphan], DEMO],
      ['one of two configured repositories is not listed', [orphan, main], [...DEMO, other]],
      ['the main worktree has no repository id', [orphan, { ...main, repoId: undefined }], DEMO],
      ['only a linked worktree matches', [orphan, { ...main, isMainWorktree: false }], DEMO],
      ['it is only listed on another host', [orphan, { ...main, hostId: 'ssh:demo' }], DEMO],
    ])('is declared, because it may be configured: %s', async (_, worktrees, repositories) => {
      expect(await list(rows(worktrees), repositories)).toMatchObject({
        sessions: [],
        omissions: ['unidentified_sessions'],
      });
    });

    it.each<[string, unknown[], OrcaRepository[]]>([
      ['the configured repository is listed', [orphan, main], DEMO],
      [
        'all of them are listed',
        [
          orphan,
          main,
          row({ repoId: 'repo-2', path: 'C:/other', isMainWorktree: true, agents: [] }),
        ],
        [...DEMO, other],
      ],
      [
        'the configured one is a folder, which has no worktrees',
        [orphan, row({ workspaceKind: 'folder-workspace', agents: [] })],
        DEMO,
      ],
      ['it has no agents', [{ ...orphan, agents: [] }], DEMO],
    ])('belongs to somebody else and is ignored: %s', async (_, worktrees, repositories) => {
      expect(await list(rows(worktrees), repositories)).toMatchObject({
        sessions: [],
        omissions: [],
      });
    });
  });

  it('never declares omissions without configuration', async () => {
    const reply = rows([null, { hostId: 'local' }, row({ path: 'C:/linked' }), foreign()], {
      truncated: true,
      hostScope: { hostIds: [], omittedHostIds: ['local'] },
    });
    expect(await list(reply, [])).toMatchObject({ sessions: [], omissions: [] });
    await expect(list(failure('runtime_unavailable'), [])).rejects.toThrow(AdapterError);
  });
});

describe('repositoryRef', () => {
  const read = async (
    worktrees: unknown[],
    repositories: OrcaRepository[],
    platform?: NodeJS.Platform,
  ) => {
    const { sessions, omissions } = await list(rows(worktrees), repositories, platform);
    return { refs: sessions.map((s) => s.repositoryRef), omissions };
  };

  it('resolves the recorded worktrees from the configuration', async () => {
    const { sessions } = await setup({}, [
      { localRef: 'repo-demo', path: 'c:\\users\\dev\\projects\\demo-13\\' },
    ]).adapter.listSessions();
    expect(sessions.map((s) => [s.repositoryRef, s.branch])).toEqual([
      ['repo-demo', 'feat/demo-14'],
    ]);
  });

  it('resolves a worktree through the main worktree of its repository', async () => {
    // Without agents or id, but enough to place the others.
    const main = { hostId: 'local', repoId: 'repo-1', isMainWorktree: true, path: '/srv/demo' };
    const linked = row({ path: '/srv/worktrees/a' });
    const repositories = [{ localRef: 'demo', path: '/srv/demo' }];
    expect((await read([linked, main], repositories, 'linux')).refs).toEqual(['demo']);
    expect(
      (await read([{ ...linked, repoId: 'repo-2' }, main], repositories, 'linux')).refs,
    ).toEqual([]);
  });

  it('gives up when a repository has contradictory main worktrees', async () => {
    const main = (path: string) => row({ isMainWorktree: true, path, agents: [] });
    const repositories = [
      { localRef: 'one', path: '/srv/one' },
      { localRef: 'two', path: '/srv/two' },
    ];
    expect(
      await read([main('/srv/one'), main('/srv/two'), row({ path: '/x' })], repositories, 'linux'),
    ).toEqual({ refs: [], omissions: ['unidentified_sessions'] });
  });

  it.each<[string, string, string, NodeJS.Platform, boolean]>([
    ['case on Windows', 'C:/Work/Demo', 'c:\\work\\demo', 'win32', true],
    ['case on Linux', '/srv/Demo', '/srv/demo', 'linux', false],
    ['a subdirectory', '/srv/demo/sub', '/srv/demo', 'linux', false],
    ['a common prefix', '/srv/demo-2', '/srv/demo', 'linux', false],
    ['dot segments', '/srv/demo/../demo', '/srv/demo', 'linux', true],
    ['a POSIX path on Windows', '/work/demo', 'C:\\work\\demo', 'win32', false],
    ['a relative path', 'srv/demo', '/srv/demo', 'linux', false],
    ['WSL', '//wsl.localhost/Ubuntu/srv/demo/', WSL, 'win32', true],
    ['case in WSL', '\\\\wsl.localhost\\Ubuntu\\srv\\Demo', WSL, 'win32', false],
  ])('compares paths: %s', async (_, worktree, path, platform, matches) => {
    const worktrees = [row({ path: worktree, isMainWorktree: true })];
    expect((await read(worktrees, [{ localRef: 'demo', path }], platform)).refs).toEqual(
      matches ? ['demo'] : [],
    );
  });

  it.each(['//demo', '\\\\demo', '\\\\demo\\', '\\\\?\\C:\\demo', '\\demo'])(
    'refuses %s as a repository path on Windows',
    (path) => {
      expect(() => setup({}, [{ localRef: 'demo', path }])).toThrow(/absolute path/);
    },
  );
});

describe('privacy', () => {
  /** Every text in the recorded output except the values the contract allows. */
  function privateTexts(value: unknown, key = ''): string[] {
    if (typeof value === 'string') {
      const allowed = ['orcaSessionId', 'agentType', 'state', 'outcome'].includes(key);
      return allowed || value.length < 8 ? [] : [value];
    }
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([name, item]) =>
      privateTexts(item, Array.isArray(value) ? key : name),
    );
  }

  afterEach(() => vi.restoreAllMocks());

  it('neither returns nor logs private content', async () => {
    const written: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => written.push(String(chunk)) > 0);
    }
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void written.push(inspect(args)));
    }
    const repositories = [{ localRef: 'repo-demo', path: 'C:\\Users\\dev\\projects\\demo-13' }];
    const inventory = await setup({}, repositories).adapter.listSessions();
    const failed = await list(recorded('agent-list-runtime-off')).catch((e: unknown) => e);
    vi.restoreAllMocks();

    expect(written).toEqual([]);
    expect(inventory.sessions.some((s) => s.repositoryRef === 'repo-demo')).toBe(true);
    const texts = privateTexts(fixture('worktree-ps').stdout);
    expect(texts.length).toBeGreaterThan(100);
    const output = JSON.stringify(inventory);
    expect(texts.filter((text) => output.includes(JSON.stringify(text).slice(1, -1)))).toEqual([]);
    expect(output).not.toMatch(/Synthetic|Users|::/);

    // The whole content of the error, so nothing from Orca fits in it. The stack frames are left out:
    // they are not Orca's and contain the path of this checkout.
    if (!(failed instanceof AdapterError)) throw new Error('expected an AdapterError');
    const message = 'Adapter operation failed: runtime_unreachable';
    const content = Object.fromEntries(
      Reflect.ownKeys(failed).map((key) => [key, Reflect.get(failed, key)]),
    );
    expect(content).toEqual({
      name: 'AdapterError',
      message,
      code: 'runtime_unreachable',
      effect: 'none',
      stack: expect.any(String),
    });
    const lines = (failed.stack ?? '').split('\n').filter((line) => !/^ {4}at /.test(line));
    expect(lines).toEqual([expect.stringMatching(new RegExp(`^\\w+: ${message}$`))]);
  });
});
