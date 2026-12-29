import { type CommentListResponse, type CommentResponse, LIMITS } from '@crewboard/protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type Board,
  createBoard,
  createTask,
  createTeam,
  expectOk,
  outcomeOf,
  type Team,
} from './board.js';
import { createHarness, describeWithDatabase, eventsOf, type Harness } from './harness.js';

describeWithDatabase('comments', () => {
  let h: Harness;
  let team: Team;
  let board: Board;
  beforeAll(async () => {
    h = await createHarness();
    team = await createTeam(h);
    board = await createBoard(team);
  });
  afterAll(() => h?.close());

  const newTask = async () => {
    const { id } = await createTask(team, board);
    return { id, path: `${team.base}/tasks/${id}/comments` };
  };
  /** Several share the instant, and `body` is their number. */
  const seed = (taskId: string, total: number, perInstant: number) =>
    h.pool.query(
      `insert into task_comments (org_id, task_id, author_user_id, body, created_at)
       select $1, $2, $3, i, '2026-01-01T00:00:00.000Z'::timestamptz
              + (i / $5::int) * interval '1 microsecond'
         from generate_series(1, $4::int) i order by i`,
      [team.orgId, taskId, team.member.userId, total, perInstant],
    );
  const list = async (path: string, query = '') =>
    expectOk(await team.viewer.get<CommentListResponse>(`${path}${query}`));

  it('adds a comment, with its author and its event', async () => {
    const task = await newTask();
    const before = (await eventsOf(h.pool, team.orgId)).length;
    const reply = await team.member.post<CommentResponse>(task.path, {
      body: '  <b>one</b>\ntwo ',
    });
    expect(reply.status).toBe(201);
    const { comment } = reply.body;
    expect(comment).toEqual({
      id: expect.any(String),
      author: { userId: team.member.userId, displayName: 'Mateo' },
      body: '<b>one</b>\ntwo',
      createdAt: expect.any(String),
    });
    expect((await eventsOf(h.pool, team.orgId)).slice(before)).toEqual([
      { type: 'task.comment.created', resource_id: comment.id, payload: { taskId: task.id } },
    ]);
    expect(await list(task.path)).toEqual({
      schemaVersion: 1,
      comments: [comment],
      nextBefore: null,
    });
    // The task itself has not changed.
    const { body } = await team.viewer.get<{ task: { version: number } }>(
      `${team.base}/tasks/${task.id}`,
    );
    expect(body.task.version).toBe(1);
  });

  it('goes from the newest to the oldest, without skipping those of the same instant', async () => {
    const task = await newTask();
    await seed(task.id, 25, 4);
    const all = Array.from({ length: 25 }, (_, i) => String(25 - i));
    const read: string[] = [];
    let query = '?limit=10';
    const sizes = [];
    for (;;) {
      const { comments, nextBefore } = await list(task.path, query);
      sizes.push(comments.length);
      read.push(...comments.map(({ body }) => body));
      if (nextBefore === null) break;
      expect(nextBefore).toBe(comments.at(-1)?.id);
      query = `?limit=10&before=${nextBefore.toUpperCase()}`;
    }
    expect(sizes).toEqual([10, 10, 5]);
    expect(read).toEqual(all);
  });

  it('has 50 per page by default and does not announce an empty page', async () => {
    const task = await newTask();
    await seed(task.id, 100, 1);
    const first = await list(task.path);
    expect(first.comments).toHaveLength(50);
    const second = await list(task.path, `?before=${first.nextBefore}`);
    expect([second.comments.length, second.nextBefore]).toEqual([50, null]);
    const whole = await list(task.path, `?limit=${LIMITS.commentsPerPage}`);
    expect([whole.comments.length, whole.nextBefore]).toEqual([100, null]);
  });

  it('refuses a page that it does not understand', async () => {
    const task = await newTask();
    for (const query of [
      '?limit=0',
      '?limit=101',
      '?limit=1.5',
      '?limit=x',
      '?limit=1&limit=2',
      '?before=x',
    ]) {
      expect(outcomeOf(await team.viewer.get(`${task.path}${query}`))).toEqual([
        400,
        'validation_failed',
      ]);
    }
  });

  it('does not continue from a comment of another task', async () => {
    const [task, other] = [await newTask(), await newTask()];
    await seed(task.id, 2, 1);
    await seed(other.id, 2, 1);
    const [comment] = (await list(other.path)).comments;
    for (const before of [comment?.id, '01890a5d-ac96-774b-bcce-b302099a8057']) {
      expect(outcomeOf(await team.viewer.get(`${task.path}?before=${before}`))).toEqual([
        404,
        'not_found',
      ]);
    }
  });

  it('keeps the name of an author who has left', async () => {
    const task = await newTask();
    const leaver = await h.register('Lucía');
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'member')`,
      [team.orgId, leaver.userId],
    );
    expect((await leaver.post(task.path, { body: 'Bye' })).status).toBe(201);
    const removed = await team.admin.post(`${team.base}/members/${leaver.userId}/remove`, {
      reassignTasksTo: null,
    });
    expect(removed.status).toBe(204);
    expect((await list(task.path)).comments).toMatchObject([
      { author: { userId: leaver.userId, displayName: 'Lucía' }, body: 'Bye' },
    ]);
  });
});
