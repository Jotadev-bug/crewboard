import { createHash, randomUUID } from 'node:crypto';
import type { ClientBase, Pool } from 'pg';

export type Queryable = Pick<ClientBase, 'query'> | Pick<Pool, 'query'>;
export type Row = Record<string, unknown>;

/** Hash of a new secret, as stored in the token_hash and code_hash columns. */
const tokenHash = () => createHash('sha256').update(randomUUID()).digest('hex');

const inOneHour = () => new Date(Date.now() + 3_600_000);

/** Table and column names come from the tests, never from input. */
export async function insert(db: Queryable, table: string, row: Row): Promise<string> {
  const columns = Object.keys(row);
  const { rows } = await (db as Pick<ClientBase, 'query'>).query(
    `insert into ${table} (${columns.join(', ')})
     values (${columns.map((_, i) => `$${i + 1}`).join(', ')}) returning *`,
    Object.values(row),
  );
  return (rows[0] as { id: string }).id;
}

export interface Org {
  org: string;
  /** Organization without an event cursor row. */
  bareOrg: string;
  /** Member of org. */
  user: string;
  email: string;
  /** Member of org with a pairing code. */
  colleague: string;
  /** Belongs to no organization. */
  outsider: string;
  slug: string;
  /** Session token of user. */
  sessionToken: string;
  /** Has a pending invitation. */
  invitedEmail: string;
  tokenHash: string;
  codeHash: string;
  project: string;
  repository: string;
  remote: string;
  /** Not bound to the host. */
  spareRepository: string;
  column: string;
  /** Has an active run, attempt 1. */
  task: string;
  /** Has no runs. */
  spareTask: string;
  /** Reports the adapter 'mock'. */
  host: string;
  /** Linked to task. */
  session: string;
  externalSession: string;
  /** Already has its launch_agent command. */
  run: string;
  idempotencyKey: string;
}

/** One new valid row per table, given a seeded organization. Tests break them one field at a time. */
export const validRow = {
  users: () => ({ email: `${randomUUID()}@example.test`, display_name: 'Test user' }),
  auth_sessions: (o: Org) => ({
    user_id: o.user,
    token: randomUUID(),
    expires_at: inOneHour(),
  }),
  auth_accounts: (o: Org) => ({
    user_id: o.outsider,
    provider_id: 'credential',
    account_id: o.outsider,
    password: 'salt:hash',
  }),
  auth_verifications: (o: Org) => ({
    identifier: randomUUID(),
    value: o.user,
    expires_at: inOneHour(),
  }),
  organizations: () => ({ name: 'Test organization', slug: `org-${randomUUID()}` }),
  organization_members: (o: Org) => ({ org_id: o.org, user_id: o.outsider, role: 'member' }),
  invitations: (o: Org) => ({
    org_id: o.org,
    email: `${randomUUID()}@example.test`,
    role: 'member',
    invited_by: o.user,
    token_hash: tokenHash(),
    expires_at: inOneHour(),
  }),
  projects: (o: Org) => ({ org_id: o.org, name: 'Test project' }),
  repositories: (o: Org) => ({
    org_id: o.org,
    project_id: o.project,
    canonical_remote: `github.com/example/${randomUUID()}`,
  }),
  board_columns: (o: Org) => ({
    org_id: o.org,
    project_id: o.project,
    name: 'To do',
    kind: 'Todo',
    position: 1024,
  }),
  tasks: (o: Org) => ({
    org_id: o.org,
    project_id: o.project,
    column_id: o.column,
    title: 'Test task',
    position: 1024,
  }),
  task_comments: (o: Org) => ({
    org_id: o.org,
    task_id: o.task,
    author_user_id: o.user,
    body: 'Test comment',
  }),
  hosts: (o: Org) => ({
    org_id: o.org,
    owner_user_id: o.user,
    label: 'Test host',
    os: 'linux',
    connector_version: '0.0.0',
    mode: 'monitor',
  }),
  pairing_codes: (o: Org) => ({
    org_id: o.org,
    user_id: o.user,
    code_hash: tokenHash(),
    expires_at: inOneHour(),
  }),
  host_control_grants: (o: Org) => ({
    org_id: o.org,
    host_id: o.host,
    user_id: o.colleague,
    repository_ref: 'other-repo',
    allowed: ['launch_agent'],
  }),
  host_credentials: (o: Org) => ({
    org_id: o.org,
    host_id: o.host,
    token_hash: tokenHash(),
    expires_at: inOneHour(),
  }),
  host_repo_bindings: (o: Org) => ({
    org_id: o.org,
    host_id: o.host,
    repository_id: o.spareRepository,
    external_repo_ref: 'repo-test',
  }),
  host_adapters: (o: Org) => ({
    org_id: o.org,
    host_id: o.host,
    adapter_type: 'other',
    simulated: true,
    available: true,
    runtime_version: '1.0.0',
    version_tested: true,
    capabilities: { listSessions: true, launch: false, sendMessage: false, cancel: false },
    inventory_epoch: randomUUID(),
    inventory_sequence: 1,
    inventory_observed_at: new Date(),
    inventory_omissions: ['truncated'],
  }),
  agent_sessions: (o: Org) => ({
    org_id: o.org,
    host_id: o.host,
    adapter_type: 'mock',
    external_session_id: randomUUID(),
    runtime_state: 'idle',
    observed_at: new Date(),
    last_sequence: 1,
  }),
  runs: (o: Org) => ({
    org_id: o.org,
    task_id: o.spareTask,
    host_id: o.host,
    adapter_type: 'mock',
    repository_ref: 'my-repo',
    agent_type: 'claude',
    requested_by: o.user,
    attempt: 1,
  }),
  commands: (o: Org) => ({
    org_id: o.org,
    host_id: o.host,
    run_id: o.run,
    requested_by: o.user,
    kind: 'send_message',
    payload: {},
    idempotency_key: randomUUID(),
    expires_at: inOneHour(),
  }),
  review_refs: (o: Org) => ({
    org_id: o.org,
    task_id: o.task,
    repository_id: o.repository,
    provider: 'github',
    external_number: 2,
    url: 'https://github.com/example/example/pull/2',
    review_state: 'open',
  }),
  org_event_cursors: (o: Org) => ({ org_id: o.bareOrg }),
  events: (o: Org) => ({
    org_id: o.org,
    cursor: 2,
    schema_version: 1,
    type: 'task.updated',
    resource_id: o.task,
    actor_kind: 'user',
    actor_id: o.user,
    payload: {},
  }),
  audit_entries: (o: Org) => ({
    org_id: o.org,
    action: 'host.revoked',
    actor_kind: 'user',
    actor_id: o.user,
    subject_id: o.host,
    outcome: 'succeeded',
  }),
} satisfies Record<string, (o: Org) => Row>;

export type TableName = keyof typeof validRow;

/** An organization with at least one row in every table and one event, at cursor 1. */
export async function seedOrg(db: Queryable): Promise<Org> {
  const o = {
    email: `${randomUUID()}@example.test`,
    slug: `org-${randomUUID()}`,
    sessionToken: randomUUID(),
    invitedEmail: `${randomUUID()}@example.test`,
    tokenHash: tokenHash(),
    codeHash: tokenHash(),
    remote: `github.com/example/${randomUUID()}`,
    externalSession: randomUUID(),
    idempotencyKey: randomUUID(),
  } as Org;
  const add = (table: TableName, overrides: Row = {}) =>
    insert(db, table, { ...validRow[table](o), ...overrides });

  o.user = await add('users', { email: o.email });
  o.colleague = await add('users');
  o.outsider = await add('users');
  await add('auth_sessions', { token: o.sessionToken });
  await add('auth_accounts', { user_id: o.user, account_id: o.user });
  await add('auth_verifications');
  o.org = await add('organizations', { slug: o.slug });
  o.bareOrg = await add('organizations');
  await add('organization_members', { user_id: o.user, role: 'owner' });
  await add('organization_members', { user_id: o.colleague });
  await add('invitations', { email: o.invitedEmail, token_hash: o.tokenHash });
  o.project = await add('projects');
  o.repository = await add('repositories', { canonical_remote: o.remote });
  o.spareRepository = await add('repositories');
  o.column = await add('board_columns');
  o.task = await add('tasks');
  o.spareTask = await add('tasks', { position: 2048 });
  await add('task_comments');
  o.host = await add('hosts');
  await add('pairing_codes', { user_id: o.colleague, code_hash: o.codeHash });
  await add('host_control_grants', { repository_ref: 'my-repo' });
  await add('host_credentials', { token_hash: o.tokenHash });
  await add('host_repo_bindings', { repository_id: o.repository });
  await add('host_adapters', { adapter_type: 'mock' });
  o.session = await add('agent_sessions', {
    external_session_id: o.externalSession,
    task_id: o.task,
  });
  o.run = await add('runs', { task_id: o.task, agent_session_id: o.session });
  await add('commands', { kind: 'launch_agent', idempotency_key: o.idempotencyKey });
  await add('review_refs', { external_number: 1 });
  await add('org_event_cursors', { org_id: o.org, last_cursor: 1 });
  await add('events', { cursor: 1 });
  await add('audit_entries');
  return o;
}
