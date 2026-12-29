import type { CommentResponse } from '@crewboard/protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type Board,
  contentsOf,
  createBoard,
  createTask,
  createTeam,
  expectOk,
  outcomeOf,
  type Team,
} from './board.js';
import { type Browser, createHarness, describeWithDatabase, type Harness } from './harness.js';

type Method = 'GET' | 'POST' | 'PATCH';
interface Route {
  minimum: 'viewer' | 'member' | 'admin';
  method: Method;
  path: string;
  body?: object;
}

describeWithDatabase('who can use projects and tasks', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  /** A board with a task, another one next to it and a comment. */
  const scene = async () => {
    const team = await createTeam(h);
    const board = await createBoard(team);
    const task = await createTask(team, board);
    const neighbor = await createTask(team, board);
    const commented = await team.member.post<CommentResponse>(
      `${team.base}/tasks/${task.id}/comments`,
      { body: 'Hello' },
    );
    return { team, board, task, neighbor, comment: expectOk(commented).comment };
  };

  /** Every route of docs/protocol/rest.md, with a request that would work for whoever is allowed. */
  const routesOf = (team: Team, board: Board, taskId: string, neighborId: string): Route[] => {
    const columnId = board.column('Todo');
    const expectedVersion = 1;
    const task = `${team.base}/tasks/${taskId}`;
    return [
      { minimum: 'viewer', method: 'GET', path: `${team.base}/projects` },
      { minimum: 'viewer', method: 'GET', path: `${board.path}/board` },
      { minimum: 'viewer', method: 'GET', path: task },
      { minimum: 'viewer', method: 'GET', path: `${task}/comments` },
      { minimum: 'admin', method: 'POST', path: `${team.base}/projects`, body: { name: 'x' } },
      {
        minimum: 'admin',
        method: 'PATCH',
        path: board.path,
        body: { expectedVersion, name: 'x' },
      },
      {
        minimum: 'admin',
        method: 'POST',
        path: `${board.path}/columns`,
        body: { expectedVersion, name: 'x', kind: 'Todo' },
      },
      {
        minimum: 'admin',
        method: 'PATCH',
        path: `${board.path}/columns/${columnId}`,
        body: { expectedVersion, name: 'x' },
      },
      {
        minimum: 'admin',
        method: 'POST',
        path: `${board.path}/columns/reorder`,
        body: { expectedVersion, columnIds: board.columns.map(({ id }) => id).reverse() },
      },
      {
        minimum: 'admin',
        method: 'POST',
        path: `${board.path}/columns/${columnId}/delete`,
        body: { expectedVersion },
      },
      { minimum: 'member', method: 'POST', path: `${board.path}/tasks`, body: { title: 'x' } },
      {
        minimum: 'member',
        method: 'PATCH',
        path: task,
        body: { expectedVersion, title: 'x' },
      },
      {
        minimum: 'member',
        method: 'POST',
        path: `${task}/move`,
        body: { expectedVersion, columnId, previousTaskId: neighborId, nextTaskId: null },
      },
      { minimum: 'member', method: 'POST', path: `${task}/comments`, body: { body: 'x' } },
    ];
  };

  it('gives 403 without the role and 404 without the membership, in every route', async () => {
    const { team, board, task, neighbor } = await scene();
    const other = await createTeam(h);
    const routes = routesOf(team, board, task.id, neighbor.id);
    expect(routes).toHaveLength(14);
    const before = await contentsOf(h, team.orgId);
    for (const { minimum, method, path, body } of routes) {
      const send = (actor: Browser) => actor.send(method, path, body);
      const name = `${method} ${path}`;
      expect([name, ...outcomeOf(await send(other.owner))]).toEqual([name, 404, 'not_found']);
      const refused = { viewer: [], member: [team.viewer], admin: [team.viewer, team.member] };
      for (const actor of refused[minimum]) {
        expect([name, ...outcomeOf(await send(actor))]).toEqual([name, 403, 'forbidden']);
      }
      if (minimum === 'viewer')
        expect([name, (await send(team.viewer)).status]).toEqual([name, 200]);
    }
    expect(await contentsOf(h, team.orgId)).toEqual(before);
  });

  it('works for the lowest role allowed', async () => {
    // Each one from the beginning: the first change would leave the others with an old version.
    for (let i = 4; i < 14; i += 1) {
      const { team, board, task, neighbor } = await scene();
      const route = routesOf(team, board, task.id, neighbor.id)[i];
      if (!route) throw new Error('No such route');
      const actor = route.minimum === 'admin' ? team.admin : team.member;
      const reply = await actor.send(route.method, route.path, route.body);
      const isDeletion = route.path.endsWith('/delete');
      expect([route.path, ...outcomeOf(reply)]).toEqual(
        isDeletion
          ? [route.path, 409, 'column_not_empty']
          : [route.path, reply.status === 201 ? 201 : 200, undefined],
      );
    }
  });

  // ADR-002, test 12, with the identifiers of DEV-006.
  it('does not mix the identifiers of two organizations of the same person', async () => {
    const [a, b] = [await scene(), await scene()];
    const actor = a.team.owner;
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'owner')`,
      [b.team.orgId, actor.userId],
    );
    const before = [await contentsOf(h, a.team.orgId), await contentsOf(h, b.team.orgId)];
    const inA = a.team.base;
    const expectedVersion = 1;

    // projectId, columnId and taskId of B, in the path.
    const mixed = routesOf(a.team, a.board, a.task.id, a.neighbor.id).flatMap((route) => {
      const swaps = [
        [a.board.project.id, b.board.project.id],
        [`columns/${a.board.column('Todo')}`, `columns/${b.board.column('Todo')}`],
        [a.task.id, b.task.id],
      ] as const;
      return swaps
        .filter(([own]) => route.path.includes(own))
        .map(([own, foreign]) => ({ ...route, path: route.path.replace(own, foreign) }));
    });
    // 7 with projectId, 2 with columnId and 5 with taskId.
    expect(mixed).toHaveLength(14);
    for (const { method, path, body } of mixed) {
      const reply = await actor.send(method, path, body);
      expect([method, path, ...outcomeOf(reply)]).toEqual([method, path, 404, 'not_found']);
    }

    const taskPath = `${inA}/tasks/${a.task.id}`;
    const move = (body: object) =>
      actor.post(`${taskPath}/move`, {
        expectedVersion,
        columnId: a.board.column('Todo'),
        previousTaskId: a.neighbor.id,
        nextTaskId: null,
        ...body,
      });
    const outsider = b.team.member.userId;
    const replies = {
      columnToCreate: await actor.post(`${a.board.path}/tasks`, {
        title: 'x',
        columnId: b.board.column('Todo'),
      }),
      columnToMove: await move({ columnId: b.board.column('Todo') }),
      columnToReorder: await actor.post(`${a.board.path}/columns/reorder`, {
        expectedVersion,
        columnIds: [b.board.column('Todo'), ...a.board.columns.slice(1).map(({ id }) => id)],
      }),
      previousTaskId: await move({ previousTaskId: b.neighbor.id }),
      nextTaskId: await move({ previousTaskId: null, nextTaskId: b.neighbor.id }),
      before: await actor.get(`${taskPath}/comments?before=${b.comment.id}`),
      assigneeToCreate: await actor.post(`${a.board.path}/tasks`, {
        title: 'x',
        assigneeUserId: outsider,
      }),
      assigneeToEdit: await actor.patch(taskPath, { expectedVersion, assigneeUserId: outsider }),
    };
    expect(
      Object.fromEntries(Object.entries(replies).map(([name, r]) => [name, outcomeOf(r)])),
    ).toEqual({
      columnToCreate: [404, 'not_found'],
      columnToMove: [404, 'not_found'],
      columnToReorder: [409, 'version_conflict'],
      previousTaskId: [409, 'stale_neighbors'],
      nextTaskId: [409, 'stale_neighbors'],
      before: [404, 'not_found'],
      assigneeToCreate: [422, 'assignee_not_member'],
      assigneeToEdit: [422, 'assignee_not_member'],
    });
    expect([await contentsOf(h, a.team.orgId), await contentsOf(h, b.team.orgId)]).toEqual(before);
  });
});
