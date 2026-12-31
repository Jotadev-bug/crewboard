import { z } from 'zod';

/** Upper bounds shared by both ends. A sender truncates or rejects; it never relies on the receiver. */
export const LIMITS = {
  sessionsPerInventory: 500,
  adaptersPerHost: 10,
  /** Past them, the server forgets the oldest ones without a task or a run, first the unlisted. */
  sessionsPerHost: 2_000,
  taskTitle: 200,
  taskInstructions: 20_000,
  message: 10_000,
  hostLabel: 100,
  /** Not revoked. Counted when a device is paired. */
  hostsPerOrganization: 200,
  displayName: 100,
  email: 254,
  passwordMin: 12,
  /** Also bounds the work of hashing it. */
  passwordMax: 128,
  organizationName: 100,
  projectName: 100,
  projectDescription: 2_000,
  columnName: 50,
  comment: 10_000,
  /** Memberships. Counted when accepting an invitation. */
  organizationsPerUser: 50,
  membersPerOrganization: 200,
  pendingInvitationsPerOrganization: 100,
  projectsPerOrganization: 200,
  columnsPerProject: 20,
  /** Not archived. The board is always sent whole. */
  tasksPerBoard: 1_000,
  /** In one answer. At least `tasksPerBoard`: a board needs the session of every card. */
  sessionsPerList: 1_000,
  /** Archived ones too: removing a member writes all of theirs in one transaction. */
  tasksPerOrganization: 50_000,
  commentsPerPage: 100,
  /** Repositories of a host where its owner allows remote orders. */
  controlledRepositoriesPerHost: 50,
  agentTypesPerRepository: 10,
  /** One per person and repository. */
  grantsPerHost: 1_000,
  /** Not finished. Counted with the host locked. */
  pendingCommandsPerHost: 20,
  /** In one answer, newest first. */
  runsPerTask: 50,
  commandsPerRun: 50,
  repositoriesPerProject: 20,
  referencesPerTask: 20,
  /** Its link, percent-encoded, still fits in ReviewUrlSchema. */
  referenceBranch: 160,
  /** HTTP body limit for every /connector route that needs a device token. `pair` uses the web one. */
  connectorBodyBytes: 1_048_576,
  /** HTTP body limit for every route used by the web, and for `/connector/pair`. */
  webBodyBytes: 131_072,
  /** HTTP body limit for the GitHub webhook. */
  webhookBodyBytes: 1_048_576,
} as const;

export const IdSchema = z.uuid();

/** UTC only, as produced by Date.prototype.toISOString(). */
export const TimestampSchema = z.iso.datetime();

/** Largest PostgreSQL bigint: a greater cursor would fail in the query. */
const MAX_BIGINT = 9_223_372_036_854_775_807n;

/** Position in an organization's event log (ADR-003). Clients store it and send it back verbatim. */
export const CursorSchema = z
  .string()
  .refine((value) => /^\d{1,19}$/.test(value) && BigInt(value) <= MAX_BIGINT, {
    message: 'must be a cursor',
  });

/** Optimistic lock of a project or a task. Stored as a PostgreSQL integer. */
export const VersionSchema = z.int().positive().max(2_147_483_647);

/** `Idempotency-Key` header. */
export const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

/** Name that only means something inside one machine. Cannot hold a path. */
export const LocalRefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

export const AdapterTypeSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

export const AgentTypeSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

/**
 * Session identifier chosen by the runtime. Opaque: not always a UUID and only unique per host and
 * adapter. Printable ASCII without spaces or slashes, so a path cannot travel in it.
 */
export const ExternalSessionIdSchema = z.string().regex(/^[\x21-\x2e\x30-\x5b\x5d-\x7e]{1,256}$/);

/** Short branch name, without `refs/heads/`. */
export const BranchNameSchema = z.string().regex(/^(?!refs\/)(?!\/)[^\s\\:]{1,255}$/);

/** Characters that change the order in which the rest of the text is read. */
const BIDI_CONTROL = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/**
 * Characters that are not seen, so that two different names look the same. The two that emoji need
 * are only allowed next to one: U+200D between two of them and U+FE0F after one.
 */
const INVISIBLE =
  /(?!\u200d|\ufe0f)[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]|(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d|\u200d(?!\p{Extended_Pictographic})|(?<!\p{Extended_Pictographic})\ufe0f(?!\u20e3)/u;

/** Titles: trimmed, not empty, one line and without control characters. */
export const singleLineText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\u2028\u2029]*$/u)
    .refine((value) => !BIDI_CONTROL.test(value), { message: 'must not change text direction' });

/** What identifies a person, organization, project, column or host to others. */
export const nameText = (max: number) =>
  singleLineText(max).refine((value) => !INVISIBLE.test(value), {
    message: 'must not contain invisible characters',
  });

/** Free text. PostgreSQL cannot store NUL, so it is refused here instead of failing there. */
export const multiLineText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\0'), { message: 'must not contain NUL' });

/** Lowercased, so comparing two parsed values is enough. It is a label, not a verified identity. */
export const EmailSchema = z.string().trim().toLowerCase().max(LIMITS.email).regex(z.regexes.email);

/** Organization name in web URLs. The API always uses the id. */
export const SlugSchema = z.string().regex(/^(?=.{3,48}$)[a-z0-9]+(?:-[a-z0-9]+)*$/);

/**
 * `host/owner/repo`, with a dot in the host. No scheme, user, port, subgroups, `.git` or local path.
 * Same rule as the CHECK of `repositories.canonical_remote`: change both or neither.
 */
export const CanonicalRemoteSchema = z
  .string()
  .max(255)
  .regex(
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[A-Za-z0-9][A-Za-z0-9._-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+(?<!\.git)$/,
  );

/**
 * Link to a branch, commit or pull request: https, lowercase host, printable ASCII and without
 * `user:password@`. For links built by the server, not for what people send (ADR-012).
 */
export const ReviewUrlSchema = z
  .string()
  .max(2_048)
  .regex(/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/[!-~]+$/);

export type AdapterType = z.infer<typeof AdapterTypeSchema>;
