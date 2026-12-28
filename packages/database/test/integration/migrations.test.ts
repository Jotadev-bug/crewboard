import { readFileSync } from 'node:fs';
import { SlugSchema } from '@crewboard/protocol';
import { is } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getTableConfig, PgArray, PgTable } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as schema from '../../src/schema.js';
import { runMigrations } from '../../src/migrate.js';
import {
  type Column,
  type Constraint,
  readColumns,
  readConstraints,
  readIndexes,
} from './catalog.js';
import { createTestDatabase, describeWithDatabase, type TestDatabase } from './database.js';

const tables = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => getTableConfig(table));

/** They describe a person or are the organization itself (ADR-002). */
const GLOBAL_TABLES = [
  'auth_accounts',
  'auth_sessions',
  'auth_verifications',
  'organizations',
  'users',
];

/** Only used when deleting a user, which the MVP does not do. */
const UNINDEXED_FOREIGN_KEYS = [
  'commands_requested_by_fkey',
  'runs_requested_by_fkey',
  'task_comments_author_fkey',
];

/**
 * Tables whose org_id is guaranteed to exist in organizations, directly or through a parent that
 * guarantees it. A foreign key with a nullable column guarantees nothing: a null disables it.
 */
function tablesTiedToOrganizations(constraints: Constraint[], columns: Column[]): string[] {
  const nullable = new Set(columns.filter((c) => !c.notNull).map((c) => `${c.table}.${c.name}`));
  const parents = constraints
    .filter((c) => c.type === 'f' && !c.columns.some((name) => nullable.has(`${c.table}.${name}`)))
    .map((c) => ({
      table: c.table,
      target: c.target,
      targetColumn: c.targetColumns?.[c.columns.indexOf('org_id')],
    }));
  const tied = new Set<string>();
  let size: number;
  do {
    size = tied.size;
    for (const { table, target, targetColumn } of parents) {
      const reaches =
        target === 'organizations'
          ? targetColumn === 'id'
          : targetColumn === 'org_id' && tied.has(target);
      if (reaches) tied.add(table);
    }
  } while (tied.size > size);
  return [...tied].sort();
}

describeWithDatabase('migrations', () => {
  let database: TestDatabase;
  let client: Client;

  beforeAll(async () => {
    database = await createTestDatabase();
    client = new Client({ connectionString: database.url });
    await client.connect();
    // From an empty database, with two migrators racing.
    await Promise.all([runMigrations(database.url), runMigrations(database.url)]);
  });

  afterAll(async () => {
    await client?.end();
    await database?.drop();
  });

  const countApplied = async () => {
    const { rows } = await client.query<{ count: number }>(
      'select count(*)::int as count from drizzle.__drizzle_migrations',
    );
    return rows[0]?.count;
  };

  it('runs on PostgreSQL 18 or later', async () => {
    const { rows } = await client.query<{ version: number }>(
      `select current_setting('server_version_num')::int as version`,
    );
    expect(rows[0]?.version).toBeGreaterThanOrEqual(180_000);
  });

  it('applies each migration once', async () => {
    const applied = await countApplied();
    expect(applied).toBeGreaterThan(0);
    await runMigrations(database.url);
    expect(await countApplied()).toBe(applied);
  });

  it('creates the columns declared in schema.ts', async () => {
    const key = (c: { table: string; name: string }) => `${c.table}.${c.name}`;
    const byKey = (x: { table: string; name: string }, y: { table: string; name: string }) =>
      key(x) < key(y) ? -1 : 1;
    const declared = tables.flatMap(({ name: table, columns }) =>
      columns.map((column) => ({
        table,
        name: column.name,
        type: column.getSQLType(),
        notNull: column.notNull,
        hasDefault: column.hasDefault,
      })),
    );
    expect((await readColumns(client)).sort(byKey)).toEqual(declared.sort(byKey));
  });

  it('creates the constraints and indexes declared in schema.ts', async () => {
    const declared = tables.flatMap((table) => [
      ...table.columns.filter((column) => column.primary).map(() => `${table.name}_pkey`),
      ...table.primaryKeys.map((key) => key.getName()),
      ...table.uniqueConstraints.map((constraint) => constraint.getName()),
      ...table.foreignKeys.map((key) => key.getName()),
      ...table.checks.map((constraint) => constraint.name),
      ...table.indexes.map((index) => index.config.name),
    ]);
    const existing = [
      ...(await readConstraints(client)),
      ...(await readIndexes(client)).filter((index) => !index.constraint),
    ].map(({ name }) => name);
    expect(existing.sort()).toEqual(declared.sort());
  });

  it('restricts every closed set to the values in protocol and states.ts', async () => {
    const constraints = await readConstraints(client);
    const closedSets = tables.flatMap((table) =>
      table.columns.flatMap((column) => {
        const values = (is(column, PgArray) ? column.baseColumn : column).enumValues;
        return values?.length ? [{ name: `${table.name}_${column.name}_check`, values }] : [];
      }),
    );
    expect(closedSets.length).toBeGreaterThan(0);
    for (const { name, values } of closedSets) {
      const definition = constraints.find((c) => c.name === name)?.definition ?? '';
      const allowed = [...definition.matchAll(/'([^']*)'/g)].map((match) => match[1]);
      expect(allowed.sort(), name).toEqual([...values].sort());
    }
  });

  it('requires org_id in every business table', async () => {
    const columns = await readColumns(client);
    const withOrg = columns.filter((c) => c.name === 'org_id' && c.notNull).map((c) => c.table);
    const business = tables.map(({ name }) => name).filter((n) => !GLOBAL_TABLES.includes(n));
    expect(withOrg.sort()).toEqual(business.sort());
  });

  it('includes org_id in every foreign key between business tables', async () => {
    const keys = (await readConstraints(client)).filter(
      (c) => c.type === 'f' && !GLOBAL_TABLES.includes(c.target),
    );
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key.columns[0], key.name).toBe('org_id');
      expect(key.targetColumns?.[0], key.name).toBe('org_id');
    }
  });

  it('ties the org_id of every business table to organizations', async () => {
    const readTied = async () =>
      tablesTiedToOrganizations(await readConstraints(client), await readColumns(client));
    const business = tables.map(({ name }) => name).filter((n) => !GLOBAL_TABLES.includes(n));
    expect(await readTied()).toEqual(business.sort());

    // The check itself notices a missing key, also in the tables that depended on it.
    await client.query('begin');
    try {
      await client.query('alter table projects drop constraint projects_org_fkey');
      const lost = [
        'board_columns',
        'projects',
        'repositories',
        'review_refs',
        'task_comments',
        'tasks',
      ];
      expect(await readTied()).toEqual(business.filter((name) => !lost.includes(name)));
    } finally {
      await client.query('rollback');
    }
  });

  it('indexes foreign keys', async () => {
    const indexes = (await readIndexes(client)).filter((index) => !index.partial);
    const unindexed = (await readConstraints(client))
      .filter((c) => c.type === 'f')
      .filter(
        (key) =>
          !indexes.some(
            (index) =>
              index.table === key.table &&
              key.columns.every((column) =>
                index.columns.slice(0, key.columns.length).includes(column),
              ),
          ),
      )
      .map(({ name }) => name);
    expect(unindexed.sort()).toEqual(UNINDEXED_FOREIGN_KEYS);
  });

  it('gives a valid slug to the organizations that already existed', async () => {
    const previous = await createTestDatabase();
    const old = new Client({ connectionString: previous.url });
    try {
      await old.connect();
      const apply = (tag: string) =>
        old.query(readFileSync(new URL(`../../migrations/${tag}.sql`, import.meta.url), 'utf8'));
      await apply('0000_initial_schema');
      await apply('0001_schema_hardening');
      await old.query(`insert into organizations (name) values ('First'), ('Second')`);
      await apply('0002_auth_schema');
      const { rows } = await old.query<{ id: string; slug: string }>(
        'select id, slug from organizations',
      );
      expect(rows).toHaveLength(2);
      for (const { id, slug } of rows) {
        expect(slug).toBe(`org-${id.replaceAll('-', '')}`);
        expect(SlugSchema.safeParse(slug).success).toBe(true);
      }
    } finally {
      await old.end();
      await previous.drop();
    }
  });

  it('round-trips rows through Drizzle', async () => {
    const db = drizzle(client);
    const [org] = await db
      .insert(schema.organizations)
      .values({ name: 'Test', slug: 'test' })
      .returning();
    const orgId = org?.id ?? '';
    // Version 7: ordered by creation time.
    expect(orgId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(org?.createdAt).toBeInstanceOf(Date);
    const [cursor] = await db.insert(schema.orgEventCursors).values({ orgId }).returning();
    expect(cursor).toEqual({ orgId, lastCursor: 0n, minCursor: 0n });
  });
});
