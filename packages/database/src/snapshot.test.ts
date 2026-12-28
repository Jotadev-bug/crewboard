import { readdirSync, readFileSync } from 'node:fs';
import { is } from 'drizzle-orm';
import { getTableConfig, PgDialect, PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import * as schema from './schema.js';

const migrations = new URL('../migrations/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, migrations), 'utf8');

interface Snapshot {
  tables: Record<
    string,
    {
      name: string;
      checkConstraints: Record<string, { value: string }>;
      indexes: Record<string, { where?: string }>;
    }
  >;
}

const lastSnapshot = readdirSync(new URL('meta/', migrations))
  .filter((file) => file.endsWith('_snapshot.json'))
  .sort()
  .at(-1);
const { tables } = JSON.parse(read(`meta/${lastSnapshot}`)) as Snapshot;

const dialect = new PgDialect();
const declared = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => getTableConfig(table));

const byName = (entries: (readonly [string, string])[]) => Object.fromEntries(entries);

// Values from protocol and states.ts end up in these expressions, so changing one there without a
// migration fails here.
it('has a migration for every CHECK in schema.ts', () => {
  const checks = byName(
    declared.flatMap((table) =>
      table.checks.map((c) => [c.name, dialect.sqlToQuery(c.value).sql] as const),
    ),
  );
  const migrated = byName(
    Object.values(tables).flatMap((table) =>
      Object.entries(table.checkConstraints).map(([name, { value }]) => [name, value] as const),
    ),
  );
  expect(Object.keys(checks)).not.toHaveLength(0);
  expect(checks).toEqual(migrated);
});

it('has a migration for the condition of every partial index in schema.ts', () => {
  const conditions = byName(
    declared.flatMap((table) =>
      table.indexes.flatMap(({ config: { name = '', where } }) =>
        where ? [[name, dialect.sqlToQuery(where).sql] as const] : [],
      ),
    ),
  );
  const migrated = byName(
    Object.values(tables).flatMap((table) =>
      Object.entries(table.indexes).flatMap(([name, { where }]) =>
        where ? [[name, where] as const] : [],
      ),
    ),
  );
  expect(Object.keys(conditions)).not.toHaveLength(0);
  expect(conditions).toEqual(migrated);
});

it('has the same CHECKs in the last snapshot and in the SQL', () => {
  const sql = readdirSync(migrations)
    .filter((file) => file.endsWith('.sql'))
    .map(read)
    .join('\n');
  for (const table of Object.values(tables)) {
    for (const [name, { value }] of Object.entries(table.checkConstraints)) {
      expect(sql, name).toContain(`CONSTRAINT "${name}" CHECK (${value})`);
    }
  }
});
