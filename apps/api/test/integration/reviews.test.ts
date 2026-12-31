import {
  LIMITS,
  type RepositoryListResponse,
  type RepositoryResponse,
  type TaskReviewResponse,
  type TaskState,
} from '@crewboard/protocol';
import { randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  type Board,
  contentsOf,
  createBoard,
  createTask,
  createTeam,
  expectOk,
  outcomeOf,
  readTask,
  type Team,
} from './board.js';
import {
  type Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
} from './harness.js';

const NOT_FOUND = [404, 'not_found'];
const FORBIDDEN = [403, 'forbidden'];
const INVALID = [400, 'validation_failed'];
const ARCHIVED = [409, 'resource_archived'];
const REMOTE = 'github.com/example/demo';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const PULL = { kind: 'pull_request', url: `https://${REMOTE}/pull/7` };

describeWithDatabase('repositories, references and human review', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const register = async (team: Team, board: Board, canonicalRemote = REMOTE) =>
    expectOk(
      await team.admin.post<RepositoryResponse>(`${board.path}/repositories`, { canonicalRemote }),
    ).repository;

  const scene = async () => {
    const team = await createTeam(h);
    const board = await createBoard(team);
    const task = await createTask(team, board);
    const repository = await register(team, board);
    const path = `${team.base}/tasks/${task.id}`;
    return {
      team,
      board,
      task,
      repository,
      path,
      add: (body: object, actor: Browser = team.member) =>
        actor.post<TaskReviewResponse>(`${path}/references`, body),
      review: async () => expectOk(await team.viewer.get<TaskReviewResponse>(`${path}/review`)),
      archiveTask: async (archived = true) => {
        const { version: expectedVersion } = await readTask(team, task.id);
        expectOk(await team.member.patch(path, { expectedVersion, archived }));
      },
      /** `review.updated` events so far. */
      announced: async () =>
        (await eventsOf(h.pool, team.orgId)).filter(({ type }) => type === 'review.updated'),
    };
  };
  type Scene = Awaited<ReturnType<typeof scene>>;

  const routesOf = (s: Scene, referenceId: string) => {
    const repositories = `${s.board.path}/repositories`;
    return [
      { minimum: 'viewer', method: 'GET', path: repositories },
      { minimum: 'viewer', method: 'GET', path: `${s.path}/review` },
      { minimum: 'member', method: 'POST', path: `${s.path}/references`, body: PULL },
      { minimum: 'member', method: 'DELETE', path: `${s.path}/references/${referenceId}` },
      {
        minimum: 'admin',
        method: 'POST',
        path: repositories,
        body: { canonicalRemote: 'github.com/example/other' },
      },
      { minimum: 'admin', method: 'DELETE', path: `${repositories}/${s.repository.id}` },
    ] as const;
  };

  it('gives 403 without the role and 404 without the membership, in every route', async () => {
    const s = await scene();
    const other = await createTeam(h);
    const reference = expectOk(await s.add(PULL)).references[0];
    const before = await contentsOf(h, s.team.orgId);
    for (const { minimum, method, path, ...rest } of routesOf(s, reference?.id ?? '')) {
      const send = (actor: Browser) => actor.send(method, path, 'body' in rest ? rest.body : {});
      const name = `${method} ${path}`;
      expect([name, ...outcomeOf(await send(other.owner))]).toEqual([name, ...NOT_FOUND]);
      const refused = {
        viewer: [],
        member: [s.team.viewer],
        admin: [s.team.viewer, s.team.member],
      };
      for (const actor of refused[minimum]) {
        expect([name, ...outcomeOf(await send(actor))]).toEqual([name, ...FORBIDDEN]);
      }
    }
    expect(await contentsOf(h, s.team.orgId)).toEqual(before);
  });

  it('does not mix the identifiers of two organizations, projects or tasks', async () => {
    const [a, b] = [await scene(), await scene()];
    const actor = a.team.owner;
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'owner')`,
      [b.team.orgId, actor.userId],
    );
    const ofB = expectOk(await b.add(PULL)).references[0]?.id ?? '';
    const ofA = expectOk(await a.add(PULL)).references[0]?.id ?? '';
    // Another project and another task of A.
    const board = await createBoard(a.team, 'Other');
    const foreign = await register(a.team, board, 'github.com/example/foreign');
    const task = await createTask(a.team, a.board);
    const before = [await contentsOf(h, a.team.orgId), await contentsOf(h, b.team.orgId)];

    const mixed = routesOf(a, ofA).flatMap((route) =>
      (
        [
          [a.board.project.id, b.board.project.id],
          [a.task.id, b.task.id],
          [a.repository.id, b.repository.id],
          [a.repository.id, foreign.id],
          [`tasks/${a.task.id}/references/${ofA}`, `tasks/${a.task.id}/references/${ofB}`],
          [`tasks/${a.task.id}/references/${ofA}`, `tasks/${task.id}/references/${ofA}`],
          [a.repository.id, randomUUID()],
        ] as const
      )
        .filter(([own]) => route.path.includes(own))
        .map(([own, other]) => ({ ...route, path: route.path.replace(own, other) })),
    );
    expect(mixed).toHaveLength(11);
    for (const { method, path, ...rest } of mixed) {
      const reply = await actor.send(method, path, 'body' in rest ? rest.body : undefined);
      expect([method, path, ...outcomeOf(reply)]).toEqual([method, path, ...NOT_FOUND]);
    }
    for (const repositoryId of [b.repository.id, foreign.id, randomUUID()]) {
      for (const target of [
        { kind: 'branch', branch: 'main' },
        { kind: 'commit', commitSha: SHA },
      ]) {
        expect(outcomeOf(await a.add({ ...target, repositoryId }, actor))).toEqual(NOT_FOUND);
      }
    }
    const url = `https://${foreign.canonicalRemote}/pull/1`;
    expect(outcomeOf(await a.add({ kind: 'pull_request', url }, actor))).toEqual([
      422,
      'repository_not_in_project',
    ]);
    expect([await contentsOf(h, a.team.orgId), await contentsOf(h, b.team.orgId)]).toEqual(before);
  });

  it('registers each repository once, only of the configured host, up to the limit', async () => {
    const { team, board, repository } = await scene();
    const path = `${board.path}/repositories`;
    const post = (canonicalRemote: string) =>
      team.admin.post<RepositoryResponse>(path, { canonicalRemote });
    expect(expectOk(await post('GitHub.com/Example/Demo')).repository).toEqual(repository);
    for (const remote of ['gitlab.com/a/b', 'github.com.evil.test/a/b', 'github.com/a', '/a/b']) {
      expect(outcomeOf(await post(remote))).toEqual(INVALID);
    }
    for (let i = LIMITS.repositoriesPerProject - 1; i > 0; i -= 1) {
      await register(team, board, `github.com/example/a${i}`);
    }
    expect(outcomeOf(await post('github.com/example/more'))).toEqual([409, 'limit_reached']);
    expect((await post(REMOTE)).status).toBe(200);
    const list = expectOk(await team.viewer.get<RepositoryListResponse>(path)).repositories;
    const remotes = list.map(({ canonicalRemote }) => canonicalRemote);
    expect(remotes).toHaveLength(LIMITS.repositoriesPerProject);
    expect(remotes).toEqual([...remotes].sort());
  });

  it('keeps branches, commits and pull requests with a link of its own', async () => {
    const s = await scene();
    const repositoryId = s.repository.id;
    const before = await readTask(s.team, s.task.id);
    const upper = repositoryId.toUpperCase();
    await s.add({ kind: 'branch', repositoryId: upper, branch: 'feat/ñ#1' });
    await s.add({ kind: 'commit', repositoryId, commitSha: SHA.toUpperCase() });
    const { references, lastDecision } = expectOk(await s.add(PULL));
    expect(references).toMatchObject([
      { kind: 'branch', branch: 'feat/ñ#1', url: `https://${REMOTE}/tree/feat/%C3%B1%231` },
      { kind: 'commit', commitSha: SHA, url: `https://${REMOTE}/commit/${SHA}` },
      { kind: 'pull_request', number: 7, url: `https://${REMOTE}/pull/7`, reported: null },
    ]);
    expect(lastDecision).toBeNull();
    expect((await s.review()).references).toEqual(references);
    expect(await readTask(s.team, s.task.id)).toEqual(before);

    for (const reference of references) {
      const reply = await s.team.member.send('DELETE', `${s.path}/references/${reference.id}`);
      expect(reply.status).toBe(204);
    }
    expect((await s.review()).references).toEqual([]);
    const ids = references.map(({ id }) => id);
    expect((await s.announced()).map((e) => [e.resource_id, e.payload])).toEqual(
      [...ids, ...ids].map((id) => [id, { taskId: s.task.id }]),
    );
  });

  it('refuses other formats and more references than the limit', async () => {
    const s = await scene();
    const repositoryId = s.repository.id;
    for (const body of [
      { kind: 'branch', repositoryId, branch: '../x' },
      { kind: 'commit', repositoryId, commitSha: SHA.slice(1) },
      { kind: 'pull_request', url: 'javascript:alert(1)' },
      { kind: 'pull_request', url: `https://user:token@${REMOTE}/pull/7` },
      { kind: 'tag', repositoryId, tag: 'v1' },
    ]) {
      expect(outcomeOf(await s.add(body))).toEqual(INVALID);
    }
    for (let i = 0; i < LIMITS.referencesPerTask; i += 1) {
      expectOk(await s.add({ kind: 'branch', repositoryId, branch: `b${i}` }));
    }
    expect(outcomeOf(await s.add(PULL))).toEqual([409, 'limit_reached']);
    expect((await s.add({ kind: 'branch', repositoryId, branch: 'b0' })).status).toBe(200);
    expect(await s.announced()).toHaveLength(LIMITS.referencesPerTask);
  });

  it('changes nothing in an archived task or project, and keeps a repository in use', async () => {
    const s = await scene();
    const { team, board } = s;
    const repository = `${board.path}/repositories/${s.repository.id}`;
    const reference = expectOk(await s.add(PULL)).references[0]?.id ?? '';
    const inUse = [409, 'repository_in_use'];
    expect(outcomeOf(await team.admin.send('DELETE', repository))).toEqual(inUse);

    const removeReference = () => team.member.send('DELETE', `${s.path}/references/${reference}`);
    await s.archiveTask();
    expect(outcomeOf(await s.add(PULL))).toEqual(ARCHIVED);
    expect(outcomeOf(await removeReference())).toEqual(ARCHIVED);
    expect((await s.review()).references).toHaveLength(1);
    expect(outcomeOf(await team.admin.send('DELETE', repository))).toEqual(inUse);
    await s.archiveTask(false);

    expectOk(await team.admin.patch(board.path, { expectedVersion: 1, archived: true }));
    expect(outcomeOf(await s.add(PULL))).toEqual(ARCHIVED);
    expect(outcomeOf(await removeReference())).toEqual(ARCHIVED);
    expect(outcomeOf(await team.admin.send('DELETE', repository))).toEqual(ARCHIVED);
    const other = { canonicalRemote: 'github.com/example/other' };
    expect(outcomeOf(await team.admin.post(`${board.path}/repositories`, other))).toEqual(ARCHIVED);
    expectOk(await team.admin.patch(board.path, { expectedVersion: 2, archived: false }));

    expect((await removeReference()).status).toBe(204);
    expect((await team.admin.send('DELETE', repository)).status).toBe(204);
    expect(outcomeOf(await team.admin.send('DELETE', repository))).toEqual(NOT_FOUND);
  });

  it('drops whatever else a link carries, and does not open it', async () => {
    const s = await scene();
    const token = `ghp_${randomUUID().replaceAll('-', '')}`;
    const connections = vi.spyOn(Socket.prototype, 'connect');
    const fetched = vi.spyOn(globalThis, 'fetch');
    try {
      const url = `https://GitHub.com/Example/Demo/pull/7/files?token=${token}#${token}`;
      const reply = await s.add({ kind: 'pull_request', url });
      expect(expectOk(reply).references).toMatchObject([{ url: `https://${REMOTE}/pull/7` }]);
      expect(JSON.stringify(reply)).not.toContain(token);
      expect(fetched).not.toHaveBeenCalled();
      expect(JSON.stringify(connections.mock.calls.map(([to]) => to))).not.toMatch(/github/i);
    } finally {
      connections.mockRestore();
      fetched.mockRestore();
    }
    expect(JSON.stringify(await contentsOf(h, s.team.orgId))).not.toContain(token);
    expect(h.log()).not.toContain(token);
  });

  it('adds the same reference once when two people send it at the same time', async () => {
    const s = await scene();
    const replies = await Promise.all([s.add(PULL), s.add(PULL, s.team.admin)]);
    expect(replies.map(({ status }) => status)).toEqual([200, 200]);
    expect((await s.review()).references).toHaveLength(1);
    expect(await s.announced()).toHaveLength(1);
  });

  it('remembers who accepted or asked for changes, and when', async () => {
    const s = await scene();
    const move = async (kind: TaskState, actor: Browser = s.team.member) => {
      const { version: expectedVersion } = await readTask(s.team, s.task.id);
      const body = { columnId: s.board.column(kind), previousTaskId: null, nextTaskId: null };
      return actor.post(`${s.path}/move`, { expectedVersion, ...body });
    };
    for (const kind of ['Ready', 'InProgress', 'InReview'] as const) expectOk(await move(kind));
    expect((await s.review()).lastDecision).toBeNull();

    expectOk(await move('InProgress', s.team.admin));
    const asked = (await s.review()).lastDecision;
    expect(asked).toMatchObject({
      decision: 'changes_requested',
      reviewer: { userId: s.team.admin.userId, displayName: 'Adela' },
    });
    expect(Math.abs(Date.now() - Date.parse(asked?.decidedAt ?? ''))).toBeLessThan(60_000);
    expectOk(await move('InReview'));
    expect((await s.review()).lastDecision).toEqual(asked);

    // The event is the last step of the move.
    const repair = await failOn(h.pool, 'events', 'insert');
    try {
      expect((await move('Done')).status).toBe(500);
    } finally {
      await repair();
    }
    expect((await s.review()).lastDecision).toEqual(asked);

    expectOk(await move('Done'));
    const accepted = (await s.review()).lastDecision;
    expect(accepted).toMatchObject({
      decision: 'accepted',
      reviewer: { userId: s.team.member.userId },
    });
    expectOk(await move('Todo'));
    expect((await s.review()).lastDecision).toEqual(accepted);
  });
});
