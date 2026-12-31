import {
  LIMITS,
  type RepositoryResponse,
  type RepositoryWebhookResponse,
  type TaskReviewResponse,
} from '@crewboard/protocol';
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type Board,
  contentsOf,
  createBoard,
  createTask,
  createTeam,
  expectOk,
  readTask,
  type Team,
  waitForLocks,
  whileHolding,
} from './board.js';
import {
  type App,
  auditOf,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  ORIGIN,
  rowsOf,
} from './harness.js';

const KEY = 'k'.repeat(40);
const REMOTE = 'github.com/example/demo';
const UNAUTHENTICATED = [401, 'unauthenticated'];
const INVALID = [400, 'validation_failed'];
const NOT_FOUND = [404, 'not_found'];
const DONE = [204, undefined];

/** Only the fields that matter, among others that GitHub also sends. */
const delivery = (overrides: object = {}, fullName = 'Example/Demo') =>
  JSON.stringify({
    action: 'synchronize',
    repository: { id: 1, full_name: fullName, private: true },
    pull_request: {
      number: 7,
      state: 'open',
      merged: false,
      updated_at: '2026-12-31T10:00:00Z',
      title: 'private title',
      ...overrides,
    },
  });
const MERGED = { state: 'closed', merged: true };

describeWithDatabase('the GitHub webhook', () => {
  let h: Harness;
  let app: App;
  beforeAll(async () => {
    h = await createHarness();
    app = await h.start({ githubWebhookKey: KEY });
  });
  afterAll(() => h?.close());

  const scene = async () => {
    const team = await createTeam(h);
    const board = await createBoard(team);
    const { repository } = expectOk(
      await team.admin.post<RepositoryResponse>(`${board.path}/repositories`, {
        canonicalRemote: REMOTE,
      }),
    );
    const task = await createTask(team, board);
    const path = `${team.base}/tasks/${task.id}`;
    const url = `https://${REMOTE}/pull/7`;
    expectOk(await team.member.post(`${path}/references`, { kind: 'pull_request', url }));
    return {
      team,
      board,
      task,
      repositoryId: repository.id,
      secret: secretOf(repository.id),
      reported: async () => {
        const review = expectOk(await team.viewer.get<TaskReviewResponse>(`${path}/review`));
        const [reference] = review.references;
        return reference?.kind === 'pull_request' ? reference.reported : undefined;
      },
      /** `review.updated` events after the one of adding the reference. */
      announced: async () =>
        (await eventsOf(h.pool, team.orgId)).filter((e) => e.type === 'review.updated').slice(1),
    };
  };

  // As documented, and not with the code of the API.
  const secretOf = (repositoryId: string) =>
    createHmac('sha256', KEY).update(`crewboard:github-webhook:v1:${repositoryId}`).digest('hex');
  const sign = (secret: string, body: string) =>
    `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  const send = async (
    { repositoryId, secret }: { repositoryId: string; secret: string },
    body: string,
    headers: Record<string, string | undefined> = {},
    { to = app, remoteAddress = '192.0.2.1' } = {},
  ) => {
    const all = {
      'content-type': 'application/json',
      'x-github-event': 'pull_request',
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': sign(secret, body),
      ...headers,
    };
    const response = await to.inject({
      method: 'POST',
      url: `/api/v1/webhooks/github/${repositoryId}`,
      remoteAddress,
      headers: Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)),
      payload: body,
    });
    const { error } = (response.body === '' ? {} : response.json()) as { error?: { code: string } };
    return [response.statusCode, error?.code];
  };

  const webhookPath = (board: Board, repositoryId: string) =>
    `${board.path}/repositories/${repositoryId}/webhook`;

  it('gives its address and its secret only to an admin', async () => {
    const [s, other] = [await scene(), await scene()];
    const path = webhookPath(s.board, s.repositoryId);
    const get = async (team: Team, role: 'admin' | 'member' | 'viewer', to = path) => {
      const actor = team[role].moved();
      const response = await app.inject({
        url: `/api/v1${to}`,
        headers: { cookie: actor.cookie },
      });
      return { status: response.statusCode, body: response.json() };
    };
    const reply = await get(s.team, 'admin');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      schemaVersion: 1,
      webhook: {
        url: `${ORIGIN}/api/v1/webhooks/github/${s.repositoryId}`,
        secret: s.secret,
      },
    });
    const read = {
      action: 'repository.webhook_secret_read',
      actor_kind: 'user',
      actor_id: s.team.admin.userId,
      subject_id: s.repositoryId,
    };
    const reads = async () =>
      (await auditOf(h.pool, s.team.orgId)).filter(({ action }) => action === read.action);
    expect(await reads()).toEqual([read]);
    expect((await get(s.team, 'member')).status).toBe(403);
    expect((await get(s.team, 'viewer')).status).toBe(403);
    expect((await get(other.team, 'admin')).status).toBe(404);
    const foreign = webhookPath(s.board, other.repositoryId);
    expect((await get(s.team, 'admin', foreign)).status).toBe(404);
    expect(await reads()).toHaveLength(1);
    expect(h.log()).not.toContain(s.secret);
  });

  it('does not exist without a key', async () => {
    const s = await scene();
    const reply = await s.team.admin.get<RepositoryWebhookResponse>(
      webhookPath(s.board, s.repositoryId),
    );
    expect(expectOk(reply).webhook).toBeNull();
    expect(await send(s, delivery(), {}, { to: h.app })).toEqual(NOT_FOUND);
    expect(await s.reported()).toBeNull();
  });

  it('believes only what is signed with the secret of that repository', async () => {
    const [s, other] = [await scene(), await scene()];
    const body = delivery();
    const signature = sign(s.secret, body);
    for (const wrong of [
      undefined,
      '',
      'sha256=',
      signature.slice(0, -1),
      signature.toUpperCase(),
      signature.replace('sha256', 'sha1'),
      `${signature}, ${signature}`,
      sign(KEY, body),
      sign(other.secret, body),
    ]) {
      expect(await send(s, body, { 'x-hub-signature-256': wrong })).toEqual(UNAUTHENTICATED);
    }
    // The same JSON with one more byte.
    expect(await send(s, `${body} `, { 'x-hub-signature-256': signature })).toEqual(
      UNAUTHENTICATED,
    );
    // Before looking at the event or the content.
    expect(await send(other, '{', { 'x-hub-signature-256': signature })).toEqual(UNAUTHENTICATED);
    expect(await s.reported()).toBeNull();
    expect(await send({ ...s, repositoryId: s.repositoryId.toUpperCase() }, body)).toEqual(DONE);
    expect(await s.reported()).toEqual({ state: 'open', updatedAt: '2026-12-31T10:00:00.000Z' });
  });

  it('answers each kind of delivery as documented', async () => {
    const s = await scene();
    const before = await contentsOf(h, s.team.orgId);
    expect(await send({ ...s, repositoryId: 'x' }, delivery())).toEqual(NOT_FOUND);
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined]) {
      expect(await send(s, delivery(), { 'content-type': type })).toEqual(INVALID);
    }
    const big = (bytes: number) => delivery({ title: 'x'.repeat(bytes) });
    expect(await send(s, big(LIMITS.webhookBodyBytes))).toEqual(INVALID);
    for (const event of ['ping', 'push', undefined]) {
      expect(await send(s, 'not json', { 'x-github-event': event })).toEqual(DONE);
    }
    for (const body of ['{', '', 'null', '{}', delivery({ merged: 'yes' })]) {
      expect(await send(s, body)).toEqual(INVALID);
    }
    // Another repository, another pull request, and a repository that is not here.
    expect(await send(s, delivery({}, 'example/renamed'))).toEqual(DONE);
    expect(await send(s, delivery({ number: 8 }))).toEqual(DONE);
    const gone = randomUUID();
    expect(await send({ repositoryId: gone, secret: secretOf(gone) }, delivery())).toEqual(DONE);
    expect(await contentsOf(h, s.team.orgId)).toEqual(before);

    // More than any other route admits.
    expect(await send(s, big(LIMITS.webBodyBytes * 2))).toEqual(DONE);
    expect((await s.reported())?.state).toBe('open');
  });

  it('only goes forward, with one event for each real change', async () => {
    const s = await scene();
    const at = (time: string) => ({ updated_at: `2026-12-31T${time}Z` });
    const steps = [
      // [delivery, state, time, events so far]
      [at('10:00:00'), 'open', '10:00:00', 1],
      [at('10:00:00'), 'open', '10:00:00', 1],
      [at('10:05:00'), 'open', '10:05:00', 1],
      [{ ...at('10:05:00'), state: 'closed' }, 'closed', '10:05:00', 2],
      [at('10:05:00'), 'closed', '10:05:00', 2],
      [at('10:06:00'), 'open', '10:06:00', 3],
      [{ ...at('10:10:00'), ...MERGED }, 'merged', '10:10:00', 4],
      [at('10:09:00'), 'merged', '10:10:00', 4],
      [{ ...at('10:10:00'), state: 'closed' }, 'merged', '10:10:00', 4],
    ] as const;
    for (const [change, state, time, events] of steps) {
      expect(await send(s, delivery(change))).toEqual(DONE);
      expect(await s.reported()).toEqual({ state, updatedAt: `2026-12-31T${time}.000Z` });
      expect(await s.announced()).toHaveLength(events);
    }
    const actors = await rowsOf(
      h.pool,
      `select distinct actor_id from events where org_id = $1 and actor_kind = 'system'`,
      [s.team.orgId],
    );
    expect(actors).toEqual([{ actor_id: null }]);
  });

  it('refuses a date from the future, which would stop those that come later', async () => {
    const s = await scene();
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const dated = (updated_at: string) =>
      JSON.stringify({
        repository: { full_name: REMOTE.slice(REMOTE.indexOf('/') + 1) },
        pull_request: { number: 7, state: 'closed', merged: false, updated_at },
      });
    for (const date of ['9999-12-31T23:59:59Z', at(10 * 60_000)]) {
      expect(await send(s, dated(date))).toEqual([400, 'validation_failed']);
    }
    expect(await s.reported()).toBeNull();
    expect(await send(s, dated(at(60_000)))).toEqual([204, undefined]);
    expect(await s.reported()).toMatchObject({ state: 'closed' });
  });

  it('gives another secret to a repository that is registered again', async () => {
    const s = await scene();
    const { admin, member } = s.team;
    const { references } = expectOk(
      await member.get<TaskReviewResponse>(`${s.team.base}/tasks/${s.task.id}/review`),
    );
    const repository = `${s.board.path}/repositories/${s.repositoryId}`;
    expect((await admin.send('DELETE', repository)).body.error?.code).toBe('repository_in_use');
    for (const { id } of references) {
      const path = `${s.team.base}/tasks/${s.task.id}/references/${id}`;
      expect((await member.send('DELETE', path)).status).toBe(204);
    }
    expect((await admin.send('DELETE', repository)).status).toBe(204);
    const again = expectOk(
      await admin.post<RepositoryResponse>(`${s.board.path}/repositories`, {
        canonicalRemote: REMOTE,
      }),
    );
    const { id } = again.repository;
    expect(await send({ repositoryId: id, secret: s.secret }, delivery())).toEqual([
      401,
      'unauthenticated',
    ]);
  });

  it('applies once the same delivery received twice at the same time', async () => {
    const s = await scene();
    const [replies] = await Promise.all(
      await whileHolding(
        h,
        'select 1 from review_refs where org_id = $1 for update',
        [s.team.orgId],
        async () => {
          const both = Promise.all([send(s, delivery(MERGED)), send(s, delivery(MERGED))]);
          await waitForLocks(h, 2);
          return [both];
        },
      ),
    );
    expect(replies).toEqual([DONE, DONE]);
    expect((await s.reported())?.state).toBe('merged');
    expect(await s.announced()).toHaveLength(1);
  });

  it('reaches every task with that pull request, and only in its organization', async () => {
    const [s, other] = [await scene(), await scene()];
    const second = await createTask(s.team, s.board);
    const url = `https://${REMOTE}/pull/7`;
    const path = `${s.team.base}/tasks/${second.id}/references`;
    expectOk(await s.team.member.post(path, { kind: 'pull_request', url }));
    const before = await contentsOf(h, other.team.orgId);
    expect(await send(s, delivery(MERGED))).toEqual(DONE);
    const states = await rowsOf(h.pool, 'select pr_state from review_refs where org_id = $1', [
      s.team.orgId,
    ]);
    expect(states).toEqual([{ pr_state: 'merged' }, { pr_state: 'merged' }]);
    expect(await contentsOf(h, other.team.orgId)).toEqual(before);
  });

  it('does not move the task or decide for a person', async () => {
    const s = await scene();
    const before = await readTask(s.team, s.task.id);
    expect(await send(s, delivery(MERGED))).toEqual(DONE);
    expect(await readTask(s.team, s.task.id)).toEqual(before);
    const review = await s.team.viewer.get<TaskReviewResponse>(
      `${s.team.base}/tasks/${s.task.id}/review`,
    );
    expect(expectOk(review).lastDecision).toBeNull();
  });

  it('can be sent again after a failure, and leaves only its id in the log', async () => {
    const s = await scene();
    const id = `delivery-${randomUUID()}`;
    const headers = { 'x-github-delivery': id.padEnd(100, 'x') };
    const repair = await failOn(h.pool, 'events', 'insert');
    try {
      expect(await send(s, delivery(), headers)).toEqual([500, 'internal_error']);
    } finally {
      await repair();
    }
    expect(await s.reported()).toBeNull();
    expect(await send(s, delivery(), headers)).toEqual(DONE);
    expect((await s.reported())?.state).toBe('open');
    expect(h.log()).toContain(`"delivery":"${headers['x-github-delivery'].slice(0, 64)}"`);
    expect(h.log()).not.toMatch(/private title|sha256=/);
    expect(h.log()).not.toContain(s.secret);
  });

  it('admits 300 deliveries per minute and address, before reading them', async () => {
    const nobody = { repositoryId: randomUUID(), secret: 'x' };
    const from = { remoteAddress: '192.0.2.200' };
    for (let i = 0; i < 300; i += 1) {
      expect(await send(nobody, '{}', {}, from)).toEqual(UNAUTHENTICATED);
    }
    expect(await send(nobody, '{}', { 'content-type': 'text/plain' }, from)).toEqual([
      429,
      'rate_limited',
    ]);
    expect(await send(nobody, '{}')).toEqual(UNAUTHENTICATED);
  });
});
