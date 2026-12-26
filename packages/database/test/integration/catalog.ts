import type { ClientBase } from 'pg';

export interface Constraint {
  name: string;
  table: string;
  type: 'p' | 'u' | 'f' | 'c';
  columns: string[];
  target: string;
  targetColumns: string[] | null;
  definition: string;
}

export interface Index {
  name: string;
  table: string;
  unique: boolean;
  /** Backs a primary key or UNIQUE constraint. */
  constraint: boolean;
  partial: boolean;
  columns: string[];
}

const columnNames = (relation: string, numbers: string) => `(
  select array_agg(a.attname::text order by k.position)
  from unnest(${numbers}) with ordinality as k(number, position)
  join pg_attribute a on a.attrelid = ${relation} and a.attnum = k.number
)`;

/** Without NOT NULL, which PostgreSQL 18 also stores in pg_constraint. */
export async function readConstraints(client: ClientBase): Promise<Constraint[]> {
  const { rows } = await client.query<Constraint>(`
    select c.conname as name,
           c.conrelid::regclass::text as "table",
           c.contype as type,
           ${columnNames('c.conrelid', 'c.conkey')} as columns,
           c.confrelid::regclass::text as target,
           ${columnNames('c.confrelid', 'c.confkey')} as "targetColumns",
           pg_get_constraintdef(c.oid) as definition
    from pg_constraint c
    where c.connamespace = 'public'::regnamespace and c.contype in ('p', 'u', 'f', 'c')`);
  return rows;
}

export async function readIndexes(client: ClientBase): Promise<Index[]> {
  const { rows } = await client.query<Index>(`
    select i.indexrelid::regclass::text as name,
           i.indrelid::regclass::text as "table",
           i.indisunique as "unique",
           exists (
             select 1 from pg_constraint c
             where c.conindid = i.indexrelid and c.contype in ('p', 'u')
           ) as "constraint",
           i.indpred is not null as partial,
           (
             select array_agg(pg_get_indexdef(i.indexrelid, n, true) order by n)
             from generate_series(1, i.indnkeyatts::int) as n
           ) as columns
    from pg_index i
    join pg_class t on t.oid = i.indrelid
    where t.relnamespace = 'public'::regnamespace`);
  return rows;
}

export interface Column {
  table: string;
  name: string;
  type: string;
  notNull: boolean;
  hasDefault: boolean;
}

export async function readColumns(client: ClientBase): Promise<Column[]> {
  const { rows } = await client.query<Column>(`
    select t.relname::text as "table",
           a.attname::text as name,
           format_type(a.atttypid, a.atttypmod) as type,
           a.attnotnull as "notNull",
           a.atthasdef as "hasDefault"
    from pg_attribute a
    join pg_class t on t.oid = a.attrelid
    where t.relnamespace = 'public'::regnamespace
      and t.relkind = 'r' and a.attnum > 0 and not a.attisdropped`);
  return rows;
}
