import { randomUUID } from 'node:crypto';
import { COMMAND_STATES, TERMINAL_RUN_STATES } from '@crewboard/protocol';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { ACTIVE_RUN_STATES, runMigrations } from '../../src/index.js';
import { readConstraints, readIndexes } from './catalog.js';
import { createTestDatabase, describeWithDatabase, type TestDatabase } from './database.js';
import { insert, type Org, type Row, seedOrg, type TableName, validRow } from './fixtures.js';

type Violation = [table: TableName, overrides: (a: Org, b: Org) => Row];

const missing = randomUUID();

const lease = () => ({ lease_id: randomUUID(), lease_until: new Date() });

const unavailable = {
  available: false,
  unavailable_reason: 'runtime_unreachable',
  version_tested: null,
  capabilities: null,
};

/**
 * For every constraint, a valid row of organization A changed so that it breaks only that one.
 * B is another organization. A test below compares these names with the database catalog.
 */
const violations: Record<string, Violation> = {
  users_email_key: ['users', (a) => ({ email: a.email.toUpperCase() })],
  organizations_name_check: ['organizations', () => ({ name: '  ' })],

  organization_members_pkey: ['organization_members', (a) => ({ user_id: a.user })],
  organization_members_org_fkey: ['organization_members', () => ({ org_id: missing })],
  organization_members_user_fkey: ['organization_members', () => ({ user_id: missing })],
  organization_members_role_check: ['organization_members', () => ({ role: 'superadmin' })],

  invitations_org_fkey: ['invitations', () => ({ org_id: missing })],
  invitations_token_hash_key: ['invitations', (_, b) => ({ token_hash: b.tokenHash })],
  invitations_role_check: ['invitations', () => ({ role: 'superadmin' })],

  projects_org_fkey: ['projects', () => ({ org_id: missing })],
  projects_name_check: ['projects', () => ({ name: '' })],

  repositories_project_fkey: ['repositories', (_, b) => ({ project_id: b.project })],
  repositories_remote_key: ['repositories', (a) => ({ canonical_remote: a.remote })],

  board_columns_project_fkey: ['board_columns', (_, b) => ({ project_id: b.project })],
  board_columns_name_check: ['board_columns', () => ({ name: '' })],
  board_columns_kind_check: ['board_columns', () => ({ kind: 'todo' })],

  tasks_column_fkey: ['tasks', (_, b) => ({ project_id: b.project, column_id: b.column })],
  tasks_assignee_fkey: ['tasks', (_, b) => ({ assignee_user_id: b.user })],
  tasks_title_check: ['tasks', () => ({ title: ' ' })],
  tasks_priority_check: ['tasks', () => ({ priority: 'asap' })],
  tasks_version_check: ['tasks', () => ({ version: 0 })],

  task_comments_task_fkey: ['task_comments', (_, b) => ({ task_id: b.task })],
  task_comments_author_fkey: ['task_comments', () => ({ author_user_id: missing })],
  task_comments_body_check: ['task_comments', () => ({ body: '' })],

  hosts_org_fkey: ['hosts', () => ({ org_id: missing })],
  hosts_owner_fkey: ['hosts', () => ({ owner_user_id: missing })],
  hosts_os_check: ['hosts', () => ({ os: 'win32' })],

  host_credentials_host_fkey: ['host_credentials', (_, b) => ({ host_id: b.host })],
  host_credentials_token_hash_key: ['host_credentials', (_, b) => ({ token_hash: b.tokenHash })],

  host_repo_bindings_host_fkey: ['host_repo_bindings', (_, b) => ({ host_id: b.host })],
  host_repo_bindings_repository_fkey: [
    'host_repo_bindings',
    (_, b) => ({ repository_id: b.spareRepository }),
  ],
  host_repo_bindings_repository_key: [
    'host_repo_bindings',
    (a) => ({ repository_id: a.repository }),
  ],

  host_adapters_pkey: ['host_adapters', () => ({ adapter_type: 'mock' })],
  host_adapters_host_fkey: ['host_adapters', (_, b) => ({ host_id: b.host })],
  host_adapters_unavailable_reason_check: [
    'host_adapters',
    () => ({ ...unavailable, unavailable_reason: 'crashed' }),
  ],
  host_adapters_availability_check: ['host_adapters', () => ({ available: false })],
  host_adapters_capabilities_check: ['host_adapters', () => ({ capabilities: '[]' })],
  host_adapters_inventory_check: ['host_adapters', () => ({ inventory_epoch: null })],
  host_adapters_inventory_sequence_check: ['host_adapters', () => ({ inventory_sequence: 0 })],
  host_adapters_inventory_omissions_check: [
    'host_adapters',
    () => ({ inventory_omissions: ['truncated', 'other'] }),
  ],

  agent_sessions_adapter_fkey: ['agent_sessions', (_, b) => ({ host_id: b.host })],
  agent_sessions_external_key: [
    'agent_sessions',
    (a) => ({ external_session_id: a.externalSession }),
  ],
  agent_sessions_runtime_state_check: ['agent_sessions', () => ({ runtime_state: 'blocked' })],
  agent_sessions_last_sequence_check: ['agent_sessions', () => ({ last_sequence: 0 })],
  agent_sessions_metadata_check: ['agent_sessions', () => ({ metadata: '[]' })],

  runs_task_fkey: ['runs', (_, b) => ({ task_id: b.spareTask })],
  runs_host_fkey: ['runs', (_, b) => ({ host_id: b.host })],
  runs_agent_session_fkey: ['runs', (_, b) => ({ agent_session_id: b.session })],
  runs_requested_by_fkey: ['runs', () => ({ requested_by: missing })],
  runs_attempt_key: ['runs', (a) => ({ task_id: a.task, attempt: 1, state: 'FAILED' })],
  runs_one_active_per_task_key: ['runs', (a) => ({ task_id: a.task, attempt: 2 })],
  runs_state_check: ['runs', () => ({ state: 'queued' })],
  runs_attempt_check: ['runs', () => ({ attempt: 0 })],

  commands_run_fkey: ['commands', (_, b) => ({ run_id: b.run })],
  commands_idempotency_key: ['commands', (a) => ({ idempotency_key: a.idempotencyKey })],
  commands_kind_check: ['commands', () => ({ kind: 'shell' })],
  commands_state_check: ['commands', () => ({ state: 'QUEUED', ...lease() })],
  commands_payload_check: ['commands', () => ({ payload: '[]' })],
  commands_idempotency_key_check: ['commands', () => ({ idempotency_key: ' ' })],
  commands_lease_pair_check: ['commands', () => ({ state: 'succeeded', lease_id: randomUUID() })],
  commands_lease_state_check: ['commands', () => ({ state: 'leased' })],

  review_refs_task_fkey: ['review_refs', (_, b) => ({ task_id: b.task })],
  review_refs_run_fkey: ['review_refs', (_, b) => ({ run_id: b.run })],
  review_refs_repository_fkey: ['review_refs', (_, b) => ({ repository_id: b.repository })],
  review_refs_external_key: ['review_refs', () => ({ external_number: 1 })],

  org_event_cursors_pkey: ['org_event_cursors', (a) => ({ org_id: a.org })],
  org_event_cursors_org_fkey: ['org_event_cursors', () => ({ org_id: missing })],
  org_event_cursors_range_check: ['org_event_cursors', () => ({ last_cursor: 1, min_cursor: 2 })],

  events_org_fkey: ['events', () => ({ org_id: missing })],
  events_cursor_key: ['events', () => ({ cursor: 1 })],
  events_cursor_check: ['events', () => ({ cursor: 0 })],
  events_actor_kind_check: ['events', () => ({ actor_kind: 'robot' })],
  events_actor_check: ['events', () => ({ actor_id: null })],
  events_payload_check: ['events', () => ({ payload: '[]' })],

  audit_entries_org_fkey: ['audit_entries', () => ({ org_id: missing })],
  audit_entries_actor_kind_check: ['audit_entries', () => ({ actor_kind: 'robot' })],
  audit_entries_actor_check: ['audit_entries', () => ({ actor_kind: 'system' })],
};

describeWithDatabase('constraints', () => {
  let database: TestDatabase;
  let client: Client;
  let a: Org;
  let b: Org;

  beforeAll(async () => {
    database = await createTestDatabase();
    await runMigrations(database.url);
    client = new Client({ connectionString: database.url });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end();
    await database?.drop();
  });

  beforeEach(async () => {
    await client.query('begin');
    a = await seedOrg(client);
    b = await seedOrg(client);
  });

  afterEach(async () => {
    await client.query('rollback');
  });

  const add = (table: TableName, overrides: Row = {}) =>
    insert(client, table, { ...validRow[table](a), ...overrides });

  it.each(Object.keys(validRow) as TableName[])('accepts a valid row in %s', async (table) => {
    await add(table);
  });

  it.each(Object.entries(violations))('%s rejects', async (constraint, [table, overrides]) => {
    await expect(add(table, overrides(a, b))).rejects.toMatchObject({ constraint });
  });

  it('has a violation test for every constraint in the database', async () => {
    const constraints = await readConstraints(client);
    const indexes = await readIndexes(client);
    const names = [
      // Keys containing the surrogate id cannot fail on their own: the primary key fails first.
      ...constraints.filter((c) => c.type === 'f' || c.type === 'c' || !c.columns.includes('id')),
      ...indexes.filter((i) => i.unique && !i.constraint),
    ].map(({ name }) => name);
    expect(names.sort()).toEqual(Object.keys(violations).sort());
  });

  it.each(ACTIVE_RUN_STATES)('blocks a second run while one is %s', async (state) => {
    await add('runs', { state });
    await expect(add('runs', { attempt: 2 })).rejects.toMatchObject({
      constraint: 'runs_one_active_per_task_key',
    });
  });

  it.each(TERMINAL_RUN_STATES)('allows a new run after one is %s', async (state) => {
    await add('runs', { state });
    await add('runs', { attempt: 2 });
  });

  it('blocks reactivating a finished run while another is active', async () => {
    const finished = await add('runs', { state: 'FAILED' });
    await add('runs', { attempt: 2 });
    await expect(
      client.query(`update runs set state = 'RUNNING' where id = $1`, [finished]),
    ).rejects.toMatchObject({ constraint: 'runs_one_active_per_task_key' });
  });

  it('keeps the lease of a command after it ends, but not when it is queued', async () => {
    const accepts = async (state: string, overrides: Row) => {
      await client.query('savepoint attempt');
      try {
        await add('commands', { state, ...overrides });
        return true;
      } catch (error) {
        expect(error).toMatchObject({ constraint: 'commands_lease_state_check' });
        await client.query('rollback to savepoint attempt');
        return false;
      }
    };
    for (const state of COMMAND_STATES) {
      expect(await accepts(state, lease()), `${state} with lease`).toBe(state !== 'queued');
      expect(await accepts(state, {}), `${state} without lease`).toBe(
        state === 'queued' || state === 'expired',
      );
    }
  });

  it('accepts an unavailable adapter, with or without a previous inventory', async () => {
    await add('host_adapters', unavailable);
    await add('host_adapters', {
      ...unavailable,
      adapter_type: 'never-read',
      runtime_version: null,
      inventory_epoch: null,
      inventory_sequence: null,
      inventory_observed_at: null,
      inventory_omissions: null,
    });
  });

  it('rejects a session of an adapter that the host has not reported', async () => {
    await expect(add('agent_sessions', { adapter_type: 'orca' })).rejects.toMatchObject({
      constraint: 'agent_sessions_adapter_fkey',
    });
  });

  it('allows the same external session id on another host', async () => {
    const host = await add('hosts');
    await add('host_adapters', { host_id: host, adapter_type: 'mock' });
    await add('agent_sessions', {
      host_id: host,
      external_session_id: a.externalSession,
    });
  });

  // Same organization, wrong parent: org_id alone would not catch these.
  it('rejects a task in a column of another project', async () => {
    const project = await add('projects');
    await expect(add('tasks', { project_id: project })).rejects.toMatchObject({
      constraint: 'tasks_column_fkey',
    });
  });

  it('rejects a run linked to a session of another host', async () => {
    const host = await add('hosts');
    await expect(add('runs', { host_id: host, agent_session_id: a.session })).rejects.toMatchObject(
      { constraint: 'runs_agent_session_fkey' },
    );
  });

  it('rejects a command sent to a host other than the one of its run', async () => {
    const host = await add('hosts');
    await expect(add('commands', { host_id: host })).rejects.toMatchObject({
      constraint: 'commands_run_fkey',
    });
  });

  it('rejects a review linked to a run of another task', async () => {
    await expect(add('review_refs', { task_id: a.spareTask, run_id: a.run })).rejects.toMatchObject(
      { constraint: 'review_refs_run_fkey' },
    );
  });

  it('rejects moving an existing row to another organization', async () => {
    await expect(
      client.query('update tasks set org_id = $1 where id = $2', [b.org, a.spareTask]),
    ).rejects.toMatchObject({ constraint: 'tasks_column_fkey' });
  });

  it('rejects assigning a task to someone outside the organization', async () => {
    await expect(add('tasks', { assignee_user_id: a.outsider })).rejects.toMatchObject({
      constraint: 'tasks_assignee_fkey',
    });
  });

  it('rejects removing a member who still has assigned tasks', async () => {
    await add('tasks', { assignee_user_id: a.user });
    await expect(
      client.query('delete from organization_members where org_id = $1 and user_id = $2', [
        a.org,
        a.user,
      ]),
    ).rejects.toMatchObject({ constraint: 'tasks_assignee_fkey' });
  });

  it.each(['hosts', 'tasks', 'runs', 'projects', 'organizations'])(
    'rejects deleting from %s while there is history',
    async (table) => {
      const id = { hosts: a.host, tasks: a.task, runs: a.run, projects: a.project }[table] ?? a.org;
      // 23503: foreign_key_violation.
      await expect(client.query(`delete from ${table} where id = $1`, [id])).rejects.toMatchObject({
        code: '23503',
      });
    },
  );
});
