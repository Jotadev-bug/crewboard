import { randomUUID } from 'node:crypto';
import { type ClientBase, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { runMigrations } from '../../src/index.js';
import { createTestDatabase, describeWithDatabase, type TestDatabase } from './database.js';
import { insert, type Org, seedOrg, validRow } from './fixtures.js';

/** ADR-003 point 3. Call it last in a transaction. */
async function appendEvent(client: ClientBase, o: Org): Promise<number> {
  const { rows } = await client.query<{ cursor: string }>(
    `update org_event_cursors set last_cursor = last_cursor + 1
     where org_id = $1 returning last_cursor as cursor`,
    [o.org],
  );
  const cursor = Number(rows[0]?.cursor);
  await insert(client, 'events', { ...validRow.events(o), cursor });
  return cursor;
}

describeWithDatabase('concurrency', () => {
  let database: TestDatabase;
  let pool: Pool;
  let a: Org;

  beforeAll(async () => {
    database = await createTestDatabase();
    await runMigrations(database.url);
    pool = new Pool({ connectionString: database.url, max: 12 });
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  // Committed, unlike in the other suites: several connections must see it. Starts at cursor 1.
  beforeEach(async () => {
    a = await seedOrg(pool);
  });

  async function inTransaction<T>(
    work: (client: PoolClient) => Promise<T>,
    begin = 'begin',
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query(begin);
      const result = await work(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async function readCursors(o: Org, after: number): Promise<number[]> {
    const { rows } = await pool.query<{ cursor: string }>(
      'select cursor from events where org_id = $1 and cursor > $2 order by cursor',
      [o.org, after],
    );
    return rows.map(({ cursor }) => Number(cursor));
  }

  it('creates a single active run from two simultaneous requests', async () => {
    const results = await Promise.allSettled(
      [1, 2].map((attempt) => insert(pool, 'runs', { ...validRow.runs(a), attempt })),
    );
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { constraint: 'runs_one_active_per_task_key' },
    });
  });

  it('creates a single command from two requests with the same idempotency key', async () => {
    const row = { ...validRow.commands(a), idempotency_key: randomUUID() };
    const results = await Promise.allSettled([1, 2].map(() => insert(pool, 'commands', row)));
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { constraint: 'commands_idempotency_key' },
    });
  });

  it('creates a single launch from two requests with different idempotency keys', async () => {
    const run_id = await insert(pool, 'runs', validRow.runs(a));
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        insert(pool, 'commands', { ...validRow.commands(a), run_id, kind: 'launch_agent' }),
      ),
    );
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { constraint: 'commands_one_launch_per_run_key' },
    });
  });

  it('lets only one of two edits with the same expected version win', async () => {
    const edit = (title: string) =>
      pool.query(
        `update tasks set title = $1, version = version + 1
         where org_id = $2 and id = $3 and version = 1`,
        [title, a.org, a.task],
      );
    const results = await Promise.all([edit('First'), edit('Second')]);
    expect(results.map(({ rowCount }) => rowCount).sort()).toEqual([0, 1]);
  });

  it('delivers 50 concurrent events in cursor order, without gaps or repeats', async () => {
    let writing = true;
    const writers = Promise.all(
      Array.from({ length: 50 }, () =>
        inTransaction(async (client) => {
          await appendEvent(client, a);
          // Widens the window between taking the cursor and committing.
          await client.query('select pg_sleep(random() * 0.02)');
        }),
      ),
    ).finally(() => {
      writing = false;
    });

    const received: number[] = [];
    const readNew = async () => received.push(...(await readCursors(a, received.at(-1) ?? 1)));
    const reader = (async () => {
      while (writing) await readNew();
      await readNew();
    })();

    await Promise.all([writers, reader]);
    expect(received).toEqual(Array.from({ length: 50 }, (_, i) => i + 2));
  });

  it('leaves neither the change nor the event nor a gap after a rollback', async () => {
    await expect(
      inTransaction(async (client) => {
        await client.query(`update tasks set title = 'Lost' where id = $1`, [a.task]);
        await appendEvent(client, a);
        throw new Error('fails after the event');
      }),
    ).rejects.toThrow('fails after the event');

    const { rows } = await pool.query('select title from tasks where id = $1', [a.task]);
    expect(rows).toEqual([{ title: 'Test task' }]);
    expect(await readCursors(a, 1)).toEqual([]);
    expect(await inTransaction((client) => appendEvent(client, a))).toBe(2);
  });

  it('reads the board and its cursor from the same snapshot', async () => {
    const snapshot = await inTransaction(async (client) => {
      const cursor = await client.query<{ last_cursor: string }>(
        'select last_cursor from org_event_cursors where org_id = $1',
        [a.org],
      );
      // Commits between the two reads.
      await inTransaction(async (writer) => {
        await writer.query(`update tasks set title = 'Later' where id = $1`, [a.task]);
        await appendEvent(writer, a);
      });
      const task = await client.query<{ title: string }>('select title from tasks where id = $1', [
        a.task,
      ]);
      return { cursor: Number(cursor.rows[0]?.last_cursor), title: task.rows[0]?.title };
    }, 'begin isolation level repeatable read read only');

    expect(snapshot).toEqual({ cursor: 1, title: 'Test task' });
    expect(await readCursors(a, snapshot.cursor)).toEqual([2]);
  });

  it('does not make one organization wait for the events of another', async () => {
    const b = await seedOrg(pool);
    await inTransaction(async (client) => {
      await appendEvent(client, a);
      // a is still uncommitted and holds its cursor row.
      await inTransaction(async (other) => {
        await other.query(`set local lock_timeout = '2s'`);
        await appendEvent(other, b);
      });
    });
    expect(await readCursors(a, 0)).toEqual([1, 2]);
    expect(await readCursors(b, 0)).toEqual([1, 2]);
  });
});
