import { runMigrations } from '@crewboard/database';
import type { MemberRole } from '@crewboard/protocol';
import type { FastifyInstance, InjectOptions, RouteOptions } from 'fastify';
import { randomBytes, randomInt } from 'node:crypto';
import { Pool } from 'pg';
import { createTestDatabase } from '../../../../packages/database/test/integration/database.js';
import {
  insert,
  type Queryable,
  type TableName,
  validRow,
} from '../../../../packages/database/test/integration/fixtures.js';
import { buildApp } from '../../src/app.js';
import type { Config } from '../../src/config.js';
import { connect, type Database } from '../../src/database.js';
import type { StreamTimings } from '../../src/modules/events/streams.js';
import { runOperator } from '../../src/modules/operator/cli.js';

export { describeWithDatabase } from '../../../../packages/database/test/integration/database.js';
export { insert, seedOrg } from '../../../../packages/database/test/integration/fixtures.js';

export const ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'correct horse battery';
const AUTH_SECRET = 'x'.repeat(40);

export const uniqueEmail = (name = 'person') =>
  `${name}-${randomBytes(6).toString('hex')}@example.test`;

const randomIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export interface Reply<T = Record<string, never>> {
  status: number;
  body: T & { error?: { code: string; message: string; requestId: string } };
  headers: Record<string, unknown>;
  setCookie: string[];
}

/** A browser: keeps its cookies, sends `Origin` and has its own address. */
export class Browser {
  cookies = new Map<string, string>();
  ip = randomIp();
  /** Undefined until it registers. */
  userId = '';
  email = '';

  constructor(
    readonly app: FastifyInstance,
    readonly origin = ORIGIN,
  ) {}

  get cookie(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async send<T = Record<string, never>>(
    method: NonNullable<InjectOptions['method']>,
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<Reply<T>> {
    const response = await this.app.inject({
      method,
      url: `/api/v1${path}`,
      remoteAddress: this.ip,
      headers: {
        ...(method !== 'GET' && { origin: this.origin }),
        ...(this.cookies.size > 0 && { cookie: this.cookie }),
        ...headers,
      },
      ...(body && { payload: { schemaVersion: 1, ...body } }),
    });
    const setCookie = [response.headers['set-cookie'] ?? []].flat();
    for (const line of setCookie) {
      const [pair = '', ...attributes] = line.split('; ');
      const name = pair.slice(0, pair.indexOf('='));
      if (attributes.includes('Max-Age=0')) this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(name.length + 1));
    }
    return {
      status: response.statusCode,
      body: response.body === '' ? {} : response.json(),
      headers: response.headers,
      setCookie,
    } as Reply<T>;
  }

  get = <T>(path: string) => this.send<T>('GET', path);
  post = <T>(path: string, body?: object) => this.send<T>('POST', path, body);
  patch = <T>(path: string, body?: object) => this.send<T>('PATCH', path, body);

  /** Same cookies from another address, so that the limits per IP do not get in the way. */
  moved(): Browser {
    const other = new Browser(this.app, this.origin);
    other.cookies = new Map(this.cookies);
    other.userId = this.userId;
    other.email = this.email;
    return other;
  }
}

export interface Harness {
  pool: Pool;
  url: string;
  /** Every line that any of the apps has logged. */
  log: () => string;
  start: (
    overrides?: Partial<Config>,
    onRoute?: (route: RouteOptions) => void,
    streamTimings?: Partial<StreamTimings>,
    claimWaitMs?: number,
  ) => Promise<App>;
  /** The default app, in `open` mode. */
  app: App;
  register: (name?: string, email?: string) => Promise<Browser>;
  /** An organization with its cursor, made without the operator. */
  createOrg: (members?: Partial<Record<MemberRole, Browser | Browser[]>>) => Promise<string>;
  addRow: (table: TableName, row: Record<string, unknown>) => Promise<string>;
  operator: (
    args: string[],
    env?: Record<string, string>,
  ) => Promise<{ code: number; out: string; err: string }>;
  close: () => Promise<void>;
}

export type App = FastifyInstance & { database: Database };

export async function createHarness(): Promise<Harness> {
  const database = await createTestDatabase();
  await runMigrations(database.url);
  const pool = new Pool({ connectionString: database.url });
  pool.on('error', () => {});
  const lines: string[] = [];
  const apps: App[] = [];

  const start: Harness['start'] = async (
    overrides = {},
    onRoute,
    streamTimings,
    claimWaitMs = 100,
  ) => {
    const connection = connect(overrides.databaseUrl ?? database.url, () => {});
    const app = await buildApp({
      config: {
        publicOrigin: ORIGIN,
        authSecret: AUTH_SECRET,
        databaseUrl: database.url,
        registrationMode: 'open',
        trustedProxies: [],
        deviceOfflineAfterSeconds: 45,
        eventRetentionDays: 30,
        githubHost: 'github.com',
        githubWebhookKey: null,
        host: '127.0.0.1',
        port: 0,
        logLevel: 'info',
        ...overrides,
      },
      db: connection.db,
      claimWaitMs,
      logStream: { write: (line) => void lines.push(line) },
      ...(onRoute && { onRoute }),
      ...(streamTimings && { streamTimings }),
    });
    app.addHook('onClose', connection.close);
    await app.ready();
    const started = Object.assign(app, { database: connection });
    apps.push(started);
    return started;
  };
  const app = await start();

  return {
    pool,
    url: database.url,
    log: () => lines.join(''),
    start,
    app,
    async register(name = 'Person', email = uniqueEmail()) {
      const browser = new Browser(app);
      const { status, body } = await browser.post<{ user: { id: string } }>('/auth/register', {
        email,
        displayName: name,
        password: PASSWORD,
      });
      if (status !== 201) throw new Error(`register: ${JSON.stringify(body)}`);
      browser.userId = body.user.id;
      browser.email = email;
      return browser.moved();
    },
    async createOrg(members = {}) {
      const orgId = await insert(pool, 'organizations', validRow.organizations());
      await pool.query('insert into org_event_cursors (org_id) values ($1)', [orgId]);
      for (const [role, browsers] of Object.entries(members)) {
        for (const { userId } of [browsers].flat()) {
          await pool.query(
            'insert into organization_members (org_id, user_id, role) values ($1, $2, $3)',
            [orgId, userId, role],
          );
        }
      }
      return orgId;
    },
    addRow: (table, row) => insert(pool as Queryable, table, row),
    async operator(args, env = {}) {
      let out = '';
      let err = '';
      const code = await runOperator(
        args,
        {
          DATABASE_URL: database.url,
          PUBLIC_BASE_URL: ORIGIN,
          AUTH_SECRET,
          ...env,
        },
        { out: (text) => (out += `${text}\n`), err: (text) => (err += `${text}\n`) },
        { settleMs: 300 },
      );
      return { code, out, err };
    },
    async close() {
      for (const started of apps) await started.close();
      await pool.end();
      await database.drop();
    },
  };
}

export const tokenOf = (link: string) => link.trim().split('#')[1] ?? '';

export async function rowsOf<T extends Record<string, unknown>>(
  pool: Pool,
  statement: string,
  values: unknown[] = [],
): Promise<T[]> {
  return (await pool.query<T>(statement, values)).rows;
}

/** Everything the organization has recorded, oldest first. */
export const eventsOf = (pool: Pool, orgId: string) =>
  rowsOf<{ type: string; resource_id: string; payload: Record<string, unknown> }>(
    pool,
    'select type, resource_id, payload from events where org_id = $1 order by cursor',
    [orgId],
  );

export const auditOf = (pool: Pool, orgId: string) =>
  rowsOf<{ action: string; actor_kind: string; actor_id: string | null; subject_id: string }>(
    pool,
    `select action, actor_kind, actor_id, subject_id from audit_entries
      where org_id = $1 order by created_at, id`,
    [orgId],
  );

/**
 * Stops the statements that fire a trigger until `release`, by making them wait for a lock that this
 * connection holds. It lets a test look at what happens between two steps of the library.
 */
export async function pauseOn(
  pool: Pool,
  table: string,
  event: 'insert' | 'update' | 'delete',
  when = 'true',
  level: 'row' | 'statement' = 'row',
): Promise<{ reached: () => Promise<void>; release: () => Promise<void> }> {
  const key = randomInt(1, 2 ** 31 - 1);
  const name = `pause_${key}`;
  const client = await pool.connect();
  await client.query('select pg_advisory_lock($1)', [key]);
  await client.query(`create function ${name}() returns trigger language plpgsql as $$
    begin
      if ${when} then perform pg_advisory_xact_lock(${key}); end if;
      return case when tg_op = 'DELETE' then old else new end;
    end $$`);
  await client.query(
    `create trigger ${name} before ${event} on ${table} for each ${level} execute function ${name}()`,
  );
  return {
    async reached() {
      for (let i = 0; i < 500; i += 1) {
        const { rowCount } = await pool.query(
          `select 1 from pg_locks where locktype = 'advisory' and objid = $1 and not granted`,
          [key],
        );
        if (rowCount) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Nothing stopped at the trigger');
    },
    async release() {
      await client.query('select pg_advisory_unlock($1)', [key]);
      client.release();
      await pool.query(`drop trigger ${name} on ${table}`);
      await pool.query(`drop function ${name}()`);
    },
  };
}

/** Makes a statement fail. `when` is SQL and sees the row as `new` or `old`. */
export async function failOn(
  pool: Pool,
  table: string,
  event: 'insert' | 'update' | 'delete',
  {
    when = 'true',
    level = 'row',
    code = 'P0001',
  }: { when?: string; level?: 'row' | 'statement'; code?: string } = {},
): Promise<() => Promise<void>> {
  const name = `fail_${randomInt(1, 2 ** 31 - 1)}`;
  await pool.query(`create function ${name}() returns trigger language plpgsql as $$
    begin
      if ${when} then raise exception 'forced failure' using errcode = '${code}'; end if;
      return case when tg_op = 'DELETE' then old else new end;
    end $$`);
  await pool.query(
    `create trigger ${name} before ${event} on ${table} for each ${level} execute function ${name}()`,
  );
  return async () => {
    await pool.query(`drop trigger ${name} on ${table}`);
    await pool.query(`drop function ${name}()`);
  };
}
