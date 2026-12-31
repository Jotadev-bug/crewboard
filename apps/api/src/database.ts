import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { type Client, Pool, type PoolClient } from 'pg';

const READ_TIMEOUT = 'Query read timeout';

export type Db = NodePgDatabase;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Queryable = Db | Tx;

export interface Database {
  db: Db;
  close: () => Promise<void>;
}

/**
 * PostgreSQL stops a slow statement. The second one is for when its answer never arrives, and must
 * be longer: otherwise it would hide the first.
 */
const DEFAULTS = { statementMs: 15_000, queryMs: 20_000, connectionMs: 5_000, max: 10 };

/**
 * After a timeout, pg leaves the connection open. The rollback would wait behind the lost query, and
 * Drizzle would give the connection back to the pool as if it worked.
 */
function closeWhenSilent(client: PoolClient): void {
  const query = client.query.bind(client) as (...args: unknown[]) => unknown;
  client.query = ((...args: unknown[]) => {
    const result = query(...args);
    // With a callback there is no promise: that is pool.query, which discards it by itself.
    if (!(result instanceof Promise)) return result;
    return result.catch((error: unknown) => {
      if (error instanceof Error && error.message === READ_TIMEOUT) {
        void (client as unknown as Client).end();
      }
      throw error;
    });
  }) as typeof client.query;
}

export function connect(
  databaseUrl: string,
  onIdleError: (error: Error) => void,
  options: Partial<typeof DEFAULTS> = {},
): Database {
  const { statementMs, queryMs, connectionMs, max } = { ...DEFAULTS, ...options };
  const pool = new Pool({
    max,
    connectionString: databaseUrl,
    connectionTimeoutMillis: connectionMs,
    statement_timeout: statementMs,
    query_timeout: queryMs,
    idle_in_transaction_session_timeout: 30_000,
  });
  pool.on('connect', closeWhenSilent);
  // Without a listener, losing an idle connection would end the process.
  pool.on('error', onIdleError);
  return { db: drizzle(pool), close: () => pool.end() };
}

function* causesOf(error: unknown): Generator<Error> {
  for (let i = 0; error instanceof Error && i < 10; i += 1) {
    yield error;
    error = error.cause;
  }
}

const codeOf = (error: Error) => {
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? code : '';
};

/** SQLSTATE of the first error of the chain that has one, and the constraint it names. */
export function sqlErrorOf(error: unknown): { code: string; constraint: string } | undefined {
  for (const cause of causesOf(error)) {
    const code = codeOf(cause);
    if (!/^[0-9A-Z]{5}$/.test(code)) continue;
    const { constraint } = cause as { constraint?: unknown };
    return { code, constraint: typeof constraint === 'string' ? constraint : '' };
  }
  return undefined;
}

const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);
// Connection, resources, operator intervention (timeouts included), credentials, no such database.
const UNAVAILABLE_SQLSTATE = /^(08|53|57|28)...$|^3D000$|^25P03$/;
// pg gives no code to these.
const UNAVAILABLE_MESSAGE =
  /^(Query read timeout|Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error|Client was closed|Cannot use a pool after calling end)/;

export function isDatabaseUnavailable(error: unknown): boolean {
  for (const cause of causesOf(error)) {
    const code = codeOf(cause);
    if (NETWORK_CODES.has(code) || UNAVAILABLE_SQLSTATE.test(code)) return true;
    if (UNAVAILABLE_MESSAGE.test(cause.message)) return true;
  }
  return false;
}

const isDeadlock = (error: unknown) => sqlErrorOf(error)?.code === '40P01';

/** Repeats the transaction once after a deadlock, or after what `alsoRetry` accepts. */
export async function inTransaction<T>(
  db: Db,
  work: (tx: Tx) => Promise<T>,
  alsoRetry: (error: unknown) => boolean = () => false,
): Promise<T> {
  try {
    return await db.transaction(work);
  } catch (error) {
    if (!isDeadlock(error) && !alsoRetry(error)) throw error;
    return db.transaction(work);
  }
}
