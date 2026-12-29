import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

export type Db = NodePgDatabase;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Queryable = Db | Tx;

export interface Database {
  db: Db;
  close: () => Promise<void>;
}

export function connect(databaseUrl: string, onIdleError: (error: Error) => void): Database {
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
  });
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
  /^(Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error|Cannot use a pool after calling end)/;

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
