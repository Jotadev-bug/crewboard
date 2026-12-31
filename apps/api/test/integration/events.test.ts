import { DomainEventSchema, type EventEnvelope } from '@crewboard/protocol';
import { type ClientRequest, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { purgeEvents } from '../../src/modules/events/purge.js';
import {
  type Board,
  createBoard,
  createTask,
  createTeam,
  type Team,
  waitForLocks,
  whileHolding,
} from './board.js';
import {
  type App,
  type Browser,
  createHarness,
  describeWithDatabase,
  type Harness,
  PASSWORD,
  rowsOf,
} from './harness.js';

const HEARTBEAT_MS = 700;
/** ADR-002, point 9: what a stream may outlive its permission. */
const CUT_MS = 5_000;

interface Block {
  id?: string;
  event?: string;
  data?: string;
}

/** Like `EventSource`, but without reconnecting on its own. */
class Stream {
  status = 0;
  headers: Record<string, unknown> = {};
  body = '';
  /** `performance.now()` of when the connection ended. */
  closedAt = 0;
  readonly closed: Promise<void>;
  readonly opened: Promise<void>;
  private readonly request: ClientRequest;

  constructor(app: App, browser: Browser, path: string, headers: Record<string, string> = {}) {
    const { port } = app.server.address() as AddressInfo;
    let opened = () => {};
    let closed = () => {};
    this.opened = new Promise((resolve) => (opened = resolve));
    this.closed = new Promise((resolve) => {
      closed = () => {
        this.closedAt ||= performance.now();
        resolve();
        opened();
      };
    });
    this.request = get({
      agent: false,
      port,
      host: '127.0.0.1',
      path: `/api/v1${path}`,
      headers: { cookie: browser.cookie, ...headers },
    });
    this.request.on('error', closed);
    this.request.on('close', closed);
    this.request.on('response', (response) => {
      this.status = response.statusCode ?? 0;
      this.headers = response.headers;
      opened();
      response.setEncoding('utf8').on('data', (text: string) => (this.body += text));
      response.on('error', closed).on('close', closed);
    });
  }

  get blocks(): Block[] {
    const complete = this.body.split('\n\n').slice(0, -1);
    return complete.map((block) =>
      Object.fromEntries(
        block.split('\n').map((line) => {
          const colon = line.indexOf(': ');
          return [line.slice(0, colon), line.slice(colon + 2)];
        }),
      ),
    );
  }

  get events(): EventEnvelope[] {
    return this.blocks.filter((b) => b.data && !b.event).map((b) => JSON.parse(b.data as string));
  }

  get types(): string[] {
    return this.events.map(({ type }) => type);
  }

  /** What a browser would send as `Last-Event-ID`. */
  get lastId(): string {
    return this.blocks.findLast(({ id }) => id !== undefined)?.id ?? '';
  }

  get isResync(): boolean {
    return this.blocks.some(({ event }) => event === 'resync');
  }

  async until(done: (stream: this) => boolean, ms = 5_000): Promise<void> {
    const deadline = performance.now() + ms;
    while (!done(this)) {
      if (performance.now() > deadline) throw new Error(`Not in time. Received: ${this.body}`);
      await sleep(10);
    }
  }

  cut(): void {
    this.request.destroy();
  }
}

describeWithDatabase('the event stream', () => {
  let h: Harness;
  let app: App;
  let team: Team;
  let board: Board;
  const streams: Stream[] = [];

  const startApp = async () => {
    const started = await h.start({}, undefined, { heartbeatMs: HEARTBEAT_MS });
    await started.listen({ host: '127.0.0.1', port: 0 });
    return started;
  };

  beforeAll(async () => {
    h = await createHarness();
    app = await startApp();
    team = await createTeam(h);
    board = await createBoard(team);
  });
  afterEach(() => {
    for (const stream of streams.splice(0)) stream.cut();
  });
  afterAll(() => h?.close());

  const open = async (
    browser: Browser,
    { query = '', headers = {}, on = app, base = team.base } = {},
  ) => {
    const stream = new Stream(on, browser, `${base}/events${query}`, headers);
    streams.push(stream);
    await stream.opened;
    // Its first block, or its end.
    await stream.until((s) => s.closedAt > 0 || s.blocks.length > 0);
    return stream;
  };

  const lastCursor = async (orgId = team.orgId) => {
    const [row] = await rowsOf<{ last_cursor: string }>(
      h.pool,
      'select last_cursor from org_event_cursors where org_id = $1',
      [orgId],
    );
    return row?.last_cursor ?? '';
  };

  /** Without `NOTIFY`, as if the notice had been lost. */
  const addSilently = (total: number, orgId = team.orgId) =>
    h.pool.query(
      `with moved as (
         update org_event_cursors set last_cursor = last_cursor + $2 where org_id = $1
         returning last_cursor - $2 as before)
       insert into events (org_id, cursor, schema_version, type, resource_id, actor_kind, payload)
       select $1, before + i, 1, 'project.updated', gen_random_uuid(), 'system', '{"version": 1}'
         from moved, generate_series(1, $2::int) i`,
      [orgId, total],
    );

  const errorOf = (stream: Stream) => [stream.status, JSON.parse(stream.body).error.code];

  describe('delivery', () => {
    it('shows the change of one session to the others, also through another process', async () => {
      const other = await startApp();
      const mine = await open(team.member);
      const theirs = await open(team.viewer, { on: other });
      expect(mine.headers).toMatchObject({
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
      });

      const start = performance.now();
      const task = await createTask(team, board);
      for (const stream of [mine, theirs]) {
        await stream.until((s) => s.events.length > 0);
        const [event] = stream.events;
        expect(DomainEventSchema.parse(event)).toEqual(event);
        expect(event).toMatchObject({
          type: 'task.created',
          orgId: team.orgId,
          resourceId: task.id,
          payload: { projectId: board.project.id, version: 1 },
        });
        expect(stream.lastId).toBe(await lastCursor());
      }
      // Before the periodic check could have found it.
      expect(performance.now() - start).toBeLessThan(1_000);
    });

    it('replays once what happened while disconnected, even with an old `after`', async () => {
      const after = await lastCursor();
      const first = await open(team.viewer, { query: `?after=${after}` });
      await createTask(team, board);
      await first.until((s) => s.events.length === 1);
      first.cut();
      const ids: string[] = [];
      for (let i = 0; i < 10; i += 1) ids.push((await createTask(team, board)).id);

      const second = await open(team.viewer, {
        query: `?after=${after}`,
        headers: { 'last-event-id': first.lastId },
      });
      await second.until((s) => s.events.length >= 10);
      await createTask(team, board);
      await second.until((s) => s.events.length >= 11);
      expect(second.events.slice(0, 10).map((e) => e.resourceId)).toEqual(ids);
      expect(second.events).toHaveLength(11);
    });

    // The two orders of rest.md: with the cursor of the board, and from the present.
    it('leaves no gap between the board and the stream', async () => {
      const before = await team.viewer.get<{ cursor: string }>(`${board.path}/board`);
      const task = await createTask(team, board);
      const withBoard = await open(team.viewer, { query: `?after=${before.body.cursor}` });
      await withBoard.until((s) => s.events.length === 1);
      expect(withBoard.events[0]?.resourceId).toBe(task.id);

      const present = await open(team.viewer);
      expect(present.blocks[0]).toEqual({ id: await lastCursor() });
      const next = await createTask(team, board);
      await present.until((s) => s.events.length === 1);
      expect(present.events[0]?.resourceId).toBe(next.id);
    });

    it('delivers in order, without repeating, what many write at once', async () => {
      const stream = await open(team.viewer);
      const from = Number(stream.lastId);
      await Promise.all(Array.from({ length: 50 }, () => createTask(team, board)));
      await stream.until((s) => s.events.length >= 50);
      const ids = stream.blocks.filter((b) => b.data).map((b) => Number(b.id));
      expect(ids).toEqual(Array.from({ length: 50 }, (_, i) => from + i + 1));
    });

    it('finds the events whose notice was lost, and replays more than one read', async () => {
      const stream = await open(team.viewer);
      const from = Number(stream.lastId);
      await addSilently(1_201);
      await stream.until((s) => s.events.length >= 1_201);
      const ids = stream.blocks.filter((b) => b.data).map((b) => Number(b.id));
      expect(ids).toEqual(Array.from({ length: 1_201 }, (_, i) => from + i + 1));
    });

    it('sends its cursor from time to time', async () => {
      const stream = await open(team.viewer);
      await stream.until((s) => s.blocks.length >= 3);
      expect(new Set(stream.blocks.map((b) => JSON.stringify(b)))).toEqual(
        new Set([JSON.stringify({ id: await lastCursor() })]),
      );
    });
  });

  describe('opening', () => {
    it('refuses a bad `after`, unless the header decides', async () => {
      for (const query of ['?after=abc', '?after=-1', '?after=1&after=2', '?after=']) {
        expect(errorOf(await open(team.viewer, { query }))).toEqual([400, 'validation_failed']);
      }
      const headers = { 'last-event-id': await lastCursor() };
      const stream = await open(team.viewer, { query: '?after=abc', headers });
      expect([stream.status, stream.isResync]).toEqual([200, false]);
    });

    it('asks for a new snapshot when the cursor is of no use, and ends', async () => {
      const orgId = await h.createOrg({ viewer: team.viewer });
      const base = `/organizations/${orgId}`;
      await addSilently(10, orgId);
      await h.pool.query('delete from events where org_id = $1 and cursor <= 5', [orgId]);
      await h.pool.query('update org_event_cursors set min_cursor = 5 where org_id = $1', [orgId]);

      const useless = [{ query: '?after=4' }, { query: '?after=11' }];
      for (const start of [
        ...useless,
        { headers: { 'last-event-id': 'abc' } },
        { query: '?after=7', headers: { 'last-event-id': '4' } },
      ]) {
        const stream = await open(team.viewer, { base, ...start });
        await stream.closed;
        expect(stream.status).toBe(200);
        expect(stream.blocks).toEqual([{ event: 'resync', data: '{}' }]);
      }
      const oldest = await open(team.viewer, { base, query: '?after=5' });
      await oldest.until((s) => s.events.length === 5);
    });

    it('purges the oldest events of each organization, and only a prefix', async () => {
      const [old, busy] = [await h.createOrg({ viewer: team.viewer }), await h.createOrg()];
      await addSilently(10, old);
      await addSilently(10, busy);
      // The 6th is also old, but the 5th is not: deleting it would leave a gap.
      await h.pool.query(
        `update events set created_at = now() - interval '31 days'
          where org_id = $1 and (cursor <= 4 or cursor = 6)`,
        [old],
      );
      await purgeEvents(app.database.db, app.log, { days: 30, maxEvents: 7 });
      const left = (orgId: string) =>
        rowsOf(
          h.pool,
          `select min_cursor::int as min, last_cursor::int as last,
                  (select array_agg(cursor::int order by cursor) from events e
                    where e.org_id = c.org_id) as cursors
             from org_event_cursors c where org_id = $1`,
          [orgId],
        );
      expect(await left(old)).toEqual([{ min: 4, last: 10, cursors: [5, 6, 7, 8, 9, 10] }]);
      expect(await left(busy)).toEqual([{ min: 3, last: 10, cursors: [4, 5, 6, 7, 8, 9, 10] }]);
      const late = await open(team.viewer, { base: `/organizations/${old}`, query: '?after=3' });
      await late.closed;
      expect(late.blocks).toEqual([{ event: 'resync', data: '{}' }]);
    });

    it('refuses those who have no session or do not belong there', async () => {
      const outsider = await h.register();
      const itsOrg = await h.createOrg({ owner: outsider });
      const nobody = outsider.moved();
      nobody.cookies.clear();
      expect(errorOf(await open(nobody))).toEqual([401, 'unauthenticated']);
      expect(errorOf(await open(outsider))).toEqual([404, 'not_found']);

      // Its own stream says nothing about the other organization.
      const own = await open(outsider, { base: `/organizations/${itsOrg}` });
      const theirs = await open(team.viewer);
      await createTask(team, board);
      await theirs.until((s) => s.events.length === 1);
      await addSilently(1, itsOrg);
      await own.until((s) => s.events.length > 0);
      expect(own.events.map((e) => e.orgId)).toEqual([itsOrg]);
    });

    it('does not open one for HEAD', async () => {
      const reply = await team.viewer.send('HEAD', `${team.base}/events`);
      expect(reply.status).toBe(404);
    });

    it('limits how many a person opens, at once and per minute', async () => {
      const person = await h.register();
      const base = `/organizations/${await h.createOrg({ viewer: person })}`;
      const opened: Stream[] = [];
      for (let i = 0; i < 20; i += 1) opened.push(await open(person, { base }));
      expect(opened.every(({ status }) => status === 200)).toBe(true);
      const refused = await open(person, { base });
      expect(errorOf(refused)).toEqual([429, 'rate_limited']);
      expect(refused.headers['retry-after']).toBeDefined();
      // Somebody else is not affected.
      expect((await open(team.viewer)).status).toBe(200);

      // Closing one leaves its place free.
      opened[0]?.cut();
      await sleep(200);
      expect((await open(person, { base })).status).toBe(200);

      for (const stream of opened) stream.cut();
      await sleep(200);
      const statuses: number[] = [];
      for (let i = 0; i < 9; i += 1) {
        const stream = await open(person, { base });
        statuses.push(stream.status);
        stream.cut();
      }
      expect(statuses).toEqual([...Array<number>(8).fill(200), 429]);
    });

    it('answers 503 when the database does not', async () => {
      await whileHolding(
        h,
        'lock table org_event_cursors in access exclusive mode',
        [],
        async () => {
          const refused = open(team.viewer);
          await waitForLocks(h, 1);
          // As the time limit of a statement does.
          await h.pool.query(
            `select pg_cancel_backend(pid) from pg_stat_activity
            where wait_event_type = 'Lock' and datname = current_database()`,
          );
          expect(errorOf(await refused)).toEqual([503, 'unavailable']);
        },
      );
    });
  });

  // ADR-002, test 18.
  describe('losing the permission', () => {
    /** Someone new, with a stream open and up to date. */
    const newcomer = async () => {
      const person = await h.register();
      await h.pool.query(
        `insert into organization_members (org_id, user_id, role) values ($1, $2, 'member')`,
        [team.orgId, person.userId],
      );
      return { person, stream: await open(person) };
    };

    const cutIn = async (stream: Stream, since: number) => {
      await Promise.race([stream.closed, sleep(CUT_MS + 2_000)]);
      expect(stream.closedAt).toBeGreaterThan(0);
      return stream.closedAt - since;
    };

    it('ends with the session, and only that one', async () => {
      const { person, stream } = await newcomer();
      const other = person.moved();
      other.cookies.clear();
      const signIn = { email: person.email, password: PASSWORD };
      expect((await other.post('/auth/sign-in', signIn)).status).toBe(200);
      const otherStream = await open(other);

      const since = performance.now();
      expect((await person.post('/auth/sign-out')).status).toBe(204);
      expect(await cutIn(stream, since)).toBeLessThan(CUT_MS);
      expect(otherStream.closedAt).toBe(0);

      const revoked = performance.now();
      expect((await other.post('/auth/revoke-sessions')).status).toBe(204);
      expect(await cutIn(otherStream, revoked)).toBeLessThan(CUT_MS);
    });

    it('ends for whoever is removed, who sees nothing that comes later', async () => {
      const { person, stream } = await newcomer();
      const staying = await open(team.viewer);
      const since = performance.now();
      const path = `${team.base}/members/${person.userId}/remove`;
      expect((await team.owner.post(path, { reassignTasksTo: null })).status).toBe(204);
      await createTask(team, board);
      expect(await cutIn(stream, since)).toBeLessThan(CUT_MS);
      expect(stream.events).toEqual([]);
      await staying.until((s) => s.events.length === 2);
      expect(staying.types).toEqual(['member.changed', 'task.created']);
      expect(errorOf(await open(person))).toEqual([404, 'not_found']);
    });

    it('goes on after a change of role', async () => {
      const { person, stream } = await newcomer();
      const path = `${team.base}/members/${person.userId}`;
      const change = { role: 'viewer', expectedRole: 'member' };
      expect((await team.owner.patch(path, change)).status).toBe(200);
      await createTask(team, board);
      await stream.until((s) => s.types.includes('task.created'));
      expect(stream.types).toEqual(['member.changed', 'task.created']);
    });

    it('is cut when the permission cannot be checked, but not for one failure', async () => {
      const { stream } = await newcomer();
      const lock = 'lock table auth_sessions in access exclusive mode';
      const failures = () => h.log().split('events.check_failed').length;

      const before = failures();
      await whileHolding(h, lock, [], async () => {
        while (failures() === before) await sleep(20);
      });
      await sleep(CUT_MS);
      expect(stream.closedAt).toBe(0);

      const since = performance.now();
      await whileHolding(h, lock, [], async () => {
        expect(await cutIn(stream, since)).toBeLessThan(CUT_MS);
      });
    });

    it('does not depend on the connections of the rest of the API', async () => {
      const { person, stream } = await newcomer();
      const staying = await open(team.viewer);
      const busy = Array.from({ length: 10 }, () => app.database.db.execute('select pg_sleep(6)'));
      const since = performance.now();
      await h.pool.query('delete from organization_members where org_id = $1 and user_id = $2', [
        team.orgId,
        person.userId,
      ]);
      await addSilently(1);
      expect(await cutIn(stream, since)).toBeLessThan(CUT_MS);
      expect(stream.events).toEqual([]);
      await staying.until((s) => s.events.length === 1);
      await Promise.all(busy);
      expect(staying.closedAt).toBe(0);
    });
  });

  it('ends the streams when the API closes, without delaying it', async () => {
    const closing = await startApp();
    const stream = await open(team.viewer, { on: closing });
    const start = performance.now();
    await closing.close();
    await stream.closed;
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
