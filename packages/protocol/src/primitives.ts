import { z } from 'zod';

/** Upper bounds shared by both ends. A sender truncates or rejects; it never relies on the receiver. */
export const LIMITS = {
  sessionsPerInventory: 500,
  adaptersPerHost: 10,
  taskTitle: 200,
  taskInstructions: 20_000,
  message: 10_000,
  hostLabel: 100,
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
  organizationsPerUser: 50,
  membersPerOrganization: 200,
  pendingInvitationsPerOrganization: 100,
  projectsPerOrganization: 200,
  columnsPerProject: 20,
  /** Not archived. The board is always sent whole. */
  tasksPerBoard: 1_000,
  commentsPerPage: 100,
  /** HTTP body limit for every /connector route. */
  connectorBodyBytes: 1_048_576,
  /** HTTP body limit for every route used by the web. */
  webBodyBytes: 131_072,
} as const;

export const IdSchema = z.uuid();

/** UTC only, as produced by Date.prototype.toISOString(). */
export const TimestampSchema = z.iso.datetime();

/** Position in an organization's event log (ADR-003). Clients store it and send it back verbatim. */
export const CursorSchema = z.string().regex(/^\d{1,19}$/);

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

/** Names and titles: trimmed, not empty, no line breaks or control characters. */
export const singleLineText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\u2028\u2029]*$/u);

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
 * `host/owner/repo`, with more groups if the provider nests them. No scheme, user, port, `.git` or
 * local path, so credentials cannot travel in it. The host needs a dot.
 */
export const CanonicalRemoteSchema = z
  .string()
  .regex(
    /^(?=.{1,255}$)(?!.*\.git$)[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._-]{1,100}){2,}$/,
  );

/** Link to a pull request. HTTPS only and without `user:password@`. */
export const ReviewUrlSchema = z
  .url({ protocol: /^https$/ })
  .max(2_048)
  .regex(/^https:\/\/[^/?#\\@\s]+(?:[/?#][^\s]*)?$/);

export type AdapterType = z.infer<typeof AdapterTypeSchema>;
