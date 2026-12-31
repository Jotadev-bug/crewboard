import {
  type BoardColumn,
  BoardSnapshotSchema,
  LIMITS,
  type ProjectListResponse,
  type ProjectResponse,
  TASK_STATES,
} from '@crewboard/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Board,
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
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  pauseOn,
  type Reply,
  rowsOf,
} from './harness.js';

/** Valid, and of nothing that exists. */
const ID = '01890a5d-ac96-774b-bcce-b302099a8057';

describeWithDatabase('projects and columns', () => {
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
  const newEvents = async (after: number) =>
    (await eventsOf(h.pool, team.orgId))
      .slice(after)
      .map((event) => [event.type, event.resource_id, event.payload]);
  const patch = (board: Board, body: object) => team.admin.patch<ProjectResponse>(board.path, body);
  const archive = async (board: Board, expectedVersion = 1) =>
    expectOk(await patch(board, { expectedVersion, archived: true }));

  it('creates a project with one column per state', async () => {
    team = await createTeam(h);
    const reply = await team.admin.post<ProjectResponse>(`${team.base}/projects`, {
      name: '  Website ',
      description: 'Two\nlines',
    });
    expect(reply.status).toBe(201);
    const { project, columns } = reply.body;
    expect(project).toEqual({
      id: expect.any(String),
      name: 'Website',
      description: 'Two\nlines',
      version: 1,
      createdAt: expect.any(String),
      archivedAt: null,
    });
    expect(columns.map(({ kind }) => kind)).toEqual([...TASK_STATES]);
    expect(columns.map(({ name }) => name)).toEqual([
      'Por hacer',
      'Lista para empezar',
      'En curso',
      'Espera respuesta',
      'Bloqueada',
      'En revisión',
      'Hecha',
    ]);
    expect(await newEvents(0)).toEqual([['project.created', project.id, { version: 1 }]]);
    const board = await team.viewer.get(`${team.base}/projects/${project.id}/board`);
    expect(board.body).toEqual({ schemaVersion: 1, cursor: '1', project, columns, tasks: [] });
  });

  it('lists the projects by name, also the archived ones', async () => {
    team = await createTeam(h);
    const zeta = await createBoard(team, 'zeta');
    await createBoard(team, 'Beta');
    await createBoard(team, 'alfa');
    await archive(zeta);
    const { body } = await team.viewer.get<ProjectListResponse>(`${team.base}/projects`);
    expect(body.projects.map(({ name, archivedAt }) => [name, archivedAt !== null])).toEqual([
      ['alfa', false],
      ['Beta', false],
      ['zeta', true],
    ]);
  });

  it('changes only what it is told, with its version and its event', async () => {
    const board = await setUp();
    const renamed = expectOk(await patch(board, { expectedVersion: 1, name: 'Renamed' }));
    expect(renamed.project).toEqual({ ...board.project, name: 'Renamed', version: 2 });
    expect(renamed.columns).toEqual(board.columns);
    const described = expectOk(await patch(board, { expectedVersion: 2, description: 'New' }));
    expect(described.project).toMatchObject({ name: 'Renamed', description: 'New', version: 3 });
    expect(await newEvents(1)).toEqual([
      ['project.updated', board.project.id, { version: 2 }],
      ['project.updated', board.project.id, { version: 3 }],
    ]);
  });

  it('does not count as a change what leaves everything the same', async () => {
    const board = await setUp();
    const [first] = board.columns as [BoardColumn];
    const replies = [
      await patch(board, { expectedVersion: 1, name: 'Project', archived: false }),
      await team.admin.patch<ProjectResponse>(`${board.path}/columns/${first.id}`, {
        expectedVersion: 1,
        name: first.name,
      }),
      await team.admin.post<ProjectResponse>(`${board.path}/columns/reorder`, {
        expectedVersion: 1,
        columnIds: board.columns.map(({ id }) => id),
      }),
    ];
    for (const { status, body } of replies) {
      expect([status, body.project.version]).toEqual([200, 1]);
    }
    expect(await newEvents(1)).toEqual([]);
  });

  it('creates, renames and reorders columns', async () => {
    const board = await setUp();
    const created = await team.admin.post<ProjectResponse>(`${board.path}/columns`, {
      expectedVersion: 1,
      name: 'Accepted',
      kind: 'Done',
    });
    expect(created.status).toBe(201);
    const column = created.body.columns.at(-1);
    expect(created.body.columns).toHaveLength(8);
    expect(column).toMatchObject({ name: 'Accepted', kind: 'Done' });

    const renamed = expectOk(
      await team.admin.patch<ProjectResponse>(`${board.path}/columns/${column?.id}`, {
        expectedVersion: 2,
        name: 'Shipped',
      }),
    );
    expect(renamed.columns.at(-1)).toEqual({ ...column, name: 'Shipped' });

    const columnIds = renamed.columns.map(({ id }) => id).reverse();
    const reordered = expectOk(
      await team.admin.post<ProjectResponse>(`${board.path}/columns/reorder`, {
        expectedVersion: 3,
        columnIds: columnIds.map((id) => id.toUpperCase()),
      }),
    );
    expect(reordered.columns.map(({ id }) => id)).toEqual(columnIds);
    // It still goes last after reordering.
    const another = expectOk(
      await team.admin.post<ProjectResponse>(`${board.path}/columns`, {
        expectedVersion: 4,
        name: 'Later',
        kind: 'Todo',
      }),
    );
    expect(another.columns.slice(0, -1).map(({ id }) => id)).toEqual(columnIds);
    expect(another.project.version).toBe(5);
    expect((await readBoard(team, board)).columns).toEqual(another.columns);
    expect(await newEvents(1)).toEqual(
      [2, 3, 4, 5].map((version) => ['project.updated', board.project.id, { version }]),
    );
  });

  it('refuses every change made from an old version', async () => {
    const board = await setUp();
    expectOk(await patch(board, { expectedVersion: 1, name: 'Newer' }));
    const before = await contentsOf(h, team.orgId);
    const columnId = board.column('Todo');
    const old = { expectedVersion: 1 };
    const replies = [
      await patch(board, { ...old, name: 'Older' }),
      await patch(board, { expectedVersion: 3, name: 'From the future' }),
      await team.admin.post(`${board.path}/columns`, { ...old, name: 'x', kind: 'Todo' }),
      await team.admin.patch(`${board.path}/columns/${columnId}`, { ...old, name: 'x' }),
      await team.admin.post(`${board.path}/columns/reorder`, {
        ...old,
        columnIds: board.columns.map(({ id }) => id).reverse(),
      }),
      await team.admin.post(`${board.path}/columns/${columnId}/delete`, old),
    ];
    expect(replies.map(outcomeOf)).toEqual(Array(6).fill([409, 'version_conflict']));
    expect(await contentsOf(h, team.orgId)).toEqual(before);
  });

  it('only reorders exactly the columns of the project', async () => {
    const board = await setUp();
    const other = await createBoard(team);
    const ids = board.columns.map(({ id }) => id);
    const [first = ''] = ids;
    const reorder = (columnIds: string[]) =>
      team.admin.post(`${board.path}/columns/reorder`, { expectedVersion: 1, columnIds });
    for (const wrong of [
      ids.slice(1),
      [...ids, ID],
      [...ids.slice(1), other.column('Todo')],
      // The same column twice, written differently.
      [...ids.slice(0, -1), first.toUpperCase()],
    ]) {
      expect(outcomeOf(await reorder(wrong))).toEqual([409, 'version_conflict']);
    }
    expect(codeOf(await reorder([]))).toBe('validation_failed');
    expect((await readBoard(team, board)).columns).toEqual(board.columns);
  });

  describe('an archived project', () => {
    it('only admits being unarchived, and can still be read', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      const shelved = await createTask(team, board);
      const taskPath = `${team.base}/tasks/${task.id}`;
      expectOk(
        await team.member.patch(`${team.base}/tasks/${shelved.id}`, {
          expectedVersion: 1,
          archived: true,
        }),
      );
      expect((await archive(board)).project).toMatchObject({
        version: 2,
        archivedAt: expect.any(String),
      });

      const before = await contentsOf(h, team.orgId);
      const columnId = board.column('Todo');
      const version = { expectedVersion: 2 };
      const replies = [
        await patch(board, { ...version, name: 'x' }),
        await patch(board, { ...version, archived: false, name: 'x' }),
        await patch(board, { ...version, archived: true }),
        // Archived comes before the version.
        await patch(board, { expectedVersion: 1, name: 'x' }),
        await team.admin.post(`${board.path}/columns`, { ...version, name: 'x', kind: 'Todo' }),
        await team.admin.patch(`${board.path}/columns/${columnId}`, { ...version, name: 'x' }),
        await team.admin.post(`${board.path}/columns/reorder`, {
          ...version,
          columnIds: board.columns.map(({ id }) => id),
        }),
        await team.admin.post(`${board.path}/columns/${columnId}/delete`, version),
        await team.member.post(`${board.path}/tasks`, { title: 'x' }),
        await team.member.patch(taskPath, { expectedVersion: 1, title: 'x' }),
        await team.member.patch(`${team.base}/tasks/${shelved.id}`, {
          expectedVersion: 2,
          archived: false,
        }),
        await team.member.post(`${taskPath}/move`, {
          expectedVersion: 1,
          columnId: board.column('Ready'),
          previousTaskId: null,
          nextTaskId: null,
        }),
        await team.member.post(`${taskPath}/comments`, { body: 'x' }),
      ];
      expect(replies.map(outcomeOf)).toEqual(
        Array(replies.length).fill([409, 'resource_archived']),
      );
      expect(await contentsOf(h, team.orgId)).toEqual(before);
      expect((await readBoard(team, board)).tasks).toMatchObject([{ id: task.id }]);
      expect(await readTask(team, task.id)).toEqual(task);

      expect(outcomeOf(await patch(board, { expectedVersion: 1, archived: false }))).toEqual([
        409,
        'version_conflict',
      ]);
      const back = expectOk(await patch(board, { ...version, archived: false }));
      expect(back.project).toEqual({ ...board.project, version: 3 });
    });
  });

  describe('deleting a column', () => {
    const remove = (board: Board, columnId: string, expectedVersion = 1) =>
      team.admin.post<ProjectResponse>(`${board.path}/columns/${columnId}/delete`, {
        expectedVersion,
      });
    const addColumn = async (board: Board, kind: string, expectedVersion: number) => {
      const reply = await team.admin.post<ProjectResponse>(`${board.path}/columns`, {
        expectedVersion,
        name: `More ${kind}`,
        kind,
      });
      return expectOk(reply).columns.at(-1)?.id ?? '';
    };

    it('needs another one of the same state', async () => {
      const board = await setUp();
      expect(outcomeOf(await remove(board, board.column('Done')))).toEqual([
        409,
        'last_column_of_kind',
      ]);
      const added = await addColumn(board, 'Done', 1);
      const { columns, project } = expectOk(await remove(board, board.column('Done'), 2));
      expect(project.version).toBe(3);
      expect(columns.map(({ id }) => id)).toEqual([
        ...board.columns.slice(0, -1).map(({ id }) => id),
        added,
      ]);
      expect(outcomeOf(await remove(board, board.column('Done'), 3))).toEqual([404, 'not_found']);
    });

    it('is refused while it has tasks that are not archived', async () => {
      const board = await setUp();
      await addColumn(board, 'Todo', 1);
      const { id } = await createTask(team, board);
      await seedTasks(h, team, board, board.column('Todo'), 1, { archived: true });
      const before = await contentsOf(h, team.orgId);
      expect(outcomeOf(await remove(board, board.column('Todo'), 2))).toEqual([
        409,
        'column_not_empty',
      ]);
      expect(await contentsOf(h, team.orgId)).toEqual(before);
      expect(await readTask(team, id)).toMatchObject({ version: 1 });
    });

    it('keeps its archived tasks, in the first other column of that state', async () => {
      const board = await setUp();
      const first = await addColumn(board, 'Done', 1);
      const second = await addColumn(board, 'Done', 2);
      const archived = await seedTasks(h, team, board, first, 2, { archived: true });
      const events = (await eventsOf(h.pool, team.orgId)).length;
      expectOk(await remove(board, first, 3));
      expect(await newEvents(events)).toEqual([
        ['project.updated', board.project.id, { version: 4 }],
      ]);
      for (const id of archived) {
        const task = await readTask(team, id);
        expect(task).toMatchObject({ columnId: board.column('Done'), version: 2 });
        const back = await team.member.patch(`${team.base}/tasks/${id}`, {
          expectedVersion: 2,
          archived: false,
        });
        expect(back.status).toBe(200);
      }
      const { tasks } = await readBoard(team, board);
      expect(tasks.map(({ id }) => id).sort()).toEqual([...archived].sort());
      expect((await readBoard(team, board)).columns.at(-1)?.id).toBe(second);
    });

    it('goes through its archived tasks in the same order as a removal of their assignee', async () => {
      const board = await setUp();
      const columnId = await addColumn(board, 'Done', 1);
      const ids = await seedTasks(h, team, board, columnId, 9, { archived: true });
      await h.pool.query('update tasks set assignee_user_id = $1 where column_id = $2', [
        team.viewer.userId,
        columnId,
      ]);
      const deadlocks = countDeadlocks(h);
      // Both need every task. Stopped halfway, each would have some if their orders were different.
      const lock = 'select 1 from tasks where id = $1 for update';
      const middle = [...ids].sort()[4];
      const [deleting, removing] = await whileHolding(h, lock, [middle], async () => {
        const deleting = remove(board, columnId, 2);
        await waitForLocks(h, 1);
        const removing = team.owner.post(`${team.base}/members/${team.viewer.userId}/remove`, {
          reassignTasksTo: team.member.userId,
        });
        await waitForLocks(h, 2);
        return [deleting, removing] as const;
      });
      expect([(await deleting).status, (await removing).status]).toEqual([200, 204]);
      expect(await deadlocks()).toBe(0);
      const rows = await rowsOf(
        h.pool,
        `select column_id, assignee_user_id, version, count(*)::int as total from tasks
          where org_id = $1 group by 1, 2, 3`,
        [team.orgId],
      );
      expect(rows).toEqual([
        {
          column_id: board.column('Done'),
          assignee_user_id: team.member.userId,
          version: 3,
          total: 9,
        },
      ]);
    });

    it('never loses the task that someone creates in it at the same time', async () => {
      const board = await setUp();
      const columnId = await addColumn(board, 'Todo', 1);
      const [deleted, ...created] = await Promise.all([
        remove(board, columnId, 2),
        ...Array.from({ length: 5 }, () =>
          team.member.post(`${board.path}/tasks`, { title: 'x', columnId }),
        ),
      ]);
      const kept = created.filter(({ status }) => status === 201).length;
      expect(created.every((r) => r.status === 201 || codeOf(r) === 'not_found')).toBe(true);
      expect(outcomeOf(deleted)).toEqual(kept > 0 ? [409, 'column_not_empty'] : [200, undefined]);
      expect((await readBoard(team, board)).tasks).toHaveLength(kept);
    });
  });

  describe('the limits', () => {
    it('counts the archived projects, and only one gets the last place', async () => {
      team = await createTeam(h);
      await h.pool.query(
        `insert into projects (org_id, name, archived_at)
         select $1, 'Project ' || i, now() from generate_series(1, $2::int) i`,
        [team.orgId, LIMITS.projectsPerOrganization - 1],
      );
      const create = () => team.admin.post(`${team.base}/projects`, { name: 'Last' });
      const replies = await Promise.all([create(), create(), create()]);
      expect(replies.map(outcomeOf).sort()).toEqual([
        [201, undefined],
        [409, 'limit_reached'],
        [409, 'limit_reached'],
      ]);
      const { projects } = expectOk(
        await team.viewer.get<ProjectListResponse>(`${team.base}/projects`),
      );
      expect(projects).toHaveLength(LIMITS.projectsPerOrganization);
    });

    it('does not let a project have more columns than allowed', async () => {
      const board = await setUp();
      const add = (expectedVersion: number) =>
        team.admin.post(`${board.path}/columns`, { expectedVersion, name: 'x', kind: 'Todo' });
      const free = LIMITS.columnsPerProject - TASK_STATES.length;
      for (let version = 1; version <= free; version += 1) expectOk(await add(version));
      expect(outcomeOf(await add(free))).toEqual([409, 'version_conflict']);
      expect(outcomeOf(await add(free + 1))).toEqual([409, 'limit_reached']);
    });
  });

  it('lets one of two simultaneous changes win, whatever they touch', async () => {
    const board = await setUp();
    const deadlocks = countDeadlocks(h);
    const replies = await Promise.all([
      patch(board, { expectedVersion: 1, name: 'First' }),
      team.owner.patch<ProjectResponse>(board.path, { expectedVersion: 1, description: 'Second' }),
      team.owner.post<ProjectResponse>(`${board.path}/columns`, {
        expectedVersion: 1,
        name: 'Third',
        kind: 'Todo',
      }),
    ]);
    expect(await deadlocks()).toBe(0);
    const winners = replies.filter(({ status }) => status < 300);
    expect(winners).toHaveLength(1);
    expect(replies.filter((reply) => codeOf(reply) === 'version_conflict')).toHaveLength(2);
    const { project, columns } = await readBoard(team, board);
    expect({ project, columns }).toEqual({
      project: winners[0]?.body.project,
      columns: winners[0]?.body.columns,
    });
    expect(await newEvents(1)).toHaveLength(1);
  });

  it('makes the second change wait for the first, instead of undoing one of them', async () => {
    const board = await setUp();
    const add = (actor = team.admin) =>
      actor.post(`${board.path}/columns`, { expectedVersion: 1, name: 'x', kind: 'Todo' });
    const deadlocks = countDeadlocks(h);
    const pause = await pauseOn(h.pool, 'board_columns', 'insert');
    const first = add();
    await pause.reached();
    const second = add(team.owner);
    await waitForLocks(h, 2);
    await pause.release();
    expect([outcomeOf(await first), outcomeOf(await second)]).toEqual([
      [201, undefined],
      [409, 'version_conflict'],
    ]);
    expect(await deadlocks()).toBe(0);
    expect((await readBoard(team, board)).columns).toHaveLength(TASK_STATES.length + 1);
  });

  it('reads the role again when the change begins, not only at the door', async () => {
    const board = await setUp();
    const before = await contentsOf(h, team.orgId);
    const columnPath = `${board.path}/columns/${board.column('Todo')}`;
    const version = { expectedVersion: 1 };
    // Holds the membership as a change of role does, once the guard has already passed.
    const demotion = `update organization_members set role = 'member' where org_id = $1 and user_id = $2`;
    const ids = [team.orgId, team.admin.userId];
    const pending = await whileHolding(h, demotion, ids, async () => {
      const pending = [
        team.admin.post(`${team.base}/projects`, { name: 'x' }),
        patch(board, { ...version, name: 'x' }),
        team.admin.post(`${board.path}/columns`, { ...version, name: 'x', kind: 'Todo' }),
        team.admin.patch(columnPath, { ...version, name: 'x' }),
        team.admin.post(`${board.path}/columns/reorder`, {
          ...version,
          columnIds: board.columns.map(({ id }) => id).reverse(),
        }),
        team.admin.post(`${columnPath}/delete`, version),
      ];
      await waitForLocks(h, pending.length);
      return pending;
    });
    const replies: Reply<unknown>[] = await Promise.all(pending);
    expect(replies.map(outcomeOf)).toEqual(Array(6).fill([403, 'forbidden']));
    expect(await contentsOf(h, team.orgId)).toEqual(before);
  });

  it('leaves nothing half done if the event cannot be written', async () => {
    const board = await setUp();
    const before = await contentsOf(h, team.orgId);
    const restore = await failOn(h.pool, 'events', 'insert');
    const replies = [
      await team.admin.post(`${team.base}/projects`, { name: 'x' }),
      await patch(board, { expectedVersion: 1, archived: true }),
      await team.admin.post(`${board.path}/columns`, {
        expectedVersion: 1,
        name: 'x',
        kind: 'Todo',
      }),
    ];
    await restore();
    expect(replies.map(outcomeOf)).toEqual(Array(3).fill([500, 'internal_error']));
    expect(await contentsOf(h, team.orgId)).toEqual(before);
  });

  describe('the board', () => {
    it('does not mix what is confirmed while it is being read', async () => {
      const board = await setUp();
      const task = await createTask(team, board);
      const cursorBefore = (await readBoard(team, board)).cursor;

      // Stops the board after its cursor and before the tasks. Editing a task needs no columns.
      const lock = 'lock table board_columns in access exclusive mode';
      const [reading, edited] = await whileHolding(h, lock, [], async () => {
        const reading = readBoard(team, board);
        await waitForLocks(h, 1);
        const edited = await team.member.patch(`${team.base}/tasks/${task.id}`, {
          expectedVersion: 1,
          title: 'Later',
        });
        return [reading, edited] as const;
      });
      const snapshot = await reading;

      expect(edited.status).toBe(200);
      expect(snapshot.tasks).toMatchObject([{ id: task.id, title: 'Task', version: 1 }]);
      expect(snapshot.cursor).toBe(cursorBefore);
      const later = await rowsOf(
        h.pool,
        'select type, resource_id from events where org_id = $1 and cursor > $2',
        [team.orgId, snapshot.cursor],
      );
      expect(later).toEqual([{ type: 'task.updated', resource_id: task.id }]);
    });

    it('is read by the same person at most three times at once', async () => {
      const board = await setUp();
      const other = await createBoard(team);
      const read = (path = board.path, actor = team.viewer) => actor.get(`${path}/board`);
      const lock = 'lock table board_columns in access exclusive mode';
      const [waiting, another] = await whileHolding(h, lock, [], async () => {
        const waiting = [read(), read(), read(other.path)];
        await waitForLocks(h, 3);
        // If it were let in, it would wait like them and never answer here.
        const refused = await Promise.race([
          read(other.path),
          new Promise<null>((resolve) => setTimeout(resolve, 2_000, null)),
        ]);
        expect(refused && outcomeOf(refused)).toEqual([429, 'rate_limited']);
        expect(refused?.headers['retry-after']).toBe('1');
        // The rest still works, for them and for everyone else.
        expect((await team.viewer.get(`${team.base}/projects`)).status).toBe(200);
        const another = read(board.path, team.member);
        await waitForLocks(h, 4);
        return [waiting, another] as const;
      });
      const replies = await Promise.all([...waiting, another]);
      expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
      expect((await read()).status).toBe(200);
    });

    it('does not count the reads that failed as if they went on', async () => {
      const board = await setUp();
      for (let i = 0; i < 4; i += 1) {
        const missing = await team.viewer.get(`${team.base}/projects/${ID}/board`);
        expect(outcomeOf(missing)).toEqual([404, 'not_found']);
      }
      expect((await team.viewer.get(`${board.path}/board`)).status).toBe(200);
    });

    it('does not let one person leave the other organizations without answers', async () => {
      const board = await setUp();
      await seedTasks(h, team, board, board.column('Todo'), LIMITS.tasksPerBoard);
      const other = await createTeam(h);
      const theirs = await createBoard(other);
      const burst = Promise.all(
        Array.from({ length: 1_000 }, () => team.viewer.get(`${board.path}/board`)),
      );
      const seen = [];
      for (let i = 0; i < 10; i += 1) seen.push(await other.viewer.get(`${theirs.path}/board`));
      expect(seen.map(({ status }) => status)).toEqual(Array(10).fill(200));
      const statuses = new Set((await burst).map(({ status }) => status));
      expect([...statuses].sort()).toEqual([200, 429]);
    }, 60_000);

    it('fits in the contract with every task it can have', async () => {
      const board = await setUp();
      const title = 'ñ'.repeat(LIMITS.taskTitle);
      const half = LIMITS.tasksPerBoard / 2;
      const todo = await seedTasks(h, team, board, board.column('Todo'), half, { title });
      const done = await seedTasks(h, team, board, board.column('Done'), half, { title });
      await seedTasks(h, team, board, board.column('Done'), 5, { archived: true });
      const { status, body } = await team.viewer.get(`${board.path}/board`);
      expect(status).toBe(200);
      const { tasks } = BoardSnapshotSchema.parse(body);
      expect(tasks).toHaveLength(LIMITS.tasksPerBoard);
      const inColumn = (kind: 'Todo' | 'Done') =>
        tasks.filter(({ columnId }) => columnId === board.column(kind)).map(({ id }) => id);
      expect(inColumn('Todo')).toEqual(todo);
      expect(inColumn('Done')).toEqual(done);
    });
  });

  it('answers 404 to what does not exist, in every route', async () => {
    const board = await setUp();
    const version = { expectedVersion: 1 };
    for (const id of [ID, 'not-a-uuid']) {
      const missing = `${team.base}/projects/${id}`;
      const replies = [
        await team.admin.get(`${missing}/board`),
        await team.admin.patch(missing, { ...version, name: 'x' }),
        await team.admin.post(`${missing}/columns`, { ...version, name: 'x', kind: 'Todo' }),
        await team.admin.patch(`${missing}/columns/${ID}`, { ...version, name: 'x' }),
        await team.admin.post(`${missing}/columns/reorder`, { ...version, columnIds: [ID] }),
        await team.admin.post(`${missing}/columns/${ID}/delete`, version),
        await team.admin.patch(`${board.path}/columns/${id}`, { ...version, name: 'x' }),
        await team.admin.post(`${board.path}/columns/${id}/delete`, version),
      ];
      expect(replies.map(outcomeOf)).toEqual(Array(8).fill([404, 'not_found']));
    }
  });

  it('checks the body before looking for the project', async () => {
    await setUp();
    const missing = `${team.base}/projects/${ID}`;
    const replies = [
      await team.admin.post(`${team.base}/projects`, { name: ' ' }),
      await team.admin.patch(missing, { expectedVersion: 1 }),
      await team.admin.patch(missing, { name: 'x' }),
      await team.admin.post(`${missing}/columns`, { expectedVersion: 1, name: 'x', kind: 'No' }),
      await team.admin.patch(`${missing}/columns/${ID}`, { expectedVersion: 1, name: '' }),
      await team.admin.post(`${missing}/columns/reorder`, { expectedVersion: 1, columnIds: ['x'] }),
      await team.admin.post(`${missing}/columns/${ID}/delete`, { expectedVersion: 0 }),
    ];
    expect(replies.map(outcomeOf)).toEqual(Array(7).fill([400, 'validation_failed']));
  });
});
