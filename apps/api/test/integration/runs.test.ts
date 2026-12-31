import type {
  CommandReceipt,
  CommandReceiptResponse,
  LeasedCommand,
  RunDetail,
  RunListResponse,
  RunResponse,
  RuntimeSession,
  Task,
} from '@crewboard/protocol';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { expireCommands } from '../../src/modules/runs/expiry.js';
import {
  type Board,
  codeOf,
  createBoard,
  createTask,
  createTeam,
  expectOk,
  outcomeOf,
  type Team,
  waitForLocks,
  whileHolding,
} from './board.js';
import {
  type App,
  auditOf,
  type Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  type Reply,
  rowsOf,
} from './harness.js';
import { adapterWith, createMachine, EVERYTHING, type Machine } from './remote.js';

const NOT_FOUND = [404, 'not_found'];
const FORBIDDEN = [403, 'forbidden'];
const INVALID = [400, 'validation_failed'];
const NOT_NOW = [422, 'invalid_transition'];
const LINKED = [409, 'already_linked'];
const LEASE_LOST = [409, 'lease_lost'];
const CONFLICT = [409, 'receipt_conflict'];
const ACCEPTED = [202, undefined];
const OK = [200, undefined];
const NONE = [204, undefined];

const session = (externalId: string, changes: Partial<RuntimeSession> = {}): RuntimeSession => ({
  externalId,
  kind: 'chat',
  agentType: 'claude',
  state: 'working',
  observedAt: new Date().toISOString(),
  ...changes,
});

interface Scene {
  team: Team;
  board: Board;
  task: Task;
  machine: Machine;
  /** Of the inventories of its machine. */
  epoch: string;
  sequence: number;
}

describeWithDatabase('runs and commands', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  /** The machine is of `member`. */
  async function scene(): Promise<Scene> {
    const team = await createTeam(h);
    const board = await createBoard(team);
    const task = await createTask(team, board, { title: 'Fix it', description: 'Do this' });
    const machine = await createMachine(h, team, team.member);
    return { team, board, task, machine, epoch: randomUUID(), sequence: 0 };
  }

  const ask = (s: Scene, who: Browser, path: string, body: object = {}, key?: string) =>
    who.send<RunResponse>('POST', `${s.team.base}${path}`, body, {
      ...(key !== undefined && { 'idempotency-key': key }),
    });
  const launch = (
    s: Scene,
    { who = s.team.member, key = randomUUID() as string, taskId = s.task.id, ...changes } = {} as {
      who?: Browser;
      key?: string;
      taskId?: string;
      [field: string]: unknown;
    },
  ) =>
    ask(
      s,
      who,
      `/tasks/${taskId}/runs`,
      {
        expectedVersion: s.task.version,
        hostId: s.machine.hostId,
        adapterType: 'mock',
        repositoryRef: 'demo',
        agentType: 'claude',
        ...changes,
      },
      key,
    );
  const read = async (s: Scene, runId: string) =>
    expectOk(await s.team.viewer.get<RunResponse>(`${s.team.base}/runs/${runId}`)).run;
  const allow = async (s: Scene, who: Browser, allowed: string[]) =>
    s.team.member.send('PUT', `${s.team.base}/hosts/${s.machine.hostId}/grants/${who.userId}`, {
      grants: allowed.length > 0 ? [{ repositoryRef: 'demo', allowed }] : [],
    });
  const claim = (s: Scene, app?: App) =>
    s.machine.call<LeasedCommand>('/commands/next', undefined, app);
  const report = (
    s: Scene,
    { commandId, leaseId }: Pick<LeasedCommand, 'commandId' | 'leaseId'>,
    status: CommandReceipt['status'],
    details: object = {},
  ) =>
    s.machine.call<CommandReceiptResponse>(`/commands/${commandId}/result`, {
      leaseId,
      occurredAt: new Date().toISOString(),
      status,
      ...details,
    });
  const launched = (externalSessionId?: string) => ({
    result: { kind: 'launch_agent', ...(externalSessionId && { externalSessionId }) },
  });
  const inventory = async (s: Scene, sessions: RuntimeSession[], omissions: string[] = []) => {
    s.sequence += 1;
    expectOk(
      await s.machine.call('/inventory', {
        adapterType: 'mock',
        epoch: s.epoch,
        sequence: s.sequence,
        inventory: { observedAt: new Date().toISOString(), omissions, sessions },
      }),
    );
  };
  const typesSince = async (s: Scene, from: number) =>
    (await eventsOf(h.pool, s.team.orgId)).slice(from).map(({ type }) => type);
  const countEvents = async (s: Scene) => (await eventsOf(h.pool, s.team.orgId)).length;
  /** Everything that an order can change. */
  const stored = async (s: Scene) =>
    Promise.all(
      ['runs', 'commands', 'agent_sessions', 'events', 'audit_entries'].map((table) =>
        rowsOf(h.pool, `select * from ${table} where org_id = $1 order by id`, [s.team.orgId]),
      ),
    );
  const isUnchanged = async (s: Scene, work: () => Promise<unknown>) => {
    const before = await stored(s);
    await work();
    expect(await stored(s)).toEqual(before);
  };
  const setCommand = (id: string, set: string) =>
    h.pool.query(`update commands set ${set} where id = $1`, [id]);
  const sweep = () => expireCommands(h.app.database.db, h.app.log);

  /** Asked for and taken by the connector, which has reported those receipts. */
  async function taken(s: Scene, ...statuses: ('acknowledged' | 'executing')[]) {
    const { run } = expectOk(await launch(s));
    const command = expectOk(await claim(s));
    for (const status of statuses) expectOk(await report(s, command, status));
    return { run, command };
  }
  /** With its agent working. */
  async function running(s: Scene, externalId = 'S1'): Promise<RunDetail> {
    const { run, command } = await taken(s, 'acknowledged', 'executing');
    expectOk(await report(s, command, 'succeeded', launched(externalId)));
    await inventory(s, [session(externalId)]);
    const now = await read(s, run.id);
    expect(now.state).toBe('RUNNING');
    return now;
  }
  const idOf = async (s: Scene, externalId: string) => {
    const [row] = await rowsOf<{ id: string }>(
      h.pool,
      'select id from agent_sessions where org_id = $1 and external_session_id = $2',
      [s.team.orgId, externalId],
    );
    return row?.id ?? '';
  };
  const linkedTo = async (s: Scene) =>
    (
      await rowsOf<{ external_session_id: string }>(
        h.pool,
        'select external_session_id from agent_sessions where org_id = $1 and task_id = $2',
        [s.team.orgId, s.task.id],
      )
    ).map((row) => row.external_session_id);

  it('goes from the request to a working agent, and every step is announced', async () => {
    const s = await scene();
    const from = await countEvents(s);
    const reply = await launch(s);
    expect(outcomeOf(reply)).toEqual(ACCEPTED);
    const { run } = reply.body;
    const { userId } = s.team.member;
    expect(run).toEqual({
      id: expect.any(String),
      taskId: s.task.id,
      attempt: 1,
      state: 'QUEUED',
      host: expect.objectContaining({ id: s.machine.hostId, status: 'online' }),
      adapter: { type: 'mock', simulated: true },
      repositoryRef: 'demo',
      agentType: 'claude',
      requestedBy: { userId, displayName: 'Mateo' },
      sessionId: null,
      createdAt: expect.any(String),
      startedAt: null,
      finishedAt: null,
      commands: [
        {
          id: expect.any(String),
          kind: 'launch_agent',
          state: 'queued',
          requestedBy: { userId, displayName: 'Mateo' },
          createdAt: expect.any(String),
          expiresAt: expect.any(String),
        },
      ],
    });
    const command = expectOk(await claim(s));
    expect(command).toEqual({
      schemaVersion: 1,
      commandId: run.commands[0]?.id,
      leaseId: expect.any(String),
      leaseExpiresInMs: 60_000,
      kind: 'launch_agent',
      payload: {
        runId: run.id,
        adapterType: 'mock',
        repositoryRef: 'demo',
        agentType: 'claude',
        taskTitle: 'Fix it',
        taskInstructions: 'Do this',
      },
    });
    expect((await read(s, run.id)).state).toBe('DISPATCHED');
    expectOk(await report(s, command, 'acknowledged'));
    expect((await read(s, run.id)).state).toBe('DISPATCHED');
    expect((await report(s, command, 'executing')).body).toEqual({
      schemaVersion: 1,
      commandId: command.commandId,
      state: 'executing',
    });
    expect((await read(s, run.id)).state).toBe('STARTING');
    expectOk(await report(s, command, 'succeeded', launched('S1')));
    expect(await read(s, run.id)).toMatchObject({ state: 'STARTING', sessionId: null });
    await inventory(s, [session('S1')]);
    expect(await read(s, run.id)).toMatchObject({
      state: 'RUNNING',
      sessionId: await idOf(s, 'S1'),
      startedAt: expect.any(String),
    });
    expect(await linkedTo(s)).toEqual(['S1']);
    expect(
      (await eventsOf(h.pool, s.team.orgId))
        .slice(from)
        .map(({ type, payload }) => [type, payload['state'] ?? payload['linked']]),
    ).toEqual([
      ['run.state.changed', 'QUEUED'],
      ['command.state.changed', 'queued'],
      ['command.state.changed', 'leased'],
      ['run.state.changed', 'DISPATCHED'],
      ['command.state.changed', 'acknowledged'],
      ['command.state.changed', 'executing'],
      ['run.state.changed', 'STARTING'],
      ['command.state.changed', 'succeeded'],
      ['agent.session.updated', 'working'],
      ['run.state.changed', 'RUNNING'],
      ['task.session.changed', true],
    ]);
    // Neither the instructions nor the external id leave through the web.
    const shown = await s.team.viewer.get(`${s.team.base}/runs/${run.id}`);
    expect(JSON.stringify(shown.body)).not.toMatch(/Do this|"S1"/);
  });

  it('ends the same if the inventory arrives before the receipt', async () => {
    const s = await scene();
    const { run, command } = await taken(s, 'acknowledged', 'executing');
    await inventory(s, [session('S1', { state: 'waiting_input' })]);
    expect(await read(s, run.id)).toMatchObject({ state: 'STARTING', sessionId: null });
    expectOk(await report(s, command, 'succeeded', launched('S1')));
    expect(await read(s, run.id)).toMatchObject({
      state: 'WAITING_INPUT',
      sessionId: await idOf(s, 'S1'),
    });
    expect(await linkedTo(s)).toEqual(['S1']);
  });

  it('follows its session, and only that', async () => {
    const s = await scene();
    const run = await running(s);
    const stateWith = async (changes: Partial<RuntimeSession>) => {
      await inventory(s, [session('S1', changes)]);
      return (await read(s, run.id)).state;
    };
    expect(await stateWith({ state: 'waiting_input' })).toBe('WAITING_INPUT');
    for (const state of ['idle', 'done', 'failed', 'unknown'] as const) {
      expect(await stateWith({ state })).toBe('WAITING_INPUT');
    }
    expect(await stateWith({ state: 'working' })).toBe('RUNNING');
  });

  it('does not take the link of a session or a task that has another one', async () => {
    const s = await scene();
    const other = await createTask(s.team, s.board);
    await inventory(s, [session('S1'), session('S2')]);
    const link = async (taskId: string, externalId: string) =>
      outcomeOf(
        await s.team.member.send(
          'PUT',
          `${s.team.base}/tasks/${taskId}/sessions/${await idOf(s, externalId)}`,
        ),
      );
    // The session of the launch is linked to another task.
    expect(await link(other.id, 'S1')).toEqual(NONE);
    const first = await running(s, 'S1');
    expect(await linkedTo(s)).toEqual([]);
    expectOk(await ask(s, s.team.member, `/runs/${first.id}/close`, { outcome: 'FAILED' }));
    // The task has a session that no run of it had.
    await inventory(s, [session('S1'), session('S2')]);
    expect(await link(s.task.id, 'S2')).toEqual(NONE);
    const second = await running(s, 'S3');
    expect(second.attempt).toBe(2);
    expect(await linkedTo(s)).toEqual(['S2']);
  });

  it('replaces the link of an earlier run of the task that has ended', async () => {
    const s = await scene();
    const first = await running(s, 'S1');
    expectOk(await ask(s, s.team.member, `/runs/${first.id}/close`, { outcome: 'SUCCEEDED' }));
    expect(await linkedTo(s)).toEqual(['S1']);
    await running(s, 'S2');
    expect(await linkedTo(s)).toEqual(['S2']);
  });

  it('lets each one ask for what they are allowed', async () => {
    const s = await scene();
    const { admin, member, owner, viewer } = s.team;
    const stranger = (await createTeam(h)).owner;
    const run = await running(s);
    const other = await createTask(s.team, s.board);
    const orders = [
      ['launch_agent', `/tasks/${other.id}/runs`],
      ['send_message', `/runs/${run.id}/messages`],
      ['cancel_agent', `/runs/${run.id}/cancel`],
    ] as const;
    const body = {
      expectedVersion: other.version,
      hostId: s.machine.hostId,
      adapterType: 'mock',
      repositoryRef: 'demo',
      agentType: 'claude',
      message: 'Go on',
    };
    const outcome = async (who: Browser, path: string) =>
      outcomeOf(await ask(s, who, path, body, randomUUID()));
    await isUnchanged(s, async () => {
      for (const [, path] of orders) {
        expect(await outcome(viewer, path)).toEqual(FORBIDDEN);
        expect(await outcome(admin, path)).toEqual(FORBIDDEN);
        expect(await outcome(stranger, path)).toEqual(NOT_FOUND);
        expect(outcomeOf(await ask(s, member, path, body))).toEqual(INVALID);
        expect(outcomeOf(await ask(s, member, path, body, 'short'))).toEqual(INVALID);
      }
      for (const [path, content] of [
        [`/runs/${run.id}/attach`, { sessionId: run.sessionId }],
        [`/runs/${run.id}/close`, { outcome: 'FAILED' }],
      ] as const) {
        expect(outcomeOf(await ask(s, viewer, path, content))).toEqual(FORBIDDEN);
        expect(outcomeOf(await ask(s, stranger, path, content))).toEqual(NOT_FOUND);
      }
      // Attaching is only for the owner of the machine.
      const attach = await ask(s, owner, `/runs/${run.id}/attach`, { sessionId: run.sessionId });
      expect(outcomeOf(attach)).toEqual(FORBIDDEN);
      for (const path of [`/runs/${run.id}`, `/runs?taskId=${s.task.id}`]) {
        expect(outcomeOf(await stranger.get(`${s.team.base}${path}`))).toEqual(NOT_FOUND);
      }
    });
    for (const [kind, path] of orders) {
      // Only with that permission, not with the other two.
      await allow(
        s,
        admin,
        EVERYTHING.allowed.filter((allowed) => allowed !== kind),
      );
      expect(await outcome(admin, path)).toEqual(FORBIDDEN);
      await allow(s, admin, [kind]);
      expect(await outcome(admin, path)).toEqual(ACCEPTED);
    }
    const colleague = await h.register();
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'member')`,
      [s.team.orgId, colleague.userId],
    );
    const close = (who: Browser) => ask(s, who, `/runs/${run.id}/close`, { outcome: 'FAILED' });
    expect(outcomeOf(await close(colleague))).toEqual(FORBIDDEN);
    expect(outcomeOf(await close(owner))).toEqual(OK);
    const actions = (await auditOf(h.pool, s.team.orgId)).map(({ action }) => action);
    expect(actions.filter((action) => action.startsWith('run.'))).toEqual([
      'run.requested',
      'run.requested',
      'run.message_requested',
      'run.cancel_requested',
      'run.closed',
    ]);
  });

  it('does not mix the identifiers of two organizations of the same person', async () => {
    const [a, b] = [await scene(), await scene()];
    const actor = a.team.member;
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'admin')`,
      [b.team.orgId, actor.userId],
    );
    const theirs = await running(b);
    const { run } = await taken(a, 'acknowledged', 'executing');
    await isUnchanged(b, async () => {
      expect(outcomeOf(await launch(a, { taskId: b.task.id }))).toEqual(NOT_FOUND);
      expect(outcomeOf(await launch(a, { hostId: b.machine.hostId }))).toEqual(NOT_FOUND);
      for (const [action, body] of [
        ['messages', { message: 'x' }],
        ['cancel', {}],
        ['attach', { sessionId: theirs.sessionId }],
        ['close', { outcome: 'FAILED' }],
      ] as const) {
        const path = `/runs/${theirs.id}/${action}`;
        expect(outcomeOf(await ask(a, actor, path, body, randomUUID()))).toEqual(NOT_FOUND);
      }
      const attach = { sessionId: theirs.sessionId };
      expect(outcomeOf(await ask(a, actor, `/runs/${run.id}/attach`, attach))).toEqual(NOT_FOUND);
      for (const query of [`taskId=${b.task.id}`, `projectId=${b.board.project.id}`]) {
        expect(outcomeOf(await actor.get(`${a.team.base}/runs?${query}`))).toEqual(NOT_FOUND);
      }
      expect(outcomeOf(await actor.get(`${a.team.base}/runs/${theirs.id}`))).toEqual(NOT_FOUND);
    });
  });

  it('refuses what the machine or the task cannot take, and saves nothing', async () => {
    const s = await scene();
    const refused = async (changes: Record<string, unknown>, expected: unknown[]) =>
      isUnchanged(s, async () => expect(outcomeOf(await launch(s, changes))).toEqual(expected));
    const NO = [422, 'unsupported_capability'];
    await refused({ hostId: randomUUID() }, NOT_FOUND);
    await refused({ expectedVersion: s.task.version + 1 }, [409, 'version_conflict']);
    await refused({ adapterType: 'orca' }, NO);
    await refused({ repositoryRef: 'other' }, NO);
    await refused({ agentType: 'codex' }, NO);
    for (const heartbeat of [
      { adapters: [adapterWith(false)] },
      { control: [{ ...EVERYTHING, allowed: ['cancel_agent' as const], agentTypes: [] }] },
      { mode: 'monitor' as const, adapters: [adapterWith(false)], control: [] },
    ]) {
      expect((await s.machine.beat(heartbeat)).status).toBe(204);
      await refused({}, NO);
    }
    await s.machine.beat();
    await h.pool.query(`update hosts set last_seen_at = now() - interval '46 s' where id = $1`, [
      s.machine.hostId,
    ]);
    await refused({}, [409, 'host_offline']);
    await s.machine.beat();
    await h.pool.query('update projects set archived_at = now() where id = $1', [
      s.board.project.id,
    ]);
    await refused({}, [409, 'resource_archived']);
    await h.pool.query('update projects set archived_at = null where id = $1', [
      s.board.project.id,
    ]);

    const { run } = expectOk(await launch(s));
    await refused({}, [409, 'active_run_exists']);
    for (const action of ['messages', 'cancel']) {
      const path = `/runs/${run.id}/${action}`;
      expect(outcomeOf(await ask(s, s.team.member, path, { message: 'x' }, randomUUID()))).toEqual(
        NOT_NOW,
      );
    }
    await h.pool.query(
      `insert into commands (org_id, host_id, run_id, requested_by, kind, payload, idempotency_key, expires_at)
       select $1, $2, $3, $4, 'cancel_agent', '{}', 'filler-' || i, now() + interval '5 min'
         from generate_series(1, 19) i`,
      [s.team.orgId, s.machine.hostId, run.id, s.team.member.userId],
    );
    const other = await createTask(s.team, s.board);
    await refused({ taskId: other.id, expectedVersion: other.version }, [409, 'limit_reached']);
    expect(
      (await s.team.member.post(`${s.team.base}/hosts/${s.machine.hostId}/revoke`)).status,
    ).toBe(204);
    await refused({ taskId: other.id, expectedVersion: other.version }, NOT_FOUND);
  });

  it('creates nothing if the last step of a request fails', async () => {
    const s = await scene();
    const recover = await failOn(h.pool, 'events', 'insert', {
      when: `new.org_id = '${s.team.orgId}'`,
    });
    await isUnchanged(s, async () => expect((await launch(s)).status).toBe(500));
    await recover();
    expect(outcomeOf(await launch(s))).toEqual(ACCEPTED);
  });

  it('answers a repeated request with the same run', async () => {
    const s = await scene();
    await allow(s, s.team.admin, ['launch_agent']);
    const key = randomUUID();
    const REUSED = [409, 'idempotency_key_reused'];
    const twice = await Promise.all([launch(s, { key }), launch(s, { key })]);
    expect(twice.map(outcomeOf)).toEqual([ACCEPTED, ACCEPTED]);
    const [run] = twice.map((reply) => reply.body.run);
    expect(twice[1].body.run.id).toBe(run?.id);
    await isUnchanged(s, async () => {
      // Even with another version: it was already done.
      expect(outcomeOf(await launch(s, { key, expectedVersion: 99 }))).toEqual(ACCEPTED);
      expect(outcomeOf(await launch(s, { key, agentType: 'codex' }))).toEqual(REUSED);
      expect(outcomeOf(await launch(s, { key, who: s.team.admin }))).toEqual(REUSED);
    });

    const command = expectOk(await claim(s));
    for (const status of ['acknowledged', 'executing'] as const) await report(s, command, status);
    await report(s, command, 'succeeded', launched('S1'));
    await inventory(s, [session('S1')]);
    const send = (message: string) =>
      ask(s, s.team.member, `/runs/${run?.id}/messages`, { message }, 'message-1');
    expect(outcomeOf(await send('Hello'))).toEqual(ACCEPTED);
    await isUnchanged(s, async () => {
      expect(outcomeOf(await send('Hello'))).toEqual(ACCEPTED);
      expect(outcomeOf(await send('Bye'))).toEqual(REUSED);
      expect(
        outcomeOf(await ask(s, s.team.member, `/runs/${run?.id}/cancel`, {}, 'message-1')),
      ).toEqual(REUSED);
    });
    const received = expectOk(await claim(s));
    expect(received).toMatchObject({
      kind: 'send_message',
      payload: { runId: run?.id, adapterType: 'mock', externalSessionId: 'S1', message: 'Hello' },
    });
  });

  it('starts one run when two people press at once', async () => {
    const s = await scene();
    const replies = await Promise.all([launch(s), launch(s)]);
    expect(replies.map(outcomeOf).sort()).toEqual([ACCEPTED, [409, 'active_run_exists']]);
    expect(await rowsOf(h.pool, 'select 1 from runs where task_id = $1', [s.task.id])).toHaveLength(
      1,
    );
  });

  it('gives a command to only one of two claims, and one at a time per run', async () => {
    const s = await scene();
    const run = await running(s);
    for (const message of ['1', '2']) {
      expectOk(await ask(s, s.team.member, `/runs/${run.id}/messages`, { message }, randomUUID()));
    }
    const claims = await Promise.all([claim(s), claim(s)]);
    expect(claims.map(({ status }) => status).sort()).toEqual([200, 204]);
    const first = claims.find(({ status }) => status === 200)?.body as LeasedCommand;
    expect(first.payload).toMatchObject({ message: '1' });
    for (const status of ['acknowledged', 'executing'] as const) await report(s, first, status);
    expect((await claim(s)).status).toBe(204);
    expect(outcomeOf(await report(s, first, 'succeeded', launched('S1')))).toEqual(INVALID);
    expectOk(await report(s, first, 'succeeded', { result: { kind: 'send_message' } }));
    expect((await read(s, run.id)).state).toBe('RUNNING');
    expect(expectOk(await claim(s)).payload).toMatchObject({ message: '2' });
  });

  it('waits for a command, and stops when the API closes', async () => {
    const s = await scene();
    const app = await h.start({}, undefined, undefined, 20_000);
    const waiting = claim(s, app);
    // Heard through the other process.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const startedAt = performance.now();
    expectOk(await launch(s));
    expect((await waiting).status).toBe(200);
    expect(performance.now() - startedAt).toBeLessThan(2_000);

    const idle = claim(s, app);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await app.close();
    expect((await idle).status).toBe(204);
  });

  it('keeps a single wait for each machine: a new one ends the one before', async () => {
    const s = await scene();
    const app = await h.start({}, undefined, undefined, 20_000);
    const startedAt = performance.now();
    const waits = [];
    for (let i = 0; i < 5; i += 1) {
      waits.push(claim(s, app));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const last = waits.pop();
    expect((await Promise.all(waits)).map(({ status }) => status)).toEqual([204, 204, 204, 204]);
    expect(performance.now() - startedAt).toBeLessThan(5_000);
    expectOk(await launch(s));
    expect((await last)?.status).toBe(200);
    await app.close();
  });

  it('shares with the board and the sessions a limit of reads at once', async () => {
    const s = await scene();
    const { base, viewer } = s.team;
    const lock = 'lock table agent_sessions, runs in access exclusive mode';
    const waiting = await whileHolding(h, lock, [], async () => {
      const paths = ['/sessions', '/sessions', '/sessions'];
      const runs = `/runs?taskId=${s.task.id}`;
      const waiting = [...paths, runs, runs, runs].map((path) => viewer.get(`${base}${path}`));
      await waitForLocks(h, 6);
      for (const path of ['/sessions', runs]) {
        const refused = await Promise.race([
          viewer.get(`${base}${path}`),
          new Promise<null>((resolve) => setTimeout(resolve, 2_000, null)),
        ]);
        expect(refused && outcomeOf(refused)).toEqual([429, 'rate_limited']);
      }
      return { replies: Promise.all(waiting) };
    });
    expect((await waiting.replies).map(({ status }) => status)).toEqual(Array(6).fill(200));
  });

  it('gives nothing to a machine that only watches, or that was revoked', async () => {
    const s = await scene();
    expectOk(await launch(s));
    await s.machine.beat({ mode: 'monitor', adapters: [adapterWith(false)], control: [] });
    expect((await claim(s)).status).toBe(204);
    await s.machine.beat();
    const command = expectOk(await claim(s));
    expectOk(await report(s, command, 'acknowledged'));
    await s.team.member.post(`${s.team.base}/hosts/${s.machine.hostId}/revoke`);
    await isUnchanged(s, async () => {
      expect(outcomeOf(await report(s, command, 'executing'))).toEqual([401, 'unauthenticated']);
      expect(outcomeOf(await claim(s))).toEqual([401, 'unauthenticated']);
    });
  });

  it('only accepts receipts of its own commands', async () => {
    const [a, b] = [await scene(), await scene()];
    const { command } = await taken(a);
    expect(outcomeOf(await report(b, command, 'acknowledged'))).toEqual(NOT_FOUND);
    const second = { ...a, machine: await createMachine(h, a.team, a.team.member) };
    expect(outcomeOf(await report(second, command, 'acknowledged'))).toEqual(NOT_FOUND);
    expect(outcomeOf(await a.team.member.post('/connector/commands/next'))).toEqual([
      401,
      'unauthenticated',
    ]);
  });

  it('applies each receipt once, in order', async () => {
    const s = await scene();
    const { run, command } = await taken(s);
    const failed = { code: 'operation_failed' };
    const outcome = async (reply: Promise<Reply<CommandReceiptResponse>>) => {
      const { status, body } = await reply;
      return [status, body.error?.code ?? body.state];
    };
    await isUnchanged(s, async () => {
      expect(outcomeOf(await report(s, command, 'executing'))).toEqual(NOT_NOW);
      expect(outcomeOf(await report(s, command, 'failed', failed))).toEqual(NOT_NOW);
      const old = { ...command, leaseId: randomUUID() };
      expect(outcomeOf(await report(s, old, 'acknowledged'))).toEqual(LEASE_LOST);
    });
    expectOk(await report(s, command, 'acknowledged'));
    expectOk(await report(s, command, 'executing'));
    await isUnchanged(s, async () => {
      expect(await outcome(report(s, command, 'executing'))).toEqual([200, 'executing']);
      expect(await outcome(report(s, command, 'acknowledged'))).toEqual([200, 'executing']);
      expect(outcomeOf(await report(s, command, 'rejected', { reason: 'policy_denied' }))).toEqual(
        NOT_NOW,
      );
    });
    expectOk(await report(s, command, 'failed', failed));
    expect(await read(s, run.id)).toMatchObject({
      state: 'FAILED',
      finishedAt: expect.any(String),
      commands: [{ state: 'failed', reason: 'operation_failed' }],
    });
    await isUnchanged(s, async () => {
      expect(await outcome(report(s, command, 'failed', failed))).toEqual([200, 'failed']);
      expect(await outcome(report(s, command, 'executing'))).toEqual([200, 'failed']);
      expect(outcomeOf(await report(s, command, 'succeeded', launched('S1')))).toEqual(CONFLICT);
      expect(outcomeOf(await report(s, command, 'unknown'))).toEqual(CONFLICT);
    });
  });

  it('ends the run that the connector rejects', async () => {
    const s = await scene();
    const { run, command } = await taken(s);
    expectOk(await report(s, command, 'rejected', { reason: 'concurrency_limit' }));
    expect(await read(s, run.id)).toMatchObject({
      state: 'REJECTED',
      commands: [{ state: 'rejected', reason: 'concurrency_limit' }],
    });
    expect(outcomeOf(await report(s, command, 'unknown'))).toEqual(CONFLICT);
  });

  it('gives a lease that ended to nobody else once it may have had an effect', async () => {
    const s = await scene();
    const over = `lease_until = now() - interval '1 s'`;
    const { run, command } = await taken(s, 'acknowledged');
    await setCommand(command.commandId, over);
    expect(outcomeOf(await report(s, command, 'executing'))).toEqual(LEASE_LOST);
    await sweep();
    // Back in the queue, and its run does not go back.
    expect(await read(s, run.id)).toMatchObject({
      state: 'DISPATCHED',
      commands: [{ state: 'queued' }],
    });
    const again = expectOk(await claim(s));
    expect(again.commandId).toBe(command.commandId);
    expect(again.leaseId).not.toBe(command.leaseId);
    expect(outcomeOf(await report(s, command, 'acknowledged'))).toEqual(LEASE_LOST);

    expectOk(await report(s, again, 'acknowledged'));
    expectOk(await report(s, again, 'executing'));
    await setCommand(again.commandId, over);
    const from = await countEvents(s);
    await Promise.all([sweep(), sweep()]);
    expect(await typesSince(s, from)).toEqual(['command.state.changed', 'run.state.changed']);
    expect(await read(s, run.id)).toMatchObject({
      state: 'UNKNOWN',
      commands: [{ state: 'unknown' }],
    });
    expect((await claim(s)).status).toBe(204);
    expect(outcomeOf(await launch(s))).toEqual([409, 'active_run_exists']);
    // A late result is evidence.
    expectOk(await report(s, again, 'succeeded', launched('S1')));
    expect((await read(s, run.id)).state).toBe('UNKNOWN');
    await inventory(s, [session('S1')]);
    expect((await read(s, run.id)).state).toBe('RUNNING');
  });

  it('forgets the commands that nobody took in time', async () => {
    const s = await scene();
    const stale = `expires_at = now() - interval '1 s'`;
    const { run } = expectOk(await launch(s));
    await setCommand(run.commands[0]?.id ?? '', stale);
    expect((await claim(s)).status).toBe(204);
    await sweep();
    expect(await read(s, run.id)).toMatchObject({
      state: 'EXPIRED',
      commands: [{ state: 'expired' }],
    });
    const next = await taken(s);
    await setCommand(next.command.commandId, `${stale}, lease_until = now() - interval '1 s'`);
    await sweep();
    expect((await read(s, next.run.id)).state).toBe('EXPIRED');
    expect(
      outcomeOf(await report(s, next.command, 'rejected', { reason: 'policy_denied' })),
    ).toEqual(CONFLICT);
  });

  it('cancels what was not started when the permission is taken away', async () => {
    const s = await scene();
    const { admin } = s.team;
    await allow(s, admin, ['launch_agent']);
    const { run } = expectOk(await launch(s, { who: admin }));
    // At the same time as the claim, which waits for the host.
    const [claimed] = await whileHolding(
      h,
      'select 1 from hosts where id = $1 for update',
      [s.machine.hostId],
      async () => {
        const removal = allow(s, admin, []);
        await waitForLocks(h, 1);
        const late = claim(s);
        await waitForLocks(h, 2);
        return [Promise.all([removal, late])] as const;
      },
    );
    const [removed, late] = await claimed;
    expect([removed.status, late.status]).toEqual([204, 204]);
    expect((await read(s, run.id)).state).toBe('CANCELLED');

    await allow(s, admin, ['launch_agent']);
    const second = expectOk(await launch(s, { who: admin })).run;
    const command = expectOk(await claim(s));
    expectOk(await report(s, command, 'acknowledged'));
    await allow(s, admin, []);
    expect((await read(s, second.id)).state).toBe('EXPIRED');
    expect(outcomeOf(await report(s, command, 'executing'))).toEqual(CONFLICT);

    // Once it has started, it goes on.
    await allow(s, admin, ['launch_agent']);
    const third = expectOk(await launch(s, { who: admin })).run;
    const started = expectOk(await claim(s));
    for (const status of ['acknowledged', 'executing'] as const) {
      expectOk(await report(s, started, status));
    }
    await allow(s, admin, []);
    expect((await read(s, third.id)).state).toBe('STARTING');
    expectOk(await report(s, started, 'succeeded', launched('S1')));
  });

  it('lets the owner of the machine say which is the session of a lost run', async () => {
    const s = await scene();
    const { member } = s.team;
    const other = await createTask(s.team, s.board);
    const attach = async (runId: string, sessionId: string) =>
      outcomeOf(await ask(s, member, `/runs/${runId}/attach`, { sessionId }));
    const { run, command } = await taken(s, 'acknowledged', 'executing');
    await inventory(s, [session('S1'), session('S2'), session('S3')]);
    await inventory(s, [session('S1'), session('S2')]);
    const [one, two, gone] = await Promise.all(['S1', 'S2', 'S3'].map((id) => idOf(s, id)));
    expect(await attach(run.id, one ?? '')).toEqual(NOT_NOW);
    expectOk(await report(s, command, 'unknown', { code: 'timeout' }));
    expect(await attach(run.id, gone ?? '')).toEqual(NOT_FOUND);
    expect(await attach(run.id, randomUUID())).toEqual(NOT_FOUND);
    const link = `${s.team.base}/tasks/${other.id}/sessions/${two}`;
    expectOk(await member.send('PUT', link));
    expect(await attach(run.id, two ?? '')).toEqual(LINKED);
    expect(await attach(run.id, one ?? '')).toEqual(OK);
    expect(await read(s, run.id)).toMatchObject({ state: 'RUNNING', sessionId: one });
    expect(await linkedTo(s)).toEqual(['S1']);
    await isUnchanged(s, async () => expect(await attach(run.id, one ?? '')).toEqual(OK));
    expectOk(await member.send('DELETE', link));
    // The task already has another session.
    expect(await attach(run.id, two ?? '')).toEqual(LINKED);

    // Two runs cannot have the same one.
    const launchOther = await launch(s, { taskId: other.id, expectedVersion: other.version });
    const second = expectOk(launchOther).run;
    const its = expectOk(await claim(s));
    for (const status of ['acknowledged', 'executing'] as const) await report(s, its, status);
    expectOk(await report(s, its, 'succeeded', launched()));
    expect((await read(s, second.id)).state).toBe('STARTING');
    expectOk(await member.send('DELETE', `${s.team.base}/tasks/${s.task.id}/sessions/${one}`));
    expect(await attach(second.id, one ?? '')).toEqual(LINKED);
    expect(await attach(second.id, two ?? '')).toEqual(OK);
  });

  it('is closed by a person, as its state allows', async () => {
    const s = await scene();
    const close = async (run: { id: string }, outcome: string) =>
      outcomeOf(await ask(s, s.team.member, `/runs/${run.id}/close`, { outcome }));
    const stateOf = async (run: { id: string }) => {
      const { state, commands } = await read(s, run.id);
      return [state, ...commands.map((command) => command.state)];
    };

    const { run: queued } = expectOk(await launch(s));
    expect(await close(queued, 'FAILED')).toEqual(NOT_NOW);
    expect(await close(queued, 'CANCELLED')).toEqual(OK);
    expect(await stateOf(queued)).toEqual(['CANCELLED', 'expired']);
    await isUnchanged(s, async () => {
      expect(await close(queued, 'CANCELLED')).toEqual(OK);
      expect(await close(queued, 'SUCCEEDED')).toEqual(NOT_NOW);
    });

    const { run: dispatched, command } = await taken(s, 'acknowledged');
    expect(await close(dispatched, 'SUCCEEDED')).toEqual(NOT_NOW);
    expect(await close(dispatched, 'CANCELLED')).toEqual(OK);
    expect(await stateOf(dispatched)).toEqual(['EXPIRED', 'expired']);
    expect(await close(dispatched, 'CANCELLED')).toEqual(OK);
    expect(outcomeOf(await report(s, command, 'executing'))).toEqual(CONFLICT);

    const { run: starting, command: executing } = await taken(s, 'acknowledged', 'executing');
    expect(await close(starting, 'CANCELLED')).toEqual(NOT_NOW);
    expectOk(await report(s, executing, 'unknown'));
    expect(await close(starting, 'SUCCEEDED')).toEqual(OK);
    expect(await stateOf(starting)).toEqual(['SUCCEEDED', 'unknown']);
    // What arrives later changes the command, not a run that has ended.
    expectOk(await report(s, executing, 'succeeded', launched('S0')));
    await inventory(s, [session('S0')]);
    expect(await stateOf(starting)).toEqual(['SUCCEEDED', 'succeeded']);

    const active = await running(s, 'S1');
    const message = { message: 'Wait' };
    expectOk(await ask(s, s.team.member, `/runs/${active.id}/messages`, message, randomUUID()));
    const from = await countEvents(s);
    expect(await close(active, 'CANCELLED')).toEqual(OK);
    expect(await stateOf(active)).toEqual(['CANCELLED', 'expired', 'succeeded']);
    expect(await typesSince(s, from)).toEqual(['command.state.changed', 'run.state.changed']);
    // The link stays: the agent goes on.
    expect(await linkedTo(s)).toEqual(['S1']);
    expect((await claim(s)).status).toBe(204);
  });

  it('can be closed when its machine was revoked with it in progress', async () => {
    const s = await scene();
    const { run, command } = await taken(s, 'acknowledged', 'executing');
    await s.team.member.post(`${s.team.base}/hosts/${s.machine.hostId}/revoke`);
    await setCommand(command.commandId, `lease_until = now() - interval '1 s'`);
    await sweep();
    expect(await read(s, run.id)).toMatchObject({ state: 'UNKNOWN', host: { status: 'revoked' } });
    const closed = await ask(s, s.team.admin, `/runs/${run.id}/close`, { outcome: 'FAILED' });
    expect(outcomeOf(closed)).toEqual(OK);
  });

  it('lists the runs in progress of a board and the latest of a task', async () => {
    const s = await scene();
    const list = async (query: string) => {
      const reply = await s.team.viewer.get<RunListResponse>(`${s.team.base}/runs?${query}`);
      return expectOk(reply).runs.map(({ id }) => id);
    };
    const { run: first } = expectOk(await launch(s));
    expectOk(await ask(s, s.team.member, `/runs/${first.id}/close`, { outcome: 'CANCELLED' }));
    const { run: second } = expectOk(await launch(s));
    expect(await list(`projectId=${s.board.project.id}`)).toEqual([second.id]);
    expect(await list(`taskId=${s.task.id}`)).toEqual([second.id, first.id]);
    for (const query of ['', `?taskId=${s.task.id}&projectId=${s.board.project.id}`]) {
      expect(outcomeOf(await s.team.viewer.get(`${s.team.base}/runs${query}`))).toEqual(INVALID);
    }
  });

  it('limits what a person can ask of a machine in a minute', async () => {
    const s = await scene();
    const key = randomUUID();
    const codes = [];
    for (let i = 0; i < 21; i += 1) codes.push(codeOf(await launch(s, { key })));
    expect(codes).toEqual([...Array(20).fill(undefined), 'rate_limited']);
  });

  // --- Disconnection and reconciliation (DEV-012) ---

  it('keeps everything as it was while the machine cannot be reached', async () => {
    const s = await scene();
    await running(s);
    await isUnchanged(s, async () => {
      await h.pool.query(`update hosts set last_seen_at = now() - interval '1 h' where id = $1`, [
        s.machine.hostId,
      ]);
      await sweep();
      const { state, host } = expectOk(
        await s.team.viewer.get<RunListResponse>(`${s.team.base}/runs?taskId=${s.task.id}`),
      ).runs[0] as RunDetail;
      expect([state, host.status]).toEqual(['RUNNING', 'offline']);
    });
    const from = await countEvents(s);
    await s.machine.beat();
    await s.machine.beat();
    const back = (await eventsOf(h.pool, s.team.orgId)).slice(from);
    expect(back.map(({ type, payload }) => [type, payload['status']])).toEqual([
      ['host.status.changed', 'online'],
    ]);
  });

  it('keeps the last state when the runtime is down or does not list the session', async () => {
    const s = await scene();
    const run = await running(s);
    const observed = () =>
      rowsOf(
        h.pool,
        'select runtime_state, observed_at, task_id from agent_sessions where id = $1',
        [run.sessionId],
      );
    const before = await observed();
    const from = await countEvents(s);
    await s.machine.beat({
      adapters: [
        {
          adapterType: 'mock',
          simulated: true,
          availability: { available: false, reason: 'runtime_unreachable' },
        },
      ],
    });
    await inventory(s, [], ['truncated']);
    expect(await typesSince(s, from)).toEqual([]);
    await inventory(s, []);
    // Only that it is no longer listed.
    expect(await typesSince(s, from)).toEqual(['agent.session.updated']);
    expect(await observed()).toEqual(before);
    expect((await read(s, run.id)).state).toBe('RUNNING');
  });

  it('shows an agent that ended during the outage as ended only when it is back', async () => {
    const s = await scene();
    const run = await running(s);
    await h.pool.query(`update hosts set last_seen_at = now() - interval '1 h' where id = $1`, [
      s.machine.hostId,
    ]);
    const from = await countEvents(s);
    await s.machine.beat();
    await inventory(s, [session('S1', { state: 'done', lastTurnOutcome: 'succeeded' })]);
    expect(await typesSince(s, from)).toEqual(['host.status.changed', 'agent.session.updated']);
    // How the run ended is for a person to say.
    expect((await read(s, run.id)).state).toBe('RUNNING');
  });
});
