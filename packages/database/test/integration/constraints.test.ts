import { randomUUID } from 'node:crypto';
import {
  CanonicalRemoteSchema,
  COMMAND_STATES,
  LIMITS,
  LocalRefSchema,
  RuntimeSessionSchema,
  SessionKindSchema,
  SlugSchema,
  TERMINAL_RUN_STATES,
  TurnOutcomeSchema,
} from '@crewboard/protocol';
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

const localRefs = [
  'my-repo',
  'ws-0a.b_c',
  'x'.repeat(128),
  'x'.repeat(129),
  '',
  '.hidden',
  '..',
  'a b',
  'a\n',
  'ñ',
  '/home/me/example',
  'C:\\Users\\me\\example',
  'C:/Users/me/example',
  'me/example',
];

/** Values for each optional field of a session. The protocol says which ones are valid. */
const metadataValues = {
  kind: [...SessionKindSchema.options, 'shell', '', 1, null],
  agentType: ['claude', 'x'.repeat(64), 'x'.repeat(65), '', 'a/b', 'me@example.test', 7, null],
  lastTurnOutcome: [...TurnOutcomeSchema.options, 'done', true, null],
  repositoryRef: [...localRefs, 1, null, ['my-repo'], { path: 'my-repo' }],
  workspaceRef: [...localRefs, 1, null, ['my-repo'], { path: 'my-repo' }],
  branch: [
    'main',
    'feat/a-b_c',
    'x'.repeat(255),
    'x'.repeat(256),
    '',
    'refs/heads/main',
    '/home/me/example',
    'C:/Users/me/example',
    'a\\b',
    'a b',
    'main\n',
    // Unicode spaces for JavaScript, except U+0085. PostgreSQL's \s depends on the locale.
    'a\u0085b',
    'a\u00a0b',
    'a\u2003b',
    'a\u3000b',
    'a\ufeffb',
    1,
    null,
    ['main'],
  ],
};

/**
 * Every value one character away from these, plus their length limits. An invalid neighbour shows
 * where a pattern ends, so a small difference between the CHECK and the protocol is noticed.
 */
const patterns = [
  {
    constraint: 'repositories_canonical_remote_check',
    schema: CanonicalRemoteSchema,
    values: [
      'github.com/example/example',
      'git.example.com/Team_a/repo.name',
      'a.b/c/.git',
      'a.b/c/x.git',
      'a.b/c/..',
      'a.b/c/d',
      `a.b/c/${'x'.repeat(249)}`,
      `a.b/c/${'x'.repeat(250)}`,
    ],
  },
  {
    constraint: 'organizations_slug_check',
    schema: SlugSchema,
    values: ['abc', 'my-team-2', 'x'.repeat(48), 'x'.repeat(49)],
  },
];

const CHARACTERS = [
  ...' \t\n\r\\/:@.-_~!?#%&=+$^*(){}[]|\'"<>,;`azAZ09',
  ...'\u007f\u0085\u00a0\u0131\u017f\u212a\u2028\ufeffñé１',
];

const neighbours = (value: string) =>
  // The long ones only test the limit.
  value.length > 100
    ? [value]
    : [...value, ''].flatMap((_, i) => [
        value,
        value.slice(0, i) + value.slice(i + 1),
        ...CHARACTERS.flatMap((c) => [
          value.slice(0, i) + c + value.slice(i),
          value.slice(0, i) + c + value.slice(i + 1),
        ]),
      ]);

/** Fields of a session stored in columns of their own. */
const SESSION_COLUMNS = ['externalId', 'state', 'observedAt'];

/**
 * For every constraint, a valid row of organization A changed so that it breaks only that one.
 * B is another organization. A test below compares these names with the database catalog.
 */
const violations: Record<string, Violation> = {
  users_email_key: ['users', (a) => ({ email: a.email })],
  users_email_check: ['users', () => ({ email: 'Someone@example.test' })],
  auth_sessions_user_fkey: ['auth_sessions', () => ({ user_id: missing })],
  auth_sessions_token_key: ['auth_sessions', (a) => ({ token: a.sessionToken })],

  auth_accounts_user_fkey: ['auth_accounts', () => ({ user_id: missing })],
  auth_accounts_provider_key: ['auth_accounts', (a) => ({ account_id: a.user })],
  auth_accounts_oauth_check: ['auth_accounts', () => ({ access_token: 'third-party-token' })],

  organizations_name_check: ['organizations', () => ({ name: '  ' })],
  organizations_slug_key: ['organizations', (a) => ({ slug: a.slug })],
  organizations_slug_check: ['organizations', () => ({ slug: 'My team' })],

  organization_members_pkey: ['organization_members', (a) => ({ user_id: a.user })],
  organization_members_org_fkey: ['organization_members', () => ({ org_id: missing })],
  organization_members_user_fkey: ['organization_members', () => ({ user_id: missing })],
  organization_members_role_check: ['organization_members', () => ({ role: 'superadmin' })],

  invitations_org_fkey: ['invitations', () => ({ org_id: missing })],
  invitations_token_hash_key: ['invitations', (_, b) => ({ token_hash: b.tokenHash })],
  invitations_token_hash_check: ['invitations', () => ({ token_hash: 'plain-token' })],
  invitations_role_check: ['invitations', () => ({ role: 'superadmin' })],
  invitations_invited_by_fkey: ['invitations', () => ({ invited_by: missing })],
  invitations_accepted_by_fkey: [
    'invitations',
    () => ({ accepted_at: new Date(), accepted_by: missing }),
  ],
  invitations_accepted_check: ['invitations', () => ({ accepted_at: new Date() })],
  invitations_accepted_or_revoked_check: [
    'invitations',
    (a) => ({ accepted_at: new Date(), accepted_by: a.user, revoked_at: new Date() }),
  ],
  invitations_one_pending_per_email_key: [
    'invitations',
    (a) => ({ email: a.invitedEmail.toUpperCase() }),
  ],

  projects_org_fkey: ['projects', () => ({ org_id: missing })],
  projects_name_check: ['projects', () => ({ name: '' })],
  projects_version_check: ['projects', () => ({ version: 0 })],

  repositories_project_fkey: ['repositories', (_, b) => ({ project_id: b.project })],
  repositories_canonical_remote_check: [
    'repositories',
    () => ({ canonical_remote: 'https://user:token@github.com/example/example' }),
  ],
  repositories_remote_key: ['repositories', (a) => ({ canonical_remote: a.remote })],

  board_columns_project_fkey: ['board_columns', (_, b) => ({ project_id: b.project })],
  board_columns_name_check: ['board_columns', () => ({ name: '' })],
  board_columns_kind_check: ['board_columns', () => ({ kind: 'todo' })],

  tasks_column_fkey: ['tasks', (_, b) => ({ project_id: b.project, column_id: b.column })],
  tasks_assignee_fkey: ['tasks', (_, b) => ({ assignee_user_id: b.user })],
  tasks_title_check: ['tasks', () => ({ title: ' ' })],
  tasks_priority_check: ['tasks', () => ({ priority: 'asap' })],
  tasks_version_check: ['tasks', () => ({ version: 0 })],
  tasks_reviewed_by_fkey: [
    'tasks',
    () => ({ review_decision: 'accepted', reviewed_by: missing, reviewed_at: new Date() }),
  ],
  tasks_review_decision_check: [
    'tasks',
    (a) => ({ review_decision: 'approved', reviewed_by: a.user, reviewed_at: new Date() }),
  ],
  tasks_review_check: ['tasks', (a) => ({ review_decision: 'accepted', reviewed_by: a.user })],

  task_comments_task_fkey: ['task_comments', (_, b) => ({ task_id: b.task })],
  task_comments_author_fkey: ['task_comments', () => ({ author_user_id: missing })],
  task_comments_body_check: ['task_comments', () => ({ body: '' })],

  hosts_org_fkey: ['hosts', () => ({ org_id: missing })],
  hosts_owner_fkey: ['hosts', () => ({ owner_user_id: missing })],
  hosts_os_check: ['hosts', () => ({ os: 'win32' })],
  hosts_mode_check: ['hosts', () => ({ mode: 'admin' })],
  hosts_control_check: ['hosts', () => ({ control: '{}' })],

  host_control_grants_pkey: ['host_control_grants', () => ({ repository_ref: 'my-repo' })],
  host_control_grants_host_fkey: ['host_control_grants', (_, b) => ({ host_id: b.host })],
  // A member, but of another organization.
  host_control_grants_member_fkey: ['host_control_grants', (_, b) => ({ user_id: b.user })],
  host_control_grants_repository_ref_check: [
    'host_control_grants',
    () => ({ repository_ref: '/home/me/example' }),
  ],
  host_control_grants_allowed_check: ['host_control_grants', () => ({ allowed: ['shell'] })],

  pairing_codes_pkey: ['pairing_codes', (a) => ({ user_id: a.colleague })],
  // A member, but of another organization.
  pairing_codes_member_fkey: ['pairing_codes', (_, b) => ({ user_id: b.user })],
  pairing_codes_code_hash_key: ['pairing_codes', (_, b) => ({ code_hash: b.codeHash })],
  pairing_codes_code_hash_check: ['pairing_codes', () => ({ code_hash: 'ABCD-EFGH' })],

  host_credentials_host_fkey: ['host_credentials', (_, b) => ({ host_id: b.host })],
  host_credentials_token_hash_check: ['host_credentials', () => ({ token_hash: 'plain-token' })],
  host_credentials_token_hash_key: ['host_credentials', (_, b) => ({ token_hash: b.tokenHash })],

  host_repo_bindings_host_fkey: ['host_repo_bindings', (_, b) => ({ host_id: b.host })],
  host_repo_bindings_repository_fkey: [
    'host_repo_bindings',
    (_, b) => ({ repository_id: b.spareRepository }),
  ],
  host_repo_bindings_external_repo_ref_check: [
    'host_repo_bindings',
    () => ({ external_repo_ref: '/home/me/example' }),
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
  agent_sessions_task_fkey: ['agent_sessions', (_, b) => ({ task_id: b.spareTask })],
  agent_sessions_task_key: ['agent_sessions', (a) => ({ task_id: a.task })],
  agent_sessions_external_key: [
    'agent_sessions',
    (a) => ({ external_session_id: a.externalSession }),
  ],
  agent_sessions_runtime_state_check: ['agent_sessions', () => ({ runtime_state: 'blocked' })],
  agent_sessions_last_sequence_check: ['agent_sessions', () => ({ last_sequence: 0 })],
  agent_sessions_metadata_check: ['agent_sessions', () => ({ metadata: '[]' })],
  agent_sessions_metadata_fields_check: [
    'agent_sessions',
    () => ({ metadata: { cwd: '/home/me/example' } }),
  ],

  runs_task_fkey: ['runs', (_, b) => ({ task_id: b.spareTask })],
  runs_host_fkey: ['runs', (_, b) => ({ host_id: b.host })],
  runs_agent_session_fkey: ['runs', (_, b) => ({ agent_session_id: b.session })],
  runs_requested_by_fkey: ['runs', () => ({ requested_by: missing })],
  runs_attempt_key: ['runs', (a) => ({ task_id: a.task, attempt: 1, state: 'FAILED' })],
  runs_one_active_per_task_key: ['runs', (a) => ({ task_id: a.task, attempt: 2 })],
  runs_state_check: ['runs', () => ({ state: 'queued' })],
  runs_attempt_check: ['runs', () => ({ attempt: 0 })],
  runs_adapter_fkey: ['runs', () => ({ adapter_type: 'other' })],
  runs_repository_ref_check: ['runs', () => ({ repository_ref: '/home/me/example' })],
  runs_agent_type_check: ['runs', () => ({ agent_type: 'a/b' })],
  runs_one_active_per_session_key: ['runs', (a) => ({ agent_session_id: a.session })],

  commands_run_fkey: ['commands', (_, b) => ({ run_id: b.run })],
  commands_requested_by_fkey: ['commands', () => ({ requested_by: missing })],
  commands_one_launch_per_run_key: ['commands', () => ({ kind: 'launch_agent' })],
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
  review_refs_kind_check: ['review_refs', () => ({ kind: 'tag' })],
  review_refs_value_check: [
    'review_refs',
    () => ({ value: 'https://github.com/example/example/pull/2' }),
  ],
  review_refs_pr_state_check: [
    'review_refs',
    () => ({ pr_state: 'draft', pr_updated_at: new Date() }),
  ],
  review_refs_pr_check: ['review_refs', () => ({ pr_state: 'open' })],
  review_refs_value_key: ['review_refs', () => ({ value: '1' })],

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

  /** Whether the row is accepted. Fails if anything but that constraint rejects it. */
  async function accepts(constraint: string, table: TableName, overrides: Row): Promise<boolean> {
    await client.query('savepoint attempt');
    try {
      await add(table, overrides);
      return true;
    } catch (error) {
      expect(error).toMatchObject({ constraint });
      return false;
    } finally {
      await client.query('rollback to savepoint attempt');
    }
  }

  it.each([
    'github.com/example/example',
    'github.com/Example/.github',
    'git.example.com/team_a/repo.name',
  ])('accepts the remote %j', async (canonical_remote) => {
    await add('repositories', { canonical_remote });
  });

  it.each([
    '',
    'https://github.com/example/example',
    'https://user:token@github.com/example/example',
    'user:token@github.com/example/example',
    'token@github.com/example/example',
    'git@github.com:example/example',
    'github.com/example/token@example',
    '/home/me/example',
    'home/me/example',
    './me/example',
    '../me/example',
    'C:\\Users\\me\\example',
    'C:/Users/example',
    '\\\\server\\share\\example',
    'github.com\\example\\example',
    'github.com/example',
    'github.com/example/example/',
    'github.com/example/example/tree',
    'github.com/example/..',
    'github.com/../example',
    'github.com/example/a b',
    'github.com/example/example\n',
    'github.com/example/example?token=x',
    // Other spellings of the same repository would get around repositories_remote_key.
    'GitHub.com/example/example',
    'github.com/example/example.git',
    `github.com/example/${'x'.repeat(300)}`,
  ])('rejects the remote %j', async (canonical_remote) => {
    await expect(add('repositories', { canonical_remote })).rejects.toMatchObject({
      constraint: 'repositories_canonical_remote_check',
    });
  });

  it('limits the value of a reference according to its kind', async () => {
    const check = (kind: string, value: string) =>
      accepts('review_refs_value_check', 'review_refs', { kind, value });
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const valid = {
      commit: [sha],
      pull_request: ['7', '999999999'],
      branch: ['feat/x', 'ñ'.repeat(LIMITS.referenceBranch)],
    };
    const invalid = {
      commit: ['', sha.slice(1), `${sha}0`, `${sha}\n`, sha.toUpperCase(), '7'],
      pull_request: ['', '0', '07', '-1', '1000000000', '7\n', '٧', sha],
      branch: ['', 'x'.repeat(LIMITS.referenceBranch + 1)],
    };
    for (const [kind, values] of Object.entries(valid)) {
      for (const value of values) expect(await check(kind, value), `${kind} ${value}`).toBe(true);
    }
    for (const [kind, values] of Object.entries(invalid)) {
      for (const value of values) expect(await check(kind, value), `${kind} ${value}`).toBe(false);
    }
  });

  it('only keeps a reported state with its date, and in a pull request', async () => {
    const reported = { pr_state: 'open', pr_updated_at: new Date() };
    const check = (row: Row) => accepts('review_refs_pr_check', 'review_refs', row);
    expect(await check(reported)).toBe(true);
    expect(await check({ ...reported, pr_state: null })).toBe(false);
    expect(await check({ ...reported, pr_updated_at: null })).toBe(false);
    expect(await check({ ...reported, kind: 'branch', value: 'main' })).toBe(false);
  });

  it.each(['invitations', 'host_credentials'] as const)(
    'accepts only a lowercase hexadecimal SHA-256 as token_hash in %s',
    async (table) => {
      const check = (token_hash: string) =>
        accepts(`${table}_token_hash_check`, table, { token_hash });
      const hash = '0123456789abcdef'.repeat(4);
      expect(await check(hash)).toBe(true);
      for (const value of [
        '',
        hash.slice(1),
        `${hash}0`,
        `${hash}\n`,
        hash.toUpperCase(),
        `g${hash.slice(1)}`,
        randomUUID(),
        // The same 32 bytes in base64url: the usual form of a token.
        Buffer.from(hash, 'hex').toString('base64url'),
      ]) {
        expect(await check(value), JSON.stringify(value)).toBe(false);
      }
    },
  );

  it('accepts the same repository references as the protocol', async () => {
    for (const external_repo_ref of localRefs) {
      expect(
        await accepts('host_repo_bindings_external_repo_ref_check', 'host_repo_bindings', {
          external_repo_ref,
        }),
        JSON.stringify(external_repo_ref),
      ).toBe(LocalRefSchema.safeParse(external_repo_ref).success);
    }
  });

  // Evaluates the CHECK as stored in the catalog: thousands of inserts would be too slow.
  it.each(patterns)(
    '$constraint accepts the same values as the protocol',
    async ({ constraint, schema, values }) => {
      const check = (await readConstraints(client)).find(({ name }) => name === constraint);
      const candidates = [...new Set(['', ...values.flatMap(neighbours)])];
      const { rows } = await client.query<{ value: string; accepted: boolean }>(
        `select ${check?.columns[0]} as value, ${check?.definition.replace(/^CHECK /, '')} as accepted
         from unnest($1::text[]) as candidate(${check?.columns[0]})`,
        [candidates],
      );
      expect(rows).toHaveLength(candidates.length);
      expect(new Set(rows.map(({ accepted }) => accepted))).toEqual(new Set([true, false]));
      expect(
        rows.filter(({ value, accepted }) => accepted !== schema.safeParse(value).success),
      ).toEqual([]);
    },
  );

  const acceptsMetadata = (metadata: Row) =>
    accepts('agent_sessions_metadata_fields_check', 'agent_sessions', { metadata });

  it.each(Object.entries(metadataValues))(
    'accepts the same values as the protocol for the session field %s',
    async (field, values) => {
      const schema = RuntimeSessionSchema.shape[field as keyof typeof metadataValues];
      const results = values.map((value) => schema.safeParse(value).success);
      expect(new Set(results)).toEqual(new Set([true, false]));
      for (const [i, value] of values.entries()) {
        expect(await acceptsMetadata({ [field]: value }), JSON.stringify(value)).toBe(results[i]);
      }
    },
  );

  it('rejects a grant without actions or with an empty one', async () => {
    for (const allowed of [[], [null], ['launch_agent', null]]) {
      expect(
        await accepts('host_control_grants_allowed_check', 'host_control_grants', { allowed }),
      ).toBe(false);
    }
  });

  it('accepts only the session fields of the protocol', async () => {
    const fields = Object.keys(RuntimeSessionSchema.shape);
    expect(fields.sort()).toEqual([...Object.keys(metadataValues), ...SESSION_COLUMNS].sort());

    const session = {
      kind: 'terminal',
      agentType: 'claude',
      lastTurnOutcome: 'succeeded',
      repositoryRef: 'my-repo',
      workspaceRef: 'ws-1',
      branch: 'main',
    };
    expect(await acceptsMetadata({})).toBe(true);
    expect(await acceptsMetadata(session)).toBe(true);
    for (const key of [...SESSION_COLUMNS, 'title', 'cwd', 'env', 'Kind', '']) {
      expect(await acceptsMetadata({ ...session, [key]: 'main' }), key).toBe(false);
    }
  });

  it('allows several messages in a run, but no second launch even after the first ended', async () => {
    await add('commands');
    await add('commands');
    await client.query(
      `update commands set state = 'failed', lease_id = $1, lease_until = now()
       where run_id = $2 and kind = 'launch_agent'`,
      [randomUUID(), a.run],
    );
    await expect(add('commands', { kind: 'launch_agent' })).rejects.toMatchObject({
      constraint: 'commands_one_launch_per_run_key',
    });
  });

  it.each([
    'access_token',
    'refresh_token',
    'id_token',
    'scope',
    'access_token_expires_at',
    'refresh_token_expires_at',
  ])('stores no %s of a third party', async (column) => {
    const value = column.endsWith('_at') ? new Date() : 'x';
    await expect(add('auth_accounts', { [column]: value })).rejects.toMatchObject({
      constraint: 'auth_accounts_oauth_check',
    });
  });

  it('frees the email of an invitation once it is accepted or revoked, but not once expired', async () => {
    const email = a.invitedEmail;
    const update = (set: string) =>
      client.query(`update invitations set ${set} where org_id = $1 and email = $2`, [
        a.org,
        email,
      ]);
    await update(`expires_at = now() - interval '1 day'`);
    expect(await accepts('invitations_one_pending_per_email_key', 'invitations', { email })).toBe(
      false,
    );
    await update('revoked_at = now()');
    await add('invitations', { email, accepted_at: new Date(), accepted_by: a.outsider });
    await add('invitations', { email });
    // Another organization can always invite the same person.
    await add('invitations', { org_id: b.org, email });
  });

  // ADR-002: only the operator creates organizations, and the operator is not a user.
  it('records what the operator does without a user', async () => {
    await add('invitations', { role: 'owner', invited_by: null });
    await add('audit_entries', {
      action: 'organization.created',
      actor_kind: 'system',
      actor_id: null,
      subject_id: a.org,
    });
    await add('events', { actor_kind: 'system', actor_id: null });
    await expect(add('audit_entries', { actor_kind: 'system' })).rejects.toMatchObject({
      constraint: 'audit_entries_actor_check',
    });
  });

  it('keeps an invitation when its author or whoever accepted it leaves', async () => {
    await add('organization_members');
    await add('invitations', {
      invited_by: a.outsider,
      accepted_at: new Date(),
      accepted_by: a.outsider,
    });
    const { rowCount } = await client.query(
      'delete from organization_members where org_id = $1 and user_id = $2',
      [a.org, a.outsider],
    );
    expect(rowCount).toBe(1);
  });

  it('requires who requested a command', async () => {
    // 23502: not_null_violation.
    await expect(add('commands', { requested_by: null })).rejects.toMatchObject({
      code: '23502',
      column: 'requested_by',
    });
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
    await add('host_adapters', { host_id: host, adapter_type: 'mock' });
    await expect(
      add('runs', { host_id: host, agent_session_id: a.session, state: 'FAILED' }),
    ).rejects.toMatchObject({ constraint: 'runs_agent_session_fkey' });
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

  it('rejects removing a member who still has a pairing code', async () => {
    await expect(
      client.query('delete from organization_members where org_id = $1 and user_id = $2', [
        a.org,
        a.colleague,
      ]),
    ).rejects.toMatchObject({ constraint: 'pairing_codes_member_fkey' });
  });

  it('rejects removing a member who still has a grant', async () => {
    await client.query('delete from pairing_codes where user_id = $1', [a.colleague]);
    await expect(
      client.query('delete from organization_members where user_id = $1', [a.colleague]),
    ).rejects.toMatchObject({ constraint: 'host_control_grants_member_fkey' });
  });

  it('accepts a host that has not reported its mode', async () => {
    await add('hosts', { mode: null });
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
