import {
  canTransitionTask,
  LIMITS,
  type Task,
  type TaskResponse,
  TASK_STATES,
  type TaskState,
} from '@crewboard/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Board,
  cardsOf,
  codeOf,
  contentsOf,
  countDeadlocks,
  createBoard,
  createTask,
  createTeam,
  expectOk,
  outcomeOf,
  readBoard,
  readTask,
  seedTasks,
  type Team,
  waitForLocks,
  whileHolding,
} from './board.js';
import {
  type Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  insert,
  pauseOn,
  rowsOf,
} from './harness.js';

/** Valid, and of nothing that exists. */
const ID = '01890a5d-ac96-774b-bcce-b302099a8057';

describeWithDatabase('tasks', () => {
  let h: Harness;
  let team: Team;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const setUp = async () => {
    team = await createTeam(h);
    return createBoard(team);
  };
  const eventCount = async () => (await eventsOf(h.pool, team.orgId)).length;
  const newEvents = async (after: number) =>
    (await eventsOf(h.pool, team.orgId))
      .slice(after)
      .map((event) => [event.type, event.resource_id, event.payload]);
  const create = (board: Board, body: object, actor = team.member) =>
    actor.post<TaskResponse>(`${board.path}/tasks`, { title: 'Task', ...body });
  const patch = (taskId: string, body: object, actor = team.member) =>
    actor.patch<TaskResponse>(`${team.base}/tasks/${taskId}`, { expectedVersion: 1, ...body });
  const move = (
    taskId: string,
    columnId: string,
    [previousTaskId, nextTaskId]: (string | null)[] = [],
    expectedVersion = 1,
    actor: Browser = team.member,
  ) =>
    actor.post<TaskResponse>(`${team.base}/tasks/${taskId}/move`, {
      expectedVersion,
      columnId,
      previousTaskId: previousTaskId ?? null,
      nextTaskId: nextTaskId ?? null,
    });
  const positionsOf = (columnId: string) =>
    rowsOf<{ id: string; position: number; version: number }>(
      h.pool,
      'select id, position, version from tasks where column_id = $1 order by position, id',
      [columnId],
    );
  const addColumn = async (board: Board, kind: TaskState, expectedVersion: number) => {
    const body = { expectedVersion, name: 'Another', kind };
    const reply = await team.admin.post<{ columns: { id: string }[] }>(
      `${board.path}/columns`,
      body,
    );
    return expectOk(reply).columns.at(-1)?.id ?? '';
  };

  describe('creating', () => {
    it('puts it last in the first column to do, with the defaults', async () => {
      const board = await setUp();
      const first = await createTask(team, board);
      const before = await eventCount();
      const reply = await create(board, { title: '  Second ' });
      expect(reply.status).toBe(201);
      expect(reply.body.task).toEqual({
        id: expect.any(String),
        projectId: board.project.id,
        columnId: board.column('Todo'),
        title: 'Second',
        description: '',
        priority: 'medium',
        assigneeUserId: null,
        version: 1,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        archivedAt: null,
      });
      const { id } = reply.body.task;
      expect(await cardsOf(team, board, board.column('Todo'))).toEqual([first.id, id]);
      expect(await newEvents(before)).toEqual([
        ['task.created', id, { projectId: board.project.id, version: 1 }],
      ]);
      expect(await readTask(team, id)).toEqual(reply.body.task);
    });

    it('takes every field, and any member as the assignee', async () => {
      const board = await setUp();
      const columnId = await addColumn(board, 'Todo', 1);
      const input = {
        title: 'T',
        description: 'a\nb',
        priority: 'urgent',
        columnId,
        assigneeUserId: team.viewer.userId,
      };
      expect(await createTask(team, board, input)).toMatchObject(input);
      const upper = {
        columnId: columnId.toUpperCase(),
        assigneeUserId: team.viewer.userId.toUpperCase(),
      };
      expect((await create(board, upper)).status).toBe(201);
      expect(await cardsOf(team, board, columnId)).toHaveLength(2);
    });

    it('is refused outside the columns to do, or for someone who is not a member', async () => {
      const board = await setUp();
      const other = await createBoard(team);
      const outsider = await h.register();
      const before = await contentsOf(h, team.orgId);
      const replies = [];
      for (const kind of TASK_STATES.slice(1)) {
        replies.push(await create(board, { columnId: board.column(kind) }));
      }
      expect(replies.map(outcomeOf)).toEqual(Array(6).fill([422, 'invalid_transition']));
      expect(outcomeOf(await create(board, { assigneeUserId: outsider.userId }))).toEqual([
        422,
        'assignee_not_member',
      ]);
      for (const columnId of [other.column('Todo'), ID]) {
        expect(outcomeOf(await create(board, { columnId }))).toEqual([404, 'not_found']);
      }
      expect(await contentsOf(h, team.orgId)).toEqual(before);
    });

    it('gives the last place of the board to only one, without counting archived tasks', async () => {
      const board = await setUp();
      await seedTasks(h, team, board, board.column('Done'), LIMITS.tasksPerBoard - 1);
      await seedTasks(h, team, board, board.column('Done'), 5, { archived: true });
      const replies = await Promise.all([1, 2, 3].map(() => create(board, {})));
      expect(replies.map(outcomeOf).sort()).toEqual([
        [201, undefined],
        [409, 'limit_reached'],
        [409, 'limit_reached'],
      ]);
      expect((await readBoard(team, board)).tasks).toHaveLength(LIMITS.tasksPerBoard);
    });

    it('gives the last place of the organization to only one, and its tasks can change hands', async () => {
      const board = await setUp();
      const other = await createBoard(team);
      const [half, rest] = [board, other].map(({ column }) => column('Done')) as [string, string];
      const seeded = LIMITS.tasksPerOrganization - 1;
      const archived = { archived: true };
      await seedTasks(h, team, board, half, Math.floor(seeded / 2), archived);
      await seedTasks(h, team, other, rest, Math.ceil(seeded / 2), archived);
      await h.pool.query('update tasks set assignee_user_id = $1 where org_id = $2', [
        team.viewer.userId,
        team.orgId,
      ]);

      // In different projects, so that their locks do not make one wait for the other.
      const pause = await pauseOn(h.pool, 'tasks', 'insert');
      const first = create(board, { assigneeUserId: team.viewer.userId });
      await pause.reached();
      const second = create(other, {}, team.admin);
      await waitForLocks(h, 2);
      await pause.release();
      expect([outcomeOf(await first), outcomeOf(await second)]).toEqual([
        [201, undefined],
        [409, 'limit_reached'],
      ]);

      const removed = await team.admin.post(`${team.base}/members/${team.viewer.userId}/remove`, {
        reassignTasksTo: team.owner.userId,
      });
      expect(removed.status).toBe(204);
      const owners = await rowsOf(
        h.pool,
        'select assignee_user_id as id, count(*)::int as total from tasks where org_id = $1 group by 1',
        [team.orgId],
      );
      expect(owners).toEqual([{ id: team.owner.userId, total: LIMITS.tasksPerOrganization }]);
    }, 60_000);

    it('gives simultaneous ones positions without gaps or repeats', async () => {
      const board = await setUp();
      const replies = await Promise.all(Array.from({ length: 10 }, () => create(board, {})));
      expect(replies.every(({ status }) => status === 201)).toBe(true);
      const positions = (await positionsOf(board.column('Todo'))).map(({ position }) => position);
      expect(positions).toEqual(positions.map((_, i) => (i + 1) * 1024));
    });
  });

  /** Leaves no room after the last card of a column. */
  const fillUp = (columnId: string) =>
    h.pool.query(
      `update tasks set position = 2147483647 - last.position + tasks.position
         from (select max(position) as position from tasks where column_id = $1) last
        where column_id = $1`,
      [columnId],
    );

  it('spreads the column when a task that is created or comes back does not fit last', async () => {
    const board = await setUp();
    const todo = board.column('Todo');
    const seeded = await seedTasks(h, team, board, todo, 3, { gap: 1 });
    const [shelved = ''] = await seedTasks(h, team, board, todo, 1, { archived: true });

    await fillUp(todo);
    const created = await createTask(team, board);
    expect(await cardsOf(team, board, todo)).toEqual([...seeded, created.id]);

    await fillUp(todo);
    expect((await patch(shelved, { archived: false })).status).toBe(200);
    expect(await cardsOf(team, board, todo)).toEqual([...seeded, created.id, shelved]);
    const rows = await positionsOf(todo);
    expect(rows.map(({ position }) => position)).toEqual([1024, 2048, 3072, 4096, 5120]);
    expect(rows.map(({ version }) => version)).toEqual([1, 1, 1, 1, 2]);
  });

  describe('editing', () => {
    it('changes only what it is told', async () => {
      const board = await setUp();
      const task = await createTask(team, board, {
        description: 'Before',
        assigneeUserId: team.member.userId,
      });
      const before = await eventCount();
      const titled = expectOk(await patch(task.id, { title: 'New' })).task;
      expect(titled).toEqual({ ...task, title: 'New', version: 2, updatedAt: titled.updatedAt });
      expect(Date.parse(titled.updatedAt)).toBeGreaterThan(Date.parse(task.updatedAt));
      const rest = { description: '', priority: 'low', assigneeUserId: null };
      expect(expectOk(await patch(task.id, { expectedVersion: 2, ...rest })).task).toMatchObject({
        title: 'New',
        version: 3,
        ...rest,
      });
      const reassigned = await patch(task.id, {
        expectedVersion: 3,
        assigneeUserId: team.viewer.userId.toUpperCase(),
      });
      expect(expectOk(reassigned).task.assigneeUserId).toBe(team.viewer.userId);
      expect(await newEvents(before)).toEqual(
        [2, 3, 4].map((version) => [
          'task.updated',
          task.id,
          { projectId: board.project.id, version },
        ]),
      );
    });

    it('does not count as a change what leaves everything the same', async () => {
      const board = await setUp();
      const task = await createTask(team, board, { assigneeUserId: team.member.userId });
      const before = await contentsOf(h, team.orgId);
      for (const body of [
        { title: ' Task ', priority: 'medium', description: '' },
        { assigneeUserId: team.member.userId.toUpperCase() },
        { archived: false },
      ]) {
        expect(await patch(task.id, body)).toMatchObject({ status: 200, body: { task } });
      }
      expect(await contentsOf(h, team.orgId)).toEqual(before);
    });

    it('refuses an old version and an assignee who is not a member', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      const outsider = await h.register();
      const before = await contentsOf(h, team.orgId);
      const assigneeUserId = outsider.userId;
      expect(outcomeOf(await patch(task.id, { expectedVersion: 2, assigneeUserId }))).toEqual([
        409,
        'version_conflict',
      ]);
      expect(outcomeOf(await patch(task.id, { assigneeUserId }))).toEqual([
        422,
        'assignee_not_member',
      ]);
      expect(await contentsOf(h, team.orgId)).toEqual(before);
    });

    it('lets only one of two simultaneous changes win, and loses neither answer', async () => {
      const board = await setUp();
      for (let round = 0; round < 5; round += 1) {
        const task = await createTask(team, board);
        const replies = await Promise.all([
          patch(task.id, { title: 'First' }),
          patch(task.id, { priority: 'urgent' }, team.admin),
        ]);
        expect(replies.map(outcomeOf).sort()).toEqual([
          [200, undefined],
          [409, 'version_conflict'],
        ]);
        const winner = replies.find(({ status }) => status === 200);
        expect(await readTask(team, task.id)).toEqual(winner?.body.task);
      }
    });
  });

  describe('archiving', () => {
    it('takes it out of the board, and then it only admits coming back', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      const last = await createTask(team, board);
      const archived = expectOk(await patch(task.id, { archived: true, title: 'Old' })).task;
      expect(archived).toMatchObject({
        title: 'Old',
        version: 2,
        archivedAt: expect.any(String),
        columnId: task.columnId,
      });
      expect(await cardsOf(team, board, task.columnId)).toEqual([last.id]);
      expect(await readTask(team, task.id)).toEqual(archived);

      const before = await contentsOf(h, team.orgId);
      const version = { expectedVersion: 2 };
      const replies = [
        await patch(task.id, { ...version, title: 'x' }),
        await patch(task.id, { ...version, archived: false, title: 'x' }),
        await patch(task.id, { ...version, archived: true }),
        await patch(task.id, { expectedVersion: 1, title: 'x' }),
        await move(task.id, task.columnId, [last.id, null], 2),
        await team.member.post(`${team.base}/tasks/${task.id}/comments`, { body: 'x' }),
      ];
      expect(replies.map(outcomeOf)).toEqual(Array(6).fill([409, 'resource_archived']));
      expect(outcomeOf(await patch(task.id, { expectedVersion: 1, archived: false }))).toEqual([
        409,
        'version_conflict',
      ]);
      expect(await contentsOf(h, team.orgId)).toEqual(before);

      const events = await eventCount();
      const back = expectOk(await patch(task.id, { ...version, archived: false })).task;
      expect(back).toMatchObject({ version: 3, archivedAt: null });
      expect(await cardsOf(team, board, task.columnId)).toEqual([last.id, task.id]);
      expect(await newEvents(events)).toEqual([
        ['task.updated', task.id, { projectId: board.project.id, version: 3 }],
      ]);
    });

    it('does not bring it back to a full board', async () => {
      const board = await setUp();
      const [id = ''] = await seedTasks(h, team, board, board.column('Done'), 1, {
        archived: true,
      });
      await seedTasks(h, team, board, board.column('Todo'), LIMITS.tasksPerBoard);
      expect(outcomeOf(await patch(id, { archived: false }))).toEqual([409, 'limit_reached']);
      await h.pool.query(
        `update tasks set archived_at = now()
          where id = (select id from tasks where column_id = $1 limit 1)`,
        [board.column('Todo')],
      );
      expect((await patch(id, { archived: false })).status).toBe(200);
    });

    it('gives the last place of the board to only one of those that come back', async () => {
      const board = await setUp();
      const done = board.column('Done');
      await seedTasks(h, team, board, done, LIMITS.tasksPerBoard - 1);
      const [a = '', b = ''] = await seedTasks(h, team, board, done, 2, { archived: true });
      const pause = await pauseOn(h.pool, 'tasks', 'update');
      const first = patch(a, { archived: false });
      await pause.reached();
      const second = patch(b, { archived: false }, team.admin);
      await waitForLocks(h, 2);
      await pause.release();
      expect([outcomeOf(await first), outcomeOf(await second)]).toEqual([
        [200, undefined],
        [409, 'limit_reached'],
      ]);
      expect((await readBoard(team, board)).tasks).toHaveLength(LIMITS.tasksPerBoard);
    });

    it('waits for the run to finish, also if nobody knows how it is', async () => {
      const board = await setUp();
      const host = await insert(h.pool, 'hosts', {
        org_id: team.orgId,
        owner_user_id: team.member.userId,
        label: 'Laptop',
        os: 'linux',
        connector_version: '0.0.0',
      });
      await insert(h.pool, 'host_adapters', {
        org_id: team.orgId,
        host_id: host,
        adapter_type: 'mock',
        simulated: true,
        available: false,
        unavailable_reason: 'runtime_unreachable',
      });
      const task = await createTask(team, board);
      const run = await insert(h.pool, 'runs', {
        org_id: team.orgId,
        task_id: task.id,
        host_id: host,
        adapter_type: 'mock',
        repository_ref: 'demo',
        agent_type: 'claude',
        requested_by: team.member.userId,
        attempt: 1,
      });
      const setState = (state: string) =>
        h.pool.query('update runs set state = $1 where id = $2', [state, run]);
      for (const state of [
        'QUEUED',
        'DISPATCHED',
        'STARTING',
        'RUNNING',
        'WAITING_INPUT',
        'UNKNOWN',
      ]) {
        await setState(state);
        expect([state, ...outcomeOf(await patch(task.id, { archived: true }))]).toEqual([
          state,
          409,
          'active_run_exists',
        ]);
      }
      // Anything else can still change.
      expect((await patch(task.id, { title: 'Still editable' })).status).toBe(200);
      await setState('FAILED');
      expect((await patch(task.id, { expectedVersion: 2, archived: true })).status).toBe(200);
    });
  });

  describe('moving', () => {
    it('allows exactly the transitions of the protocol', async () => {
      const board = await setUp();
      const twin = await addColumn(board, 'Todo', 1);
      for (const from of TASK_STATES) {
        const ids = await seedTasks(h, team, board, board.column(from), TASK_STATES.length);
        for (const [i, to] of TASK_STATES.entries()) {
          // One person can only make 120 changes per minute.
          const actor = i % 2 ? team.admin : team.owner;
          const cards = await cardsOf(team, board, board.column(to));
          const others = cards.filter((id) => id !== ids[i]);
          const reply = await move(
            ids[i] ?? '',
            board.column(to),
            [others.at(-1) ?? null, null],
            1,
            actor,
          );
          const allowed = from === to || canTransitionTask(from, to);
          expect([from, to, ...outcomeOf(reply)]).toEqual(
            allowed ? [from, to, 200, undefined] : [from, to, 422, 'invalid_transition'],
          );
        }
      }
      // Two columns of the same state are not a transition.
      const [id = ''] = await cardsOf(team, board, board.column('Todo'));
      expect((await move(id, twin, [], (await readTask(team, id)).version)).status).toBe(200);
    });

    it('puts the card exactly where it is told, with its version and its event', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      const [a = '', b = '', c = ''] = await seedTasks(h, team, board, todo, 3);
      const before = await eventCount();
      expect(expectOk(await move(c, todo, [null, a])).task.version).toBe(2);
      expect(await cardsOf(team, board, todo)).toEqual([c, a, b]);
      expect((await move(c, todo, [a, b], 2)).status).toBe(200);
      expect(await cardsOf(team, board, todo)).toEqual([a, c, b]);
      expect(
        (await move(a.toUpperCase(), todo.toUpperCase(), [b.toUpperCase(), null])).status,
      ).toBe(200);
      expect(await cardsOf(team, board, todo)).toEqual([c, b, a]);
      const ready = board.column('Ready');
      const moved = expectOk(await move(b, ready)).task;
      expect(moved).toMatchObject({ id: b, columnId: ready, version: 2 });
      expect(await cardsOf(team, board, todo)).toEqual([c, a]);
      expect(await cardsOf(team, board, ready)).toEqual([b]);
      const projectId = board.project.id;
      expect(await newEvents(before)).toEqual([
        ['task.moved', c, { projectId, version: 2, columnId: todo }],
        ['task.moved', c, { projectId, version: 3, columnId: todo }],
        ['task.moved', a, { projectId, version: 2, columnId: todo }],
        ['task.moved', b, { projectId, version: 2, columnId: ready }],
      ]);
    });

    it('refuses neighbors that are no longer there or not together', async () => {
      const board = await setUp();
      const [todo, ready] = [board.column('Todo'), board.column('Ready')];
      const [a = '', b = '', c = '', card = ''] = await seedTasks(h, team, board, todo, 4);
      const [elsewhere = ''] = await seedTasks(h, team, board, ready, 1);
      const [hidden = ''] = await seedTasks(h, team, board, todo, 1, { archived: true });
      const before = await contentsOf(h, team.orgId);
      for (const neighbors of [
        [a, c],
        [b, a],
        [null, b],
        [b, null],
        [null, null],
        [card, null],
        [null, card],
        [c, card],
        [elsewhere, null],
        [a, elsewhere],
        [hidden, null],
        [a, hidden],
        [ID, null],
        [null, ID],
      ]) {
        expect([neighbors, ...outcomeOf(await move(card, todo, neighbors))]).toEqual([
          neighbors,
          409,
          'stale_neighbors',
        ]);
      }
      expect(outcomeOf(await move(card, ready))).toEqual([409, 'stale_neighbors']);
      expect(await contentsOf(h, team.orgId)).toEqual(before);
      // An archived card between two others does not count.
      await h.pool.query('update tasks set position = 1100 where id = $1', [hidden]);
      expect((await move(card, todo, [a, b])).status).toBe(200);
      expect(await cardsOf(team, board, todo)).toEqual([a, card, b, c]);
    });

    it('checks the column, the version, the transition and the neighbors, in that order', async () => {
      const board = await setUp();
      const other = await createBoard(team);
      const [id = ''] = await seedTasks(h, team, board, board.column('Todo'), 1);
      const before = await contentsOf(h, team.orgId);
      const stale = [ID, null];
      const steps = [
        [other.column('Todo'), 9, 404, 'not_found'],
        [ID, 9, 404, 'not_found'],
        [board.column('Done'), 9, 409, 'version_conflict'],
        [board.column('Done'), 1, 422, 'invalid_transition'],
        [board.column('Ready'), 1, 409, 'stale_neighbors'],
      ] as const;
      for (const [columnId, version, ...outcome] of steps) {
        expect(outcomeOf(await move(id, columnId, stale, version))).toEqual(outcome);
      }
      expect(await contentsOf(h, team.orgId)).toEqual(before);
    });

    it('spreads the column when there is no room, without touching the others', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      const [first = '', ...rest] = await seedTasks(h, team, board, todo, 15);
      let order = [first, ...rest];
      const [last = ''] = rest.slice(-1);
      // Each one goes right after the first, in half of the room that the previous one left.
      for (const id of rest.slice(1, 13)) {
        const others = order.filter((other) => other !== id);
        expect((await move(id, todo, [first, others[1] ?? null])).status).toBe(200);
        order = [first, id, ...others.slice(1)];
        expect(await cardsOf(team, board, todo)).toEqual(order);
      }
      const positions = await positionsOf(todo);
      // It has been spread at least once: 1024 can only be halved ten times.
      // The second one never moved by itself, and began at 2048.
      expect(positions.find(({ id }) => id === rest[0])?.position).toBeGreaterThan(2048);
      expect(new Set(positions.map(({ position }) => position)).size).toBe(15);
      const versionOf = new Map(positions.map(({ id, version }) => [id, version]));
      expect([first, rest[0] ?? '', last].map((id) => versionOf.get(id))).toEqual([1, 1, 1]);
      expect(rest.slice(1, 13).map((id) => versionOf.get(id))).toEqual(Array(12).fill(2));
    });

    it('leaves the column as it was if spreading it fails', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      const [a = '', b = '', c = ''] = await seedTasks(h, team, board, todo, 3, { gap: 1 });
      const before = await contentsOf(h, team.orgId);
      const restore = await failOn(h.pool, 'events', 'insert');
      expect(outcomeOf(await move(c, todo, [a, b]))).toEqual([500, 'internal_error']);
      await restore();
      expect(await contentsOf(h, team.orgId)).toEqual(before);
      expect((await move(c, todo, [a, b])).status).toBe(200);
      expect(await cardsOf(team, board, todo)).toEqual([a, c, b]);
    });
  });

  describe('many people at once', () => {
    /** Moves like the web does: with a new board after every conflict. */
    const moveUntilDone = async (
      taskId: string,
      columnId: string,
      actor: Browser,
      place: (others: string[]) => number,
    ) => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        // Without the API: nobody can read this many boards at once.
        const [{ version } = { version: 0 }] = await rowsOf<{ version: number }>(
          h.pool,
          'select version from tasks where id = $1',
          [taskId],
        );
        const others = (await positionsOf(columnId))
          .map(({ id }) => id)
          .filter((id) => id !== taskId);
        const index = place(others);
        const neighbors = [others[index - 1] ?? null, others[index] ?? null];
        const reply = await move(taskId, columnId, neighbors, version, actor);
        if (reply.status === 200) return;
        expect(['stale_neighbors', 'version_conflict']).toContain(codeOf(reply));
      }
      throw new Error('It never got its place');
    };

    it('keeps the order with 20 simultaneous moves in a column', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      // Without room, so that some of them also spread the column.
      const ids = await seedTasks(h, team, board, todo, 20, { gap: 2 });
      const people = [team.owner, team.admin, team.member];

      // All of them from the same board: whoever arrives late is told, never answered 500.
      const deadlocks = countDeadlocks(h);
      const replies = await Promise.all(
        ids.map((id, i) => {
          const others = ids.filter((other) => other !== id);
          const at = (i * 7) % 19;
          const neighbors = [others[at - 1] ?? null, others[at] ?? null];
          return move(id, todo, neighbors, 1, people[i % 3]);
        }),
      );
      expect(await deadlocks()).toBe(0);
      const codes = replies.map((reply) => codeOf(reply) ?? 'moved');
      expect(codes).toContain('moved');
      expect(codes.filter((c) => c !== 'moved' && c !== 'stale_neighbors')).toEqual([]);
      const versions = new Map((await positionsOf(todo)).map((row) => [row.id, row.version]));
      expect(ids.map((id) => versions.get(id))).toEqual(
        codes.map((code) => (code === 'moved' ? 2 : 1)),
      );
      expect([...(await cardsOf(team, board, todo))].sort()).toEqual([...ids].sort());
      const positions = (await positionsOf(todo)).map(({ position }) => position);
      expect(new Set(positions).size).toBe(20);
    });

    it('does not put two cards in the same gap', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      const [a = '', b = '', c = '', d = ''] = await seedTasks(h, team, board, todo, 4);
      const pause = await pauseOn(h.pool, 'tasks', 'update');
      const first = move(c, todo, [a, b]);
      await pause.reached();
      const second = move(d, todo, [a, b], 1, team.admin);
      await waitForLocks(h, 2);
      await pause.release();
      expect((await first).status).toBe(200);
      expect(outcomeOf(await second)).toEqual([409, 'stale_neighbors']);
      expect(await cardsOf(team, board, todo)).toEqual([a, c, b, d]);
    });

    it('lets everyone finish when each one insists', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      const ids = await seedTasks(h, team, board, todo, 6, { gap: 1 });
      const people = [team.owner, team.admin, team.member];
      await Promise.all(
        ids.map((id, i) =>
          moveUntilDone(id, todo, people[i % 3] ?? team.owner, (others) =>
            Math.min(i, others.length),
          ),
        ),
      );
      expect([...(await cardsOf(team, board, todo))].sort()).toEqual([...ids].sort());
    });

    it('crosses cards between two columns without deadlocks', async () => {
      const board = await setUp();
      const [progress, review] = [board.column('InProgress'), board.column('InReview')];
      const right = await seedTasks(h, team, board, progress, 5, { gap: 1 });
      const left = await seedTasks(h, team, board, review, 5, { gap: 1 });
      const deadlocks = countDeadlocks(h);
      await Promise.all([
        ...right.map((id) => moveUntilDone(id, review, team.owner, () => 0)),
        ...left.map((id) => moveUntilDone(id, progress, team.admin, () => 0)),
      ]);
      expect([...(await cardsOf(team, board, review))].sort()).toEqual([...right].sort());
      expect([...(await cardsOf(team, board, progress))].sort()).toEqual([...left].sort());
      expect(await deadlocks()).toBe(0);
    });

    it('accepts one of two simultaneous moves of the same card', async () => {
      const board = await setUp();
      for (let round = 0; round < 5; round += 1) {
        const task: Task = await createTask(team, board);
        const ready = await cardsOf(team, board, board.column('Ready'));
        const others = (await cardsOf(team, board, task.columnId)).filter((id) => id !== task.id);
        const replies = await Promise.all([
          move(task.id, board.column('Ready'), [ready.at(-1) ?? null, null]),
          move(task.id, task.columnId, [null, others[0] ?? null], 1, team.admin),
        ]);
        expect(replies.map(outcomeOf).sort()).toEqual([
          [200, undefined],
          [409, 'version_conflict'],
        ]);
        expect(await readTask(team, task.id)).toEqual(
          replies.find(({ status }) => status === 200)?.body.task,
        );
      }
    });

    // ADR-002, test 10.
    it('never assigns a task to someone who is being removed', async () => {
      const board = await setUp();
      for (let round = 0; round < 12; round += 1) {
        const leaver = await h.register();
        await h.pool.query(
          `insert into organization_members (org_id, user_id, role) values ($1, $2, 'member')`,
          [team.orgId, leaver.userId],
        );
        const task = await createTask(team, board);
        const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        // Different starts, so that each one wins some of the rounds.
        const [edited, created, removed] = await Promise.all([
          wait(round % 4).then(() => patch(task.id, { assigneeUserId: leaver.userId }, team.owner)),
          wait(round % 3).then(() => create(board, { assigneeUserId: leaver.userId }, team.owner)),
          wait(3 - (round % 4)).then(() =>
            team.admin.post(`${team.base}/members/${leaver.userId}/remove`, {
              reassignTasksTo: team.viewer.userId,
            }),
          ),
        ]);
        expect(removed.status).toBe(204);
        for (const reply of [edited, created]) {
          expect([200, 201, 422]).toContain(reply.status);
          if (reply.status === 422) {
            expect(codeOf(reply)).toBe('assignee_not_member');
            continue;
          }
          // First assigned and then reassigned, each with its version.
          expect(await readTask(team, reply.body.task.id)).toMatchObject({
            assigneeUserId: team.viewer.userId,
            version: reply.body.task.version + 1,
          });
        }
      }
    }, 60_000);

    it('spreads a column while the person who has its cards is removed', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      const ids = await seedTasks(h, team, board, todo, 9, { gap: 1 });
      await h.pool.query('update tasks set assignee_user_id = $1 where column_id = $2', [
        team.viewer.userId,
        todo,
      ]);
      const [first = '', second = ''] = ids;
      const [middle, last = ''] = [ids[4], ids[8]];
      const deadlocks = countDeadlocks(h);
      // Both need every card. Stopped halfway, each would have some if their orders were different.
      const lock = 'select 1 from tasks where id = $1 for update';
      const [moving, removing] = await whileHolding(h, lock, [middle], async () => {
        const moving = move(last, todo, [first, second]);
        await waitForLocks(h, 1);
        const removing = team.admin.post(`${team.base}/members/${team.viewer.userId}/remove`, {
          reassignTasksTo: null,
        });
        await waitForLocks(h, 2);
        return [moving, removing] as const;
      });
      expect([(await moving).status, (await removing).status]).toEqual([200, 204]);
      expect(await deadlocks()).toBe(0);
      const rows = await positionsOf(todo);
      expect(rows.map(({ id }) => id)).toEqual([first, last, ...ids.slice(1, -1)]);
      // One more for the removal, and the card that moved has another one.
      expect(rows.map(({ version }) => version)).toEqual([2, 3, 2, 2, 2, 2, 2, 2, 2]);
    });

    it('assigns first and reassigns later, or finds that the person has left', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      // Stops the assignment once it holds the membership.
      const lock = 'select 1 from tasks where id = $1 for update';
      const [assigning, removing] = await whileHolding(h, lock, [task.id], async () => {
        const assigning = patch(task.id, { assigneeUserId: team.viewer.userId });
        await waitForLocks(h, 1);
        const removing = team.admin.post(`${team.base}/members/${team.viewer.userId}/remove`, {
          reassignTasksTo: team.owner.userId,
        });
        await waitForLocks(h, 2);
        return [assigning, removing] as const;
      });
      expect((await assigning).body.task).toMatchObject({
        assigneeUserId: team.viewer.userId,
        version: 2,
      });
      expect((await removing).status).toBe(204);
      const { body } = await team.owner.get<TaskResponse>(`${team.base}/tasks/${task.id}`);
      expect(body.task).toMatchObject({ assigneeUserId: team.owner.userId, version: 3 });
      const late = { expectedVersion: 3, assigneeUserId: team.viewer.userId };
      expect(outcomeOf(await patch(task.id, late))).toEqual([422, 'assignee_not_member']);
    });

    it('adds tasks after the one that is being moved to the end', async () => {
      const board = await setUp();
      const todo = board.column('Todo');
      const [a = '', b = '', c = ''] = await seedTasks(h, team, board, todo, 3);
      const [shelved = ''] = await seedTasks(h, team, board, todo, 1, { archived: true });
      const pause = await pauseOn(h.pool, 'tasks', 'update');
      const moving = move(a, todo, [c, null]);
      await pause.reached();
      const adding = [create(board, {}), patch(shelved, { archived: false }, team.admin)];
      await waitForLocks(h, 3);
      await pause.release();
      expect((await moving).status).toBe(200);
      const added = (await Promise.all(adding)).map((reply) => expectOk(reply).task.id);
      const rows = await positionsOf(todo);
      expect(rows.slice(0, 3).map(({ id }) => id)).toEqual([b, c, a]);
      expect(
        rows
          .slice(3)
          .map(({ id }) => id)
          .sort(),
      ).toEqual(added.sort());
      expect(rows.map(({ position }) => position)).toEqual([2048, 3072, 4096, 5120, 6144]);
    });

    it('changes nothing in a project that is being archived', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      const [shelved = ''] = await seedTasks(h, team, board, board.column('Done'), 1, {
        archived: true,
      });
      const before = await contentsOf(h, team.orgId);
      const archiving = 'update projects set archived_at = now() where id = $1';
      const pending = await whileHolding(h, archiving, [board.project.id], async () => {
        const pending = [
          create(board, {}),
          patch(task.id, { title: 'x' }),
          patch(shelved, { archived: false }),
          move(task.id, board.column('Ready')),
          team.member.post(`${team.base}/tasks/${task.id}/comments`, { body: 'x' }),
        ];
        await waitForLocks(h, pending.length);
        return pending;
      });
      expect((await Promise.all(pending)).map(outcomeOf)).toEqual(
        Array(5).fill([409, 'resource_archived']),
      );
      const { projects, ...rest } = before;
      expect(projects).toHaveLength(1);
      expect(await contentsOf(h, team.orgId)).toMatchObject(rest);
    });

    it('changes nothing in a task that is being archived, not even its comments', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      const events = await eventCount();
      const archiving = 'update tasks set archived_at = now() where id = $1';
      const pending = await whileHolding(h, archiving, [task.id], async () => {
        const pending = [
          patch(task.id, { title: 'x' }),
          move(task.id, board.column('Ready')),
          team.member.post(`${team.base}/tasks/${task.id}/comments`, { body: 'x' }),
        ];
        await waitForLocks(h, pending.length);
        return pending;
      });
      expect((await Promise.all(pending)).map(outcomeOf)).toEqual(
        Array(3).fill([409, 'resource_archived']),
      );
      expect(await readTask(team, task.id)).toMatchObject({
        ...task,
        archivedAt: expect.any(String),
      });
      expect(await eventCount()).toBe(events);
    });

    it('reads the role again when the change begins, not only at the door', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      // Holds the membership as a change of role does, once the guard has already passed.
      const demotion = `update organization_members set role = 'viewer' where org_id = $1 and user_id = $2`;
      const ids = [team.orgId, team.member.userId];
      const pending = await whileHolding(h, demotion, ids, async () => {
        const pending = [
          patch(task.id, { title: 'x' }),
          move(task.id, task.columnId),
          create(board, {}),
          team.member.post(`${team.base}/tasks/${task.id}/comments`, { body: 'x' }),
        ];
        await waitForLocks(h, pending.length);
        return pending;
      });
      expect((await Promise.all(pending)).map(outcomeOf)).toEqual(
        Array(4).fill([403, 'forbidden']),
      );
      expect(await readTask(team, task.id)).toEqual(task);
    });
  });

  it('answers 404 to what does not exist, after checking the body', async () => {
    const board = await setUp();
    for (const id of [ID, 'not-a-uuid']) {
      const path = `${team.base}/tasks/${id}`;
      const replies = [
        await team.member.get(path),
        await team.member.get(`${path}/comments`),
        await patch(id, { title: 'x' }),
        await move(id, board.column('Todo')),
        await team.member.post(`${path}/comments`, { body: 'x' }),
        await team.member.post(`${team.base}/projects/${id}/tasks`, { title: 'x' }),
      ];
      expect(replies.map(outcomeOf)).toEqual(Array(6).fill([404, 'not_found']));
      const invalid = [
        await team.member.get(`${path}/comments?limit=0`),
        await patch(id, {}),
        await patch(id, { columnId: ID }),
        await team.member.post(`${path}/move`, { expectedVersion: 1, columnId: ID }),
        await team.member.post(`${path}/comments`, { body: '  ' }),
        await team.member.post(`${team.base}/projects/${id}/tasks`, { title: 'two\nlines' }),
      ];
      expect(invalid.map(outcomeOf)).toEqual(Array(6).fill([400, 'validation_failed']));
    }
  });
});
