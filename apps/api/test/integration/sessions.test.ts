import { LIMITS, type SessionListResponse, type Task } from '@crewboard/protocol';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  countDeadlocks,
  createBoard,
  createTask,
  createTeam,
  expectOk,
  outcomeOf,
  readTask,
  type Team,
  waitForLocks,
  whileHolding,
} from './board.js';
import {
  type Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  type Harness,
  rowsOf,
} from './harness.js';

const T0 = '2026-12-31T10:00:00.000Z';
const NOT_FOUND = [404, 'not_found'];
const FORBIDDEN = [403, 'forbidden'];
const DONE = [204, undefined];

describeWithDatabase('agent sessions and their tasks', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const createHost = async (team: Team, owner: Browser, row: Record<string, unknown> = {}) => {
    const hostId = await h.addRow('hosts', {
      org_id: team.orgId,
      owner_user_id: owner.userId,
      label: 'Laptop',
      os: 'linux',
      connector_version: '0.0.0',
      last_seen_at: new Date(),
      ...row,
    });
    await h.pool.query(
      `insert into host_adapters (org_id, host_id, adapter_type, simulated, available, unavailable_reason)
       values ($1, $2, 'mock', true, false, 'runtime_unreachable')`,
      [team.orgId, hostId],
    );
    return hostId;
  };
  const createSession = (team: Team, hostId: string, row: Record<string, unknown> = {}) =>
    h.addRow('agent_sessions', {
      org_id: team.orgId,
      host_id: hostId,
      adapter_type: 'mock',
      external_session_id: randomUUID(),
      runtime_state: 'idle',
      observed_at: T0,
      last_sequence: 1,
      metadata: { kind: 'chat', agentType: 'claude', workspaceRef: 'private' },
      ...row,
    });

  /** A task, and a session on a host of `member`. */
  const scene = async () => {
    const team = await createTeam(h);
    const board = await createBoard(team);
    const task = await createTask(team, board);
    const hostId = await createHost(team, team.member);
    const sessionId = await createSession(team, hostId);
    return { team, board, task, hostId, sessionId };
  };
  const pathOf = (team: Team, taskId: string, sessionId: string) =>
    `${team.base}/tasks/${taskId}/sessions/${sessionId}`;
  const link = async (actor: Browser, team: Team, task: Pick<Task, 'id'>, sessionId: string) =>
    outcomeOf(await actor.send('PUT', pathOf(team, task.id, sessionId)));
  const unlink = async (actor: Browser, team: Team, task: Pick<Task, 'id'>, sessionId: string) =>
    outcomeOf(await actor.send('DELETE', pathOf(team, task.id, sessionId)));
  const list = async (team: Team, query = '') =>
    expectOk(await team.viewer.get<SessionListResponse>(`${team.base}/sessions${query}`));
  const idsOf = async (team: Team, query = '') =>
    (await list(team, query)).sessions.map(({ id }) => id);
  const linkEvents = async (team: Team) =>
    (await eventsOf(h.pool, team.orgId)).filter(({ type }) => type === 'task.session.changed');
  const linksOf = async (team: Team) =>
    rowsOf(
      h.pool,
      'select id, task_id from agent_sessions where org_id = $1 and task_id is not null order by id',
      [team.orgId],
    );
  const revoke = (hostId: string) =>
    h.pool.query('update hosts set revoked_at = now() where id = $1', [hostId]);
  const archive = (table: 'tasks' | 'projects', id: string) =>
    h.pool.query(`update ${table} set archived_at = now() where id = $1`, [id]);

  it('are linked and unlinked by event, without touching the task', async () => {
    const { team, board, task, hostId, sessionId } = await scene();
    const before = await readTask(team, task.id);
    expect(await link(team.member, team, task, sessionId)).toEqual(DONE);
    expect(await link(team.member, team, task, sessionId)).toEqual(DONE);
    const { sessions, truncated } = await list(team, `?projectId=${board.project.id}`);
    expect(truncated).toBe(false);
    expect(sessions).toEqual([
      {
        id: sessionId,
        host: {
          id: hostId,
          label: 'Laptop',
          ownerUserId: team.member.userId,
          status: 'online',
          lastSeenAt: expect.any(String) as string,
        },
        adapter: { type: 'mock', simulated: true, available: false },
        kind: 'chat',
        agentType: 'claude',
        state: 'idle',
        observedAt: T0,
        listed: true,
        task: { id: task.id, projectId: board.project.id, title: task.title },
      },
    ]);

    // Any other member can undo it.
    expect(await unlink(team.admin, team, task, sessionId)).toEqual(DONE);
    expect(await unlink(team.admin, team, task, sessionId)).toEqual(DONE);
    expect(await idsOf(team, `?projectId=${board.project.id}`)).toEqual([]);
    const payload = { projectId: board.project.id, sessionId };
    expect(await linkEvents(team)).toEqual([
      expect.objectContaining({ resource_id: task.id, payload: { ...payload, linked: true } }),
      expect.objectContaining({ resource_id: task.id, payload: { ...payload, linked: false } }),
    ]);
    expect(await readTask(team, task.id)).toEqual(before);
  });

  it('need the membership, the role and, to link, the host', async () => {
    const { team, task, sessionId } = await scene();
    const other = await createTeam(h);
    expect(outcomeOf(await other.owner.get(`${team.base}/sessions`))).toEqual(NOT_FOUND);
    for (const change of [link, unlink]) {
      expect(await change(other.owner, team, task, sessionId)).toEqual(NOT_FOUND);
      expect(await change(team.viewer, team, task, sessionId)).toEqual(FORBIDDEN);
    }
    for (const actor of [team.admin, team.owner]) {
      expect(await link(actor, team, task, sessionId)).toEqual(FORBIDDEN);
    }
    expect(await linksOf(team)).toEqual([]);
    expect(await linkEvents(team)).toEqual([]);
  });

  it('do not mix the identifiers of two organizations of the same person', async () => {
    const [a, b] = [await scene(), await scene()];
    const actor = a.team.member;
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'owner')`,
      [b.team.orgId, actor.userId],
    );
    await h.pool.query('update hosts set owner_user_id = $1 where id = $2', [
      actor.userId,
      b.hostId,
    ]);
    expect(await link(actor, b.team, b.task, b.sessionId)).toEqual(DONE);
    for (const change of [link, unlink]) {
      expect(await change(actor, a.team, b.task, a.sessionId)).toEqual(NOT_FOUND);
      expect(await change(actor, a.team, a.task, b.sessionId)).toEqual(NOT_FOUND);
    }
    for (const query of [`projectId=${b.board.project.id}`, `hostId=${b.hostId}`]) {
      const reply = await actor.get(`${a.team.base}/sessions?${query}`);
      expect(outcomeOf(reply)).toEqual(NOT_FOUND);
    }
    expect(await idsOf(a.team)).toEqual([a.sessionId]);
    expect(await linksOf(a.team)).toEqual([]);
    expect(await linksOf(b.team)).toEqual([{ id: b.sessionId, task_id: b.task.id }]);
  });

  it('are refused by what the task, the session or the host is', async () => {
    const { team, board, task, hostId, sessionId } = await scene();
    const { member } = team;
    const none = randomUUID();
    expect(await link(member, team, { id: none }, sessionId)).toEqual(NOT_FOUND);
    expect(await link(member, team, task, none)).toEqual(NOT_FOUND);
    expect(await unlink(member, team, task, none)).toEqual(NOT_FOUND);

    const unlisted = await createSession(team, hostId, { listed: false });
    expect(await link(member, team, task, unlisted)).toEqual(NOT_FOUND);
    const revoked = await createHost(team, member, { revoked_at: new Date() });
    expect(await link(member, team, task, await createSession(team, revoked))).toEqual(NOT_FOUND);

    const archived = await createTask(team, board);
    await archive('tasks', archived.id);
    const inArchived = await createBoard(team);
    const old = await createTask(team, inArchived);
    await archive('projects', inArchived.project.id);
    for (const each of [archived, old]) {
      expect(await link(member, team, each, sessionId)).toEqual([409, 'resource_archived']);
    }

    expect(await link(member, team, task, sessionId)).toEqual(DONE);
    const [otherTask, otherSession] = [
      await createTask(team, board),
      await createSession(team, hostId),
    ];
    expect(await link(member, team, otherTask, sessionId)).toEqual([409, 'already_linked']);
    expect(await link(member, team, task, otherSession)).toEqual([409, 'already_linked']);
    // Unlinking a session from a task that is not its own leaves it as it was.
    expect(await unlink(member, team, otherTask, sessionId)).toEqual(DONE);
    expect(await linksOf(team)).toEqual([{ id: sessionId, task_id: task.id }]);
    expect(await linkEvents(team)).toHaveLength(1);
  });

  it('keep the link when all else ends, and can still be unlinked', async () => {
    const { team, board, task, hostId, sessionId } = await scene();
    await link(team.member, team, task, sessionId);
    await h.pool.query('update agent_sessions set listed = false where id = $1', [sessionId]);
    expect(await idsOf(team)).toEqual([sessionId]);
    await revoke(hostId);
    const ofBoard = `?projectId=${board.project.id}`;
    expect((await list(team, ofBoard)).sessions).toMatchObject([
      { id: sessionId, listed: false, state: 'idle', host: { status: 'revoked' } },
    ]);
    expect(await idsOf(team)).toEqual([]);
    await archive('projects', board.project.id);
    expect(await idsOf(team, ofBoard)).toEqual([sessionId]);
    await archive('tasks', task.id);
    expect(await idsOf(team, ofBoard)).toEqual([]);

    expect(await link(team.member, team, task, sessionId)).toEqual(DONE);
    expect(await linkEvents(team)).toHaveLength(1);
    expect(await unlink(team.admin, team, task, sessionId)).toEqual(DONE);
    expect(await linksOf(team)).toEqual([]);
  });

  it('are listed by host, with those that need attention first', async () => {
    const { team, hostId, sessionId } = await scene();
    const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000);
    const working = await createSession(team, hostId, { runtime_state: 'working' });
    const waiting = await createSession(team, hostId, {
      runtime_state: 'waiting_input',
      observed_at: at(1),
    });
    const recent = await createSession(team, hostId, { runtime_state: 'done', observed_at: at(9) });
    await createSession(team, hostId, { listed: false });
    const offline = await createHost(team, team.admin, { last_seen_at: at(-86_400) });
    const far = await createSession(team, offline, { observed_at: at(-1) });

    expect(await idsOf(team)).toEqual([waiting, working, recent, sessionId, far]);
    expect(await idsOf(team, `?hostId=${hostId}`)).toEqual([waiting, working, recent, sessionId]);
    // Offline changes the host, not what is known of the agent.
    expect((await list(team, `?hostId=${offline}`)).sessions).toMatchObject([
      { id: far, state: 'idle', observedAt: at(-1).toISOString(), host: { status: 'offline' } },
    ]);

    const refusals = async (query: string) =>
      outcomeOf(await team.viewer.get(`${team.base}/sessions?${query}`));
    const invalid = [400, 'validation_failed'];
    expect(await refusals(`hostId=${hostId}&projectId=${randomUUID()}`)).toEqual(invalid);
    expect(await refusals('hostId=x')).toEqual(invalid);
    expect(await refusals(`hostId=${randomUUID()}`)).toEqual(NOT_FOUND);
    expect(await refusals(`projectId=${randomUUID()}`)).toEqual(NOT_FOUND);
    await revoke(offline);
    expect(await refusals(`hostId=${offline}`)).toEqual(NOT_FOUND);
  });

  it('say when there are more than fit', async () => {
    const { team, hostId } = await scene();
    await h.pool.query(
      `insert into agent_sessions (org_id, host_id, adapter_type, external_session_id,
              runtime_state, observed_at, last_sequence, metadata)
       select org_id, host_id, adapter_type, 'extra-' || i, runtime_state, observed_at, 1, metadata
         from agent_sessions, generate_series(1, $2::int) i where host_id = $1`,
      [hostId, LIMITS.sessionsPerList],
    );
    const { sessions, truncated } = await list(team);
    expect([sessions.length, truncated]).toEqual([LIMITS.sessionsPerList, true]);
  });

  it('admit one of two links made at once, of the same task or the same session', async () => {
    const { team, board, task, hostId, sessionId } = await scene();
    const otherSession = await createSession(team, hostId);
    const otherTask = await createTask(team, board);
    const third = await createSession(team, hostId);
    const deadlocks = countDeadlocks(h);
    const race = async (pairs: [Task, string][]) => {
      const lockRow = 'select 1 from hosts where id = $1 for update';
      const waiting = await whileHolding(h, lockRow, [hostId], async () => {
        const replies = pairs.map(([t, s]) => link(team.member, team, t, s));
        await waitForLocks(h, 2);
        return [Promise.all(replies)];
      });
      return (await waiting[0])?.map(([status]) => status).sort();
    };
    expect(
      await race([
        [task, sessionId],
        [task, otherSession],
      ]),
    ).toEqual([204, 409]);
    const newTask = await createTask(team, board);
    expect(
      await race([
        [otherTask, third],
        [newTask, third],
      ]),
    ).toEqual([204, 409]);
    expect(await deadlocks()).toBe(0);
    expect(await linksOf(team)).toHaveLength(2);
    expect(await linkEvents(team)).toHaveLength(2);
  });

  it('are not linked if the host is revoked meanwhile', async () => {
    const { team, task, hostId, sessionId } = await scene();
    const statement = 'update hosts set revoked_at = now() where id = $1';
    const waiting = await whileHolding(h, statement, [hostId], async () => {
      const reply = link(team.member, team, task, sessionId);
      await waitForLocks(h, 1);
      return [reply];
    });
    expect(await waiting[0]).toEqual(NOT_FOUND);
    expect(await linksOf(team)).toEqual([]);
  });
});
