import { sql } from 'drizzle-orm';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  connect,
  type Database,
  isDatabaseUnavailable,
  type Queryable,
} from '../../src/database.js';
import { createHarness, describeWithDatabase, type Harness } from './harness.js';

describeWithDatabase('a connection that PostgreSQL no longer answers', () => {
  let h: Harness;
  let database: Database;
  let sockets: { write: unknown; pause: () => void }[];
  beforeAll(async () => {
    h = await createHarness();
    sockets = [];
    database = connect(h.url, () => {}, { statementMs: 500, queryMs: 800 });
    const { $client } = database.db as unknown as { $client: Pool };
    $client.on('connect', (client: PoolClient) => {
      sockets.push((client as unknown as { connection: { stream: never } }).connection.stream);
    });
  });
  afterAll(async () => {
    await database?.close();
    await h?.close();
  });

  /** Half open: nothing arrives in either direction and nobody closes it. */
  const goSilent = () => {
    for (const socket of sockets.splice(0)) {
      socket.write = () => true;
      socket.pause();
    }
  };
  const ask = (db: Queryable) => db.execute(sql`select 1`);

  it.each<[string, () => Promise<unknown>]>([
    [
      'a query',
      async () => {
        await ask(database.db);
        goSilent();
        await ask(database.db);
      },
    ],
    [
      'a transaction',
      () =>
        database.db.transaction(async (tx) => {
          await ask(tx);
          goSilent();
          await ask(tx);
        }),
    ],
  ])(
    '%s fails in time and its connection is not used again',
    async (_name, work) => {
      const start = Date.now();
      const error: unknown = await work().then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(isDatabaseUnavailable(error)).toBe(true);
      // Once, not again for the rollback.
      expect(Date.now() - start).toBeLessThan(1_500);
      await database.db.transaction(ask);
      expect(Date.now() - start).toBeLessThan(2_000);
    },
    6_000,
  );
});
