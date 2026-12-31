import {
  type AdapterCapabilities,
  AdapterUnavailableReasonSchema,
  type CommandKind,
  CommandKindSchema,
  COMMAND_STATES,
  HostModeSchema,
  HostOsSchema,
  InventoryOmissionSchema,
  LIMITS,
  MEMBER_ROLES,
  PULL_REQUEST_STATES,
  REVIEW_DECISIONS,
  RUN_STATES,
  type RepositoryControl,
  type RuntimeSession,
  RUNTIME_STATES,
  SessionKindSchema,
  TASK_PRIORITIES,
  TASK_REFERENCE_KINDS,
  TASK_STATES,
  TurnOutcomeSchema,
} from '@crewboard/protocol';
import { type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { ACTIVE_RUN_STATES, ACTOR_KINDS, PENDING_COMMAND_STATES } from './states.js';

// Model rules (PROJECT.md §6.3):
// - Every business table has a NOT NULL org_id, and foreign keys between them include it.
// - A foreign key already implied by another one is not repeated. For example, a task reaches its
//   project and organization through its column.
// - users and the auth_ tables are global: they describe a person, not an organization. References
//   to users cannot include org_id. Only the assignee must be a current member; authors,
//   requesters, inviters and host owners must outlive the membership.
// - No ON DELETE action: deleting a row that still has history fails.
// - Closed sets are text + CHECK instead of enum types, which cannot drop values.

const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);
const orgId = () => uuid('org_id').notNull();
const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();
const updatedAt = () => timestamptz('updated_at').notNull().defaultNow();

// Drizzle wants a non-empty tuple; Zod types the options of an enum as an array.
const optionsOf = <T extends string>(schema: { options: T[] }) => schema.options as [T, ...T[]];

const COMMAND_KINDS = optionsOf(CommandKindSchema);
const HOST_MODES = optionsOf(HostModeSchema);
const HOST_SYSTEMS = optionsOf(HostOsSchema);
const INVENTORY_OMISSIONS = optionsOf(InventoryOmissionSchema);
const SESSION_KINDS = optionsOf(SessionKindSchema);
const TURN_OUTCOMES = optionsOf(TurnOutcomeSchema);
const UNAVAILABLE_REASONS = optionsOf(AdapterUnavailableReasonSchema);

// Copies of the patterns in protocol, checked against it by the integration tests.
const LOCAL_REF = '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$';
const AGENT_TYPE = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$';
// JavaScript's \s, character by character: PostgreSQL's depends on the locale.
const BRANCH_NAME = String.raw`^(?!refs/)(?!/)[^\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\\:]{1,255}$`;

/**
 * host/owner/repo, with a dot in the host so that a relative path does not pass for one. It does
 * not guarantee a single spelling: owner and repo keep their case, and .GIT passes. The API
 * normalizes them, because the rules depend on the provider.
 */
const CANONICAL_REMOTE = String.raw`^[a-z0-9-]+(\.[a-z0-9-]+)+/[A-Za-z0-9][A-Za-z0-9._-]*/(?!\.{1,2}$)[A-Za-z0-9._-]+(?<!\.git)$`;

const SHA256_HEX = '^[0-9a-f]{64}$';

const COMMIT_SHA = '^[0-9a-f]{40}$';

const PULL_REQUEST_NUMBER = '^[1-9][0-9]{0,8}$';

/** Same rule as SlugSchema, which also limits the length. */
const SLUG = '^[a-z0-9]+(-[a-z0-9]+)*$';

// Only for constants of this repository: the values go into the DDL unescaped.
const literals = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

const oneOf = (column: AnyPgColumn, values: readonly string[]) =>
  sql`${column} in (${literals(values)})`;

// Like literals, only for constants. PostgreSQL's $ does not match before a final line break.
const matches = (value: AnyPgColumn | SQL, pattern: string) =>
  sql`${value} ~ ${sql.raw(`'${pattern}'`)}`;

const notBlank = (column: AnyPgColumn) => sql`btrim(${column}) <> ''`;

const isObject = (column: AnyPgColumn) => sql`jsonb_typeof(${column}) = 'object'`;

type SessionMetadata = Partial<
  Pick<
    RuntimeSession,
    'kind' | 'agentType' | 'lastTurnOutcome' | 'repositoryRef' | 'workspaceRef' | 'branch'
  >
>;

/**
 * Only the keys of SessionMetadata, with the values the protocol allows. A missing key makes its
 * condition null, which a CHECK accepts; a JSON null is not text and is rejected.
 */
const isSessionMetadata = (column: AnyPgColumn) => {
  const field = (key: keyof SessionMetadata) => sql`${column}->>${literals([key])}`;
  const rules: Record<keyof SessionMetadata, SQL> = {
    kind: sql`${field('kind')} in (${literals(SESSION_KINDS)})`,
    agentType: matches(field('agentType'), AGENT_TYPE),
    lastTurnOutcome: sql`${field('lastTurnOutcome')} in (${literals(TURN_OUTCOMES)})`,
    repositoryRef: matches(field('repositoryRef'), LOCAL_REF),
    workspaceRef: matches(field('workspaceRef'), LOCAL_REF),
    branch: matches(field('branch'), BRANCH_NAME),
  };
  const conditions = [
    sql`${column} - array[${literals(Object.keys(rules))}] = '{}'`,
    // strict: the default mode would look inside arrays.
    sql`not jsonb_path_exists(${column}, 'strict $.* ? (@.type() != "string")')`,
    ...Object.values(rules),
  ];
  // Anything but an object belongs to agent_sessions_metadata_check, and would fail here with an
  // error instead of a violation.
  return sql`case when ${isObject(column)} then ${sql.join(conditions, sql` and `)} end`;
};

const actorMatchesKind = (kind: AnyPgColumn, actor: AnyPgColumn) =>
  sql`(${kind} = 'system') = (${actor} is null)`;

// --- Identity and membership ---

// Better Auth reads and writes users and the auth_ tables (ADR-002). It looks up every column by its
// property name here and fails if one is missing, so do not rename or remove any.

export const users = pgTable(
  'users',
  {
    id: id(),
    /** Always lowercase: Better Auth looks it up as `email = <lowercase>`, without lower(). */
    email: text('email').notNull(),
    /** Always false in the MVP: the email is a label and authorizes nothing. */
    emailVerified: boolean('email_verified').notNull().default(false),
    displayName: text('display_name').notNull(),
    /** Required by Better Auth, not used. */
    image: text('image'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('users_email_key').on(t.email),
    check('users_email_check', sql`${t.email} = lower(${t.email})`),
  ],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: id(),
    userId: uuid('user_id').notNull(),
    /** In plain text, but useless without the signature that the cookie adds with AUTH_SECRET. */
    token: text('token').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    /** The API also ends a session 30 days after this. */
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
  },
  (t) => [
    foreignKey({
      name: 'auth_sessions_user_fkey',
      columns: [t.userId],
      foreignColumns: [users.id],
    }),
    unique('auth_sessions_token_key').on(t.token),
    index('auth_sessions_user_idx').on(t.userId),
    index('auth_sessions_expires_idx').on(t.expiresAt),
  ],
);

export const authAccounts = pgTable(
  'auth_accounts',
  {
    id: id(),
    userId: uuid('user_id').notNull(),
    providerId: text('provider_id').notNull(),
    accountId: text('account_id').notNull(),
    /** Hash made by Better Auth. Null after the operator resets it: nobody can sign in with it. */
    password: text('password'),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    scope: text('scope'),
    accessTokenExpiresAt: timestamptz('access_token_expires_at'),
    refreshTokenExpiresAt: timestamptz('refresh_token_expires_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'auth_accounts_user_fkey',
      columns: [t.userId],
      foreignColumns: [users.id],
    }),
    unique('auth_accounts_provider_key').on(t.providerId, t.accountId),
    index('auth_accounts_user_idx').on(t.userId),
    // No third-party tokens are stored until another ADR decides how.
    check(
      'auth_accounts_oauth_check',
      sql`num_nonnulls(${t.accessToken}, ${t.refreshToken}, ${t.idToken}, ${t.scope}, ${t.accessTokenExpiresAt}, ${t.refreshTokenExpiresAt}) = 0`,
    ),
  ],
);

/** Only password reset links in the MVP: `identifier` holds the hashed token, `value` the user id. */
export const authVerifications = pgTable(
  'auth_verifications',
  {
    id: id(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('auth_verifications_identifier_idx').on(t.identifier),
    index('auth_verifications_expires_idx').on(t.expiresAt),
  ],
);

export const organizations = pgTable(
  'organizations',
  {
    id: id(),
    name: text('name').notNull(),
    /** Only for web URLs. The API always uses the id. */
    slug: text('slug').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('organizations_slug_key').on(t.slug),
    check('organizations_name_check', notBlank(t.name)),
    check(
      'organizations_slug_check',
      sql`${matches(t.slug, SLUG)} and char_length(${t.slug}) between 3 and 48`,
    ),
  ],
);

export const organizationMembers = pgTable(
  'organization_members',
  {
    orgId: orgId(),
    userId: uuid('user_id').notNull(),
    role: text('role', { enum: MEMBER_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'organization_members_pkey', columns: [t.orgId, t.userId] }),
    foreignKey({
      name: 'organization_members_org_fkey',
      columns: [t.orgId],
      foreignColumns: [organizations.id],
    }),
    foreignKey({
      name: 'organization_members_user_fkey',
      columns: [t.userId],
      foreignColumns: [users.id],
    }),
    index('organization_members_user_idx').on(t.userId),
    check('organization_members_role_check', oneOf(t.role, MEMBER_ROLES)),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    orgId: orgId(),
    email: text('email').notNull(),
    role: text('role', { enum: MEMBER_ROLES }).notNull(),
    /** SHA-256 of the token in lowercase hexadecimal, never the token. */
    tokenHash: text('token_hash').notNull(),
    /** Null when the operator created it from the command line. */
    invitedBy: uuid('invited_by'),
    createdAt: createdAt(),
    expiresAt: timestamptz('expires_at').notNull(),
    acceptedAt: timestamptz('accepted_at'),
    acceptedBy: uuid('accepted_by'),
    revokedAt: timestamptz('revoked_at'),
  },
  (t) => [
    foreignKey({
      name: 'invitations_org_fkey',
      columns: [t.orgId],
      foreignColumns: [organizations.id],
    }),
    foreignKey({
      name: 'invitations_invited_by_fkey',
      columns: [t.invitedBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'invitations_accepted_by_fkey',
      columns: [t.acceptedBy],
      foreignColumns: [users.id],
    }),
    // Global: the token is looked up before the organization is known.
    unique('invitations_token_hash_key').on(t.tokenHash),
    check('invitations_token_hash_check', matches(t.tokenHash, SHA256_HEX)),
    // An expired one still counts until it is revoked: an index cannot use now().
    uniqueIndex('invitations_one_pending_per_email_key')
      .on(t.orgId, sql`lower(${t.email})`)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
    index('invitations_org_idx').on(t.orgId),
    index('invitations_invited_by_idx').on(t.invitedBy),
    index('invitations_accepted_by_idx').on(t.acceptedBy),
    check('invitations_role_check', oneOf(t.role, MEMBER_ROLES)),
    check('invitations_accepted_check', sql`(${t.acceptedAt} is null) = (${t.acceptedBy} is null)`),
    check(
      'invitations_accepted_or_revoked_check',
      sql`${t.acceptedAt} is null or ${t.revokedAt} is null`,
    ),
  ],
);

// --- Board ---

export const projects = pgTable(
  'projects',
  {
    id: id(),
    orgId: orgId(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** Compare-and-swap, like the one of a task. Covers the project and its columns. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    archivedAt: timestamptz('archived_at'),
  },
  (t) => [
    foreignKey({
      name: 'projects_org_fkey',
      columns: [t.orgId],
      foreignColumns: [organizations.id],
    }),
    unique('projects_org_id_key').on(t.orgId, t.id),
    check('projects_name_check', notBlank(t.name)),
    check('projects_version_check', sql`${t.version} > 0`),
  ],
);

export const repositories = pgTable(
  'repositories',
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid('project_id').notNull(),
    /** host/owner/repo, such as github.com/example/example. Never a path on disk (§12.1). */
    canonicalRemote: text('canonical_remote').notNull(),
    defaultBranch: text('default_branch'),
  },
  (t) => [
    foreignKey({
      name: 'repositories_project_fkey',
      columns: [t.orgId, t.projectId],
      foreignColumns: [projects.orgId, projects.id],
    }),
    unique('repositories_org_id_key').on(t.orgId, t.id),
    unique('repositories_remote_key').on(t.orgId, t.projectId, t.canonicalRemote),
    check(
      'repositories_canonical_remote_check',
      sql`${matches(t.canonicalRemote, CANONICAL_REMOTE)} and char_length(${t.canonicalRemote}) <= 255`,
    ),
  ],
);

export const boardColumns = pgTable(
  'board_columns',
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    /** The state (§10.1) of every task in this column. */
    kind: text('kind', { enum: TASK_STATES }).notNull(),
    position: integer('position').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'board_columns_project_fkey',
      columns: [t.orgId, t.projectId],
      foreignColumns: [projects.orgId, projects.id],
    }),
    unique('board_columns_org_project_id_key').on(t.orgId, t.projectId, t.id),
    check('board_columns_name_check', notBlank(t.name)),
    check('board_columns_kind_check', oneOf(t.kind, TASK_STATES)),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid('project_id').notNull(),
    /** Also gives the task its state: there is no second copy that could disagree. */
    columnId: uuid('column_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    priority: text('priority', { enum: TASK_PRIORITIES }).notNull().default('medium'),
    /** Spaced integers (§6.4). Not unique: ties are broken by id. */
    position: integer('position').notNull(),
    assigneeUserId: uuid('assignee_user_id'),
    /** Compare-and-swap: update WHERE version = expected, SET version = version + 1. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: timestamptz('archived_at'),
    /** The last time a person moved it out of InReview (ADR-012). Earlier ones are not kept. */
    reviewDecision: text('review_decision', { enum: REVIEW_DECISIONS }),
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: timestamptz('reviewed_at'),
  },
  (t) => [
    foreignKey({
      name: 'tasks_column_fkey',
      columns: [t.orgId, t.projectId, t.columnId],
      foreignColumns: [boardColumns.orgId, boardColumns.projectId, boardColumns.id],
    }),
    // Removing a member fails until their tasks are reassigned, so each change gets its own
    // version bump and event.
    foreignKey({
      name: 'tasks_assignee_fkey',
      columns: [t.orgId, t.assigneeUserId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }),
    foreignKey({
      name: 'tasks_reviewed_by_fkey',
      columns: [t.reviewedBy],
      foreignColumns: [users.id],
    }),
    unique('tasks_org_id_key').on(t.orgId, t.id),
    index('tasks_board_idx').on(t.orgId, t.projectId, t.columnId, t.position),
    index('tasks_assignee_idx').on(t.orgId, t.assigneeUserId),
    check('tasks_title_check', notBlank(t.title)),
    check('tasks_priority_check', oneOf(t.priority, TASK_PRIORITIES)),
    check('tasks_version_check', sql`${t.version} > 0`),
    check('tasks_review_decision_check', oneOf(t.reviewDecision, REVIEW_DECISIONS)),
    check(
      'tasks_review_check',
      sql`num_nulls(${t.reviewDecision}, ${t.reviewedBy}, ${t.reviewedAt}) in (0, 3)`,
    ),
  ],
);

export const taskComments = pgTable(
  'task_comments',
  {
    id: id(),
    orgId: orgId(),
    taskId: uuid('task_id').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'task_comments_task_fkey',
      columns: [t.orgId, t.taskId],
      foreignColumns: [tasks.orgId, tasks.id],
    }),
    foreignKey({
      name: 'task_comments_author_fkey',
      columns: [t.authorUserId],
      foreignColumns: [users.id],
    }),
    index('task_comments_task_idx').on(t.orgId, t.taskId, t.createdAt),
    check('task_comments_body_check', notBlank(t.body)),
  ],
);

// --- Hosts and observed sessions ---

/** Hosts are revoked, never deleted (§6.3). */
export const hosts = pgTable(
  'hosts',
  {
    id: id(),
    orgId: orgId(),
    ownerUserId: uuid('owner_user_id').notNull(),
    label: text('label').notNull(),
    os: text('os', { enum: HOST_SYSTEMS }).notNull(),
    connectorVersion: text('connector_version').notNull(),
    /** As last reported by the connector, only to display it. Null until the first heartbeat. */
    mode: text('mode', { enum: HOST_MODES }),
    /** Where the connector accepts orders, as it last reported. A copy: the connector decides. */
    control: jsonb('control')
      .$type<RepositoryControl[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    /** Null until the first heartbeat. Offline is derived from it, not stored. */
    lastSeenAt: timestamptz('last_seen_at'),
    revokedAt: timestamptz('revoked_at'),
  },
  (t) => [
    foreignKey({
      name: 'hosts_org_fkey',
      columns: [t.orgId],
      foreignColumns: [organizations.id],
    }),
    foreignKey({
      name: 'hosts_owner_fkey',
      columns: [t.ownerUserId],
      foreignColumns: [users.id],
    }),
    unique('hosts_org_id_key').on(t.orgId, t.id),
    index('hosts_owner_idx').on(t.ownerUserId),
    index('hosts_last_seen_idx').on(t.orgId, t.lastSeenAt),
    check('hosts_os_check', oneOf(t.os, HOST_SYSTEMS)),
    check('hosts_mode_check', oneOf(t.mode, HOST_MODES)),
    check('hosts_control_check', sql`jsonb_typeof(${t.control}) = 'array'`),
  ],
);

/**
 * What the owner of a host lets another member request there (ADR-006). Never more than the local
 * policy. Taking one away deletes it: the history is in the audit.
 */
export const hostControlGrants = pgTable(
  'host_control_grants',
  {
    orgId: orgId(),
    hostId: uuid('host_id').notNull(),
    userId: uuid('user_id').notNull(),
    /** LocalRefSchema: the name that the owner gave to the repository in that machine. */
    repositoryRef: text('repository_ref').notNull(),
    allowed: text('allowed', { enum: COMMAND_KINDS }).array().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: 'host_control_grants_pkey',
      columns: [t.orgId, t.hostId, t.userId, t.repositoryRef],
    }),
    foreignKey({
      name: 'host_control_grants_host_fkey',
      columns: [t.orgId, t.hostId],
      foreignColumns: [hosts.orgId, hosts.id],
    }),
    // No cascade: removing a member without deleting their grants fails instead of leaving them.
    foreignKey({
      name: 'host_control_grants_member_fkey',
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }),
    index('host_control_grants_member_idx').on(t.orgId, t.userId),
    check('host_control_grants_repository_ref_check', matches(t.repositoryRef, LOCAL_REF)),
    check(
      'host_control_grants_allowed_check',
      sql`cardinality(${t.allowed}) > 0 and ${t.allowed} <@ array[${literals(COMMAND_KINDS)}]`,
    ),
  ],
);

/** At most one per membership: asking for another code replaces it (ADR-010). */
export const pairingCodes = pgTable(
  'pairing_codes',
  {
    orgId: orgId(),
    userId: uuid('user_id').notNull(),
    /** SHA-256 of the code in lowercase hexadecimal, never the code. */
    codeHash: text('code_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'pairing_codes_pkey', columns: [t.orgId, t.userId] }),
    // No cascade: removing a member without deleting their code fails instead of leaving it alive.
    foreignKey({
      name: 'pairing_codes_member_fkey',
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }),
    // Global: the code is looked up before the organization is known.
    unique('pairing_codes_code_hash_key').on(t.codeHash),
    check('pairing_codes_code_hash_check', matches(t.codeHash, SHA256_HEX)),
  ],
);

export const hostCredentials = pgTable(
  'host_credentials',
  {
    id: id(),
    orgId: orgId(),
    hostId: uuid('host_id').notNull(),
    /** SHA-256 of the token in lowercase hexadecimal, never the token. */
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz('expires_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
  },
  (t) => [
    foreignKey({
      name: 'host_credentials_host_fkey',
      columns: [t.orgId, t.hostId],
      foreignColumns: [hosts.orgId, hosts.id],
    }),
    // Global: the token decides the organization and the host, not the other way round.
    unique('host_credentials_token_hash_key').on(t.tokenHash),
    index('host_credentials_host_idx').on(t.orgId, t.hostId),
    check('host_credentials_token_hash_check', matches(t.tokenHash, SHA256_HEX)),
  ],
);

export const hostRepoBindings = pgTable(
  'host_repo_bindings',
  {
    id: id(),
    orgId: orgId(),
    hostId: uuid('host_id').notNull(),
    repositoryId: uuid('repository_id').notNull(),
    /** LocalRefSchema: a name that only the connector can resolve, never a path (§6.5). */
    externalRepoRef: text('external_repo_ref').notNull(),
    /** Null means not approved. */
    approvedAt: timestamptz('approved_at'),
  },
  (t) => [
    foreignKey({
      name: 'host_repo_bindings_host_fkey',
      columns: [t.orgId, t.hostId],
      foreignColumns: [hosts.orgId, hosts.id],
    }),
    foreignKey({
      name: 'host_repo_bindings_repository_fkey',
      columns: [t.orgId, t.repositoryId],
      foreignColumns: [repositories.orgId, repositories.id],
    }),
    unique('host_repo_bindings_repository_key').on(t.orgId, t.hostId, t.repositoryId),
    index('host_repo_bindings_repository_idx').on(t.orgId, t.repositoryId),
    check('host_repo_bindings_external_repo_ref_check', matches(t.externalRepoRef, LOCAL_REF)),
  ],
);

/**
 * What each adapter of a host last reported: its availability (heartbeat) and the position of its
 * last applied inventory. An unavailable adapter keeps its inventory: an error is not an empty list.
 */
export const hostAdapters = pgTable(
  'host_adapters',
  {
    orgId: orgId(),
    hostId: uuid('host_id').notNull(),
    adapterType: text('adapter_type').notNull(),
    /** True for the mock adapter. The UI must label it. */
    simulated: boolean('simulated').notNull(),
    available: boolean('available').notNull(),
    unavailableReason: text('unavailable_reason', {
      enum: UNAVAILABLE_REASONS,
    }),
    runtimeVersion: text('runtime_version'),
    versionTested: boolean('version_tested'),
    /** AdapterCapabilities, already reduced by the local policy. */
    capabilities: jsonb('capabilities').$type<AdapterCapabilities>(),
    /** The four inventory columns are null until the first inventory. */
    inventoryEpoch: uuid('inventory_epoch'),
    inventorySequence: bigint('inventory_sequence', { mode: 'number' }),
    inventoryObservedAt: timestamptz('inventory_observed_at'),
    /** Empty means complete. Otherwise nothing can be concluded about a missing session. */
    inventoryOmissions: text('inventory_omissions', {
      enum: INVENTORY_OMISSIONS,
    }).array(),
  },
  (t) => [
    primaryKey({ name: 'host_adapters_pkey', columns: [t.orgId, t.hostId, t.adapterType] }),
    foreignKey({
      name: 'host_adapters_host_fkey',
      columns: [t.orgId, t.hostId],
      foreignColumns: [hosts.orgId, hosts.id],
    }),
    check(
      'host_adapters_unavailable_reason_check',
      oneOf(t.unavailableReason, UNAVAILABLE_REASONS),
    ),
    // Same two shapes as AdapterAvailabilitySchema.
    check(
      'host_adapters_availability_check',
      sql`case when ${t.available} then ${t.unavailableReason} is null and num_nulls(${t.runtimeVersion}, ${t.versionTested}, ${t.capabilities}) = 0 else ${t.unavailableReason} is not null and num_nonnulls(${t.versionTested}, ${t.capabilities}) = 0 end`,
    ),
    check('host_adapters_capabilities_check', isObject(t.capabilities)),
    check(
      'host_adapters_inventory_check',
      sql`num_nulls(${t.inventoryEpoch}, ${t.inventorySequence}, ${t.inventoryObservedAt}, ${t.inventoryOmissions}) in (0, 4)`,
    ),
    check('host_adapters_inventory_sequence_check', sql`${t.inventorySequence} > 0`),
    check(
      'host_adapters_inventory_omissions_check',
      sql`${t.inventoryOmissions} <@ array[${literals(INVENTORY_OMISSIONS)}]`,
    ),
  ],
);

export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: id(),
    orgId: orgId(),
    hostId: uuid('host_id').notNull(),
    adapterType: text('adapter_type').notNull(),
    /** Only unique within its host and adapter; opaque text, not always a UUID. */
    externalSessionId: text('external_session_id').notNull(),
    runtimeState: text('runtime_state', { enum: RUNTIME_STATES }).notNull(),
    /** False when a complete inventory no longer includes it. It does not mean it ended. */
    listed: boolean('listed').notNull().default(true),
    observedAt: timestamptz('observed_at').notNull(),
    /** Inventory sequence that last updated it, within the adapter's epoch at that time. */
    lastSequence: bigint('last_sequence', { mode: 'number' }).notNull(),
    /** Allowlisted fields only: no paths, environment, prompts or transcripts (§6.5). */
    metadata: jsonb('metadata')
      .$type<SessionMetadata>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Set by a person, never by an inventory. It is not a run and grants no control (ADR-011). */
    taskId: uuid('task_id'),
  },
  (t) => [
    // Through the adapter, so it is always known whether a session is simulated.
    foreignKey({
      name: 'agent_sessions_adapter_fkey',
      columns: [t.orgId, t.hostId, t.adapterType],
      foreignColumns: [hostAdapters.orgId, hostAdapters.hostId, hostAdapters.adapterType],
    }),
    foreignKey({
      name: 'agent_sessions_task_fkey',
      columns: [t.orgId, t.taskId],
      foreignColumns: [tasks.orgId, tasks.id],
    }),
    // One session per task at most. Also the index that finds the sessions of a board.
    unique('agent_sessions_task_key').on(t.orgId, t.taskId),
    unique('agent_sessions_external_key').on(t.orgId, t.hostId, t.adapterType, t.externalSessionId),
    unique('agent_sessions_org_host_id_key').on(t.orgId, t.hostId, t.id),
    check('agent_sessions_runtime_state_check', oneOf(t.runtimeState, RUNTIME_STATES)),
    check('agent_sessions_last_sequence_check', sql`${t.lastSequence} > 0`),
    check('agent_sessions_metadata_check', isObject(t.metadata)),
    check('agent_sessions_metadata_fields_check', isSessionMetadata(t.metadata)),
  ],
);

// --- Runs and commands ---

export const runs = pgTable(
  'runs',
  {
    id: id(),
    orgId: orgId(),
    taskId: uuid('task_id').notNull(),
    hostId: uuid('host_id').notNull(),
    /** With the host, says whether the run is simulated. */
    adapterType: text('adapter_type').notNull(),
    /** LocalRefSchema: the name of the repository in that machine. */
    repositoryRef: text('repository_ref').notNull(),
    agentType: text('agent_type').notNull(),
    /** Null until the runtime reports the session. */
    agentSessionId: uuid('agent_session_id'),
    requestedBy: uuid('requested_by').notNull(),
    attempt: integer('attempt').notNull(),
    state: text('state', { enum: RUN_STATES }).notNull().default('QUEUED'),
    branch: text('branch'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    startedAt: timestamptz('started_at'),
    finishedAt: timestamptz('finished_at'),
  },
  (t) => [
    foreignKey({
      name: 'runs_task_fkey',
      columns: [t.orgId, t.taskId],
      foreignColumns: [tasks.orgId, tasks.id],
    }),
    foreignKey({
      name: 'runs_host_fkey',
      columns: [t.orgId, t.hostId],
      foreignColumns: [hosts.orgId, hosts.id],
    }),
    foreignKey({
      name: 'runs_adapter_fkey',
      columns: [t.orgId, t.hostId, t.adapterType],
      foreignColumns: [hostAdapters.orgId, hostAdapters.hostId, hostAdapters.adapterType],
    }),
    // Includes host_id: a run cannot point at a session of another host.
    foreignKey({
      name: 'runs_agent_session_fkey',
      columns: [t.orgId, t.hostId, t.agentSessionId],
      foreignColumns: [agentSessions.orgId, agentSessions.hostId, agentSessions.id],
    }),
    foreignKey({
      name: 'runs_requested_by_fkey',
      columns: [t.requestedBy],
      foreignColumns: [users.id],
    }),
    unique('runs_org_task_id_key').on(t.orgId, t.taskId, t.id),
    unique('runs_org_host_id_key').on(t.orgId, t.hostId, t.id),
    unique('runs_attempt_key').on(t.orgId, t.taskId, t.attempt),
    uniqueIndex('runs_one_active_per_task_key')
      .on(t.taskId)
      .where(oneOf(t.state, ACTIVE_RUN_STATES)),
    uniqueIndex('runs_one_active_per_session_key')
      .on(t.orgId, t.agentSessionId)
      .where(oneOf(t.state, ACTIVE_RUN_STATES)),
    index('runs_agent_session_idx').on(t.orgId, t.hostId, t.agentSessionId),
    check('runs_state_check', oneOf(t.state, RUN_STATES)),
    check('runs_attempt_check', sql`${t.attempt} > 0`),
    check('runs_repository_ref_check', matches(t.repositoryRef, LOCAL_REF)),
    check('runs_agent_type_check', matches(t.agentType, AGENT_TYPE)),
  ],
);

/** Lease rules: docs/protocol/README.md. The queue itself belongs to ADR-008 and DEV-014. */
export const commands = pgTable(
  'commands',
  {
    id: id(),
    orgId: orgId(),
    hostId: uuid('host_id').notNull(),
    runId: uuid('run_id').notNull(),
    /** Who asked for this order, not always who asked for the run. */
    requestedBy: uuid('requested_by').notNull(),
    kind: text('kind', { enum: COMMAND_KINDS }).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    state: text('state', { enum: COMMAND_STATES }).notNull().default('queued'),
    idempotencyKey: text('idempotency_key').notNull(),
    /** Fencing token: new on every claim, cleared on the way back to queued, kept at the end. */
    leaseId: uuid('lease_id'),
    leaseUntil: timestamptz('lease_until'),
    createdAt: createdAt(),
    /** Prevents starting a stale order; does not stop one that already started. */
    expiresAt: timestamptz('expires_at').notNull(),
    result: jsonb('result').$type<Record<string, unknown>>(),
  },
  (t) => [
    // Includes host_id: a command cannot go to a host other than the one of its run.
    foreignKey({
      name: 'commands_run_fkey',
      columns: [t.orgId, t.hostId, t.runId],
      foreignColumns: [runs.orgId, runs.hostId, runs.id],
    }),
    foreignKey({
      name: 'commands_requested_by_fkey',
      columns: [t.requestedBy],
      foreignColumns: [users.id],
    }),
    // In any state: trying again is a new run, so an uncertain launch is never repeated.
    uniqueIndex('commands_one_launch_per_run_key')
      .on(t.orgId, t.runId)
      .where(oneOf(t.kind, ['launch_agent'] satisfies CommandKind[])),
    unique('commands_idempotency_key').on(t.orgId, t.hostId, t.idempotencyKey),
    index('commands_run_idx').on(t.orgId, t.hostId, t.runId),
    index('commands_pending_idx')
      .on(t.orgId, t.hostId, t.createdAt)
      .where(oneOf(t.state, PENDING_COMMAND_STATES)),
    check('commands_kind_check', oneOf(t.kind, COMMAND_KINDS)),
    check('commands_state_check', oneOf(t.state, COMMAND_STATES)),
    check('commands_payload_check', isObject(t.payload)),
    check('commands_idempotency_key_check', notBlank(t.idempotencyKey)),
    check('commands_lease_pair_check', sql`(${t.leaseId} is null) = (${t.leaseUntil} is null)`),
    check(
      'commands_lease_state_check',
      sql`case ${t.state} when 'queued' then ${t.leaseId} is null when 'expired' then true else ${t.leaseId} is not null end`,
    ),
  ],
);

/** Branches, commits and pull requests of a task (ADR-012). Nobody has checked that they exist. */
export const reviewRefs = pgTable(
  'review_refs',
  {
    id: id(),
    orgId: orgId(),
    taskId: uuid('task_id').notNull(),
    runId: uuid('run_id'),
    repositoryId: uuid('repository_id').notNull(),
    kind: text('kind', { enum: TASK_REFERENCE_KINDS }).notNull(),
    /** Name of the branch, SHA of the commit or number of the pull request. Never a link. */
    value: text('value').notNull(),
    /** Last state that a signed webhook reported. Null means unknown. */
    prState: text('pr_state', { enum: PULL_REQUEST_STATES }),
    prUpdatedAt: timestamptz('pr_updated_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'review_refs_task_fkey',
      columns: [t.orgId, t.taskId],
      foreignColumns: [tasks.orgId, tasks.id],
    }),
    // Includes task_id: a review cannot point at a run of another task.
    foreignKey({
      name: 'review_refs_run_fkey',
      columns: [t.orgId, t.taskId, t.runId],
      foreignColumns: [runs.orgId, runs.taskId, runs.id],
    }),
    foreignKey({
      name: 'review_refs_repository_fkey',
      columns: [t.orgId, t.repositoryId],
      foreignColumns: [repositories.orgId, repositories.id],
    }),
    unique('review_refs_value_key').on(t.orgId, t.taskId, t.repositoryId, t.kind, t.value),
    index('review_refs_run_idx').on(t.orgId, t.taskId, t.runId),
    index('review_refs_repository_idx').on(t.orgId, t.repositoryId, t.kind, t.value),
    check('review_refs_kind_check', oneOf(t.kind, TASK_REFERENCE_KINDS)),
    // The whole rules of a branch name are in ReferenceBranchSchema.
    check(
      'review_refs_value_check',
      sql`case ${t.kind} when 'commit' then ${matches(t.value, COMMIT_SHA)} when 'pull_request' then ${matches(t.value, PULL_REQUEST_NUMBER)} when 'branch' then ${t.value} <> '' and char_length(${t.value}) <= ${sql.raw(String(LIMITS.referenceBranch))} end`,
    ),
    check('review_refs_pr_state_check', oneOf(t.prState, PULL_REQUEST_STATES)),
    check(
      'review_refs_pr_check',
      sql`(${t.prState} is null) = (${t.prUpdatedAt} is null) and (${t.prState} is null or ${t.kind} = 'pull_request')`,
    ),
  ],
);

// --- Event log and audit (ADR-003) ---

/**
 * One row per organization, created with it. Its lock serializes the organization's events until
 * commit, so take it last:
 * UPDATE ... SET last_cursor = last_cursor + 1 WHERE org_id = $1 RETURNING last_cursor.
 */
export const orgEventCursors = pgTable(
  'org_event_cursors',
  {
    orgId: uuid('org_id').primaryKey(),
    lastCursor: bigint('last_cursor', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    /** Oldest cursor a client can resume from. The retention purge raises it. */
    minCursor: bigint('min_cursor', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
  },
  (t) => [
    foreignKey({
      name: 'org_event_cursors_org_fkey',
      columns: [t.orgId],
      foreignColumns: [organizations.id],
    }),
    check(
      'org_event_cursors_range_check',
      sql`${t.minCursor} >= 0 and ${t.minCursor} <= ${t.lastCursor}`,
    ),
  ],
);

export const events = pgTable(
  'events',
  {
    id: id(),
    orgId: orgId(),
    cursor: bigint('cursor', { mode: 'bigint' }).notNull(),
    /** Version of the payload, so events stored before an upgrade can still be read. */
    schemaVersion: smallint('schema_version').notNull(),
    type: text('type').notNull(),
    /** No foreign key: it may refer to any table. */
    resourceId: uuid('resource_id').notNull(),
    actorKind: text('actor_kind', { enum: ACTOR_KINDS }).notNull(),
    actorId: uuid('actor_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'events_org_fkey',
      columns: [t.orgId],
      foreignColumns: [organizations.id],
    }),
    unique('events_cursor_key').on(t.orgId, t.cursor),
    check('events_cursor_check', sql`${t.cursor} > 0`),
    check('events_actor_kind_check', oneOf(t.actorKind, ACTOR_KINDS)),
    check('events_actor_check', actorMatchesKind(t.actorKind, t.actorId)),
    check('events_payload_check', isObject(t.payload)),
  ],
);

export const auditEntries = pgTable(
  'audit_entries',
  {
    id: id(),
    orgId: orgId(),
    action: text('action').notNull(),
    actorKind: text('actor_kind', { enum: ACTOR_KINDS }).notNull(),
    actorId: uuid('actor_id'),
    subjectId: uuid('subject_id'),
    /** Values to be closed by DEV-019. */
    outcome: text('outcome').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'audit_entries_org_fkey',
      columns: [t.orgId],
      foreignColumns: [organizations.id],
    }),
    index('audit_entries_org_idx').on(t.orgId, t.createdAt),
    check('audit_entries_actor_kind_check', oneOf(t.actorKind, ACTOR_KINDS)),
    check('audit_entries_actor_check', actorMatchesKind(t.actorKind, t.actorId)),
  ],
);
