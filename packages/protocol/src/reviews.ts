import { z } from 'zod';
import {
  CanonicalRemoteSchema,
  IdSchema,
  LIMITS,
  nameText,
  ReviewUrlSchema,
  TimestampSchema,
} from './primitives.js';
import { SchemaVersionSchema } from './version.js';

// Repositories of a project, Git references of a task and the GitHub webhook (ADR-012).
// Nothing here is proof that a branch, commit or pull request exists: nobody asks GitHub.

/** `/i` because GitHub does not distinguish case in hosts, owners and repositories. */
const PULL_REQUEST_URL =
  /^https:\/\/([a-z0-9.-]+\/[a-z0-9._-]+\/[a-z0-9._-]+)\/pull\/([1-9]\d{0,8})(?:[/?#]\S*)?$/i;

/**
 * The only two things kept from a pull request link. The rest may carry a token and is dropped: the
 * link that people open is built again with `taskReferenceUrl`. Null if it is not such a link.
 */
export const parsePullRequestUrl = (
  text: string,
): { canonicalRemote: string; number: number } | null => {
  const [, remote, number] = PULL_REQUEST_URL.exec(text.trim()) ?? [];
  const parsed = CanonicalRemoteSchema.safeParse(remote?.toLowerCase());
  return parsed.success ? { canonicalRemote: parsed.data, number: Number(number) } : null;
};

/** The rules of `git check-ref-format`, without invisible characters and short enough for a link. */
export const ReferenceBranchSchema = z
  .string()
  .max(LIMITS.referenceBranch)
  .regex(
    /^(?!refs\/|[-./]|@$)(?!.*(?:\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)|[./]$))[^\p{Cc}\p{Cf}\p{Cs}\p{Z}~^:?*[\\]+$/u,
  );

/** Whole SHA-1: a short one can become ambiguous. */
export const CommitShaSchema = z
  .string()
  .toLowerCase()
  .regex(/^[0-9a-f]{40}$/);

export const PullRequestNumberSchema = z.int().positive().max(999_999_999);

export const TASK_REFERENCE_KINDS = ['branch', 'commit', 'pull_request'] as const;
export const PULL_REQUEST_STATES = ['open', 'closed', 'merged'] as const;
export const REVIEW_DECISIONS = ['accepted', 'changes_requested'] as const;

export const TaskReferenceKindSchema = z.enum(TASK_REFERENCE_KINDS);
export const PullRequestStateSchema = z.enum(PULL_REQUEST_STATES);
export const ReviewDecisionSchema = z.enum(REVIEW_DECISIONS);

// --- Repositories of a project ---

export const RepositorySchema = z.object({ id: IdSchema, canonicalRemote: CanonicalRemoteSchema });

export const CreateRepositoryRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  canonicalRemote: z.string().toLowerCase().pipe(CanonicalRemoteSchema),
});

export const RepositoryResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  repository: RepositorySchema,
});

export const RepositoryListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  repositories: z.array(RepositorySchema).max(LIMITS.repositoriesPerProject),
});

/** What an admin copies into GitHub. */
export const RepositoryWebhookResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** Null when the operator has not enabled webhooks. */
  webhook: z.object({ url: z.url().max(2_048), secret: z.string().min(32).max(128) }).nullable(),
});

// --- References and human review of a task ---

const reference = {
  id: IdSchema,
  repositoryId: IdSchema,
  canonicalRemote: CanonicalRemoteSchema,
  /** Built by the server, never the text that someone sent. */
  url: ReviewUrlSchema,
  createdAt: TimestampSchema,
};

export const TaskReferenceSchema = z.discriminatedUnion('kind', [
  z.object({ ...reference, kind: z.literal('branch'), branch: ReferenceBranchSchema }),
  z.object({ ...reference, kind: z.literal('commit'), commitSha: CommitShaSchema }),
  z.object({
    ...reference,
    kind: z.literal('pull_request'),
    number: PullRequestNumberSchema,
    /** Last state that a signed webhook reported. Null means unknown, not open. */
    reported: z.object({ state: PullRequestStateSchema, updatedAt: TimestampSchema }).nullable(),
  }),
]);

export const CreateTaskReferenceRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    schemaVersion: SchemaVersionSchema,
    kind: z.literal('branch'),
    repositoryId: IdSchema,
    branch: ReferenceBranchSchema,
  }),
  z.object({
    schemaVersion: SchemaVersionSchema,
    kind: z.literal('commit'),
    repositoryId: IdSchema,
    commitSha: CommitShaSchema,
  }),
  /** The repository is the one in the link, and must be in the project. */
  z.object({
    schemaVersion: SchemaVersionSchema,
    kind: z.literal('pull_request'),
    url: z
      .string()
      .max(2_048)
      .refine((url) => parsePullRequestUrl(url) !== null, {
        message: 'must be https://<host>/<owner>/<repo>/pull/<number>',
      }),
  }),
]);

export const TaskReviewResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** Oldest first. */
  references: z.array(TaskReferenceSchema).max(LIMITS.referencesPerTask),
  /** The last time a person moved the task out of `InReview`. Never comes from a webhook. */
  lastDecision: z
    .object({
      decision: ReviewDecisionSchema,
      reviewer: z.object({ userId: IdSchema, displayName: nameText(LIMITS.displayName) }),
      decidedAt: TimestampSchema,
    })
    .nullable(),
});

/** Link to a reference that was already validated. */
export const taskReferenceUrl = (
  canonicalRemote: string,
  target:
    | { kind: 'branch'; branch: string }
    | { kind: 'commit'; commitSha: string }
    | { kind: 'pull_request'; number: number },
): string => {
  const base = `https://${canonicalRemote}`;
  switch (target.kind) {
    case 'branch':
      return `${base}/tree/${target.branch.split('/').map(encodeURIComponent).join('/')}`;
    case 'commit':
      return `${base}/commit/${target.commitSha}`;
    case 'pull_request':
      return `${base}/pull/${target.number}`;
  }
};

// --- GitHub webhook ---

/** `X-Hub-Signature-256`: HMAC of the raw body, before parsing it. */
export const GithubSignatureSchema = z.string().regex(/^sha256=[0-9a-f]{64}$/);

/** The only fields read from a `pull_request` delivery, whatever its `action`. */
export const GithubPullRequestDeliverySchema = z
  .object({
    repository: z.object({ full_name: z.string().max(255).toLowerCase() }),
    pull_request: z.object({
      number: PullRequestNumberSchema,
      state: z.enum(['open', 'closed']),
      merged: z.boolean(),
      updated_at: TimestampSchema,
    }),
  })
  .transform(({ repository, pull_request: pr }) => ({
    /** `owner/repo`, lowercase. */
    fullName: repository.full_name,
    number: pr.number,
    state: pr.merged ? ('merged' as const) : pr.state,
    updatedAt: pr.updated_at,
  }));

export type TaskReferenceKind = z.infer<typeof TaskReferenceKindSchema>;
export type PullRequestState = z.infer<typeof PullRequestStateSchema>;
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;
export type Repository = z.infer<typeof RepositorySchema>;
export type CreateRepositoryRequest = z.infer<typeof CreateRepositoryRequestSchema>;
export type RepositoryResponse = z.infer<typeof RepositoryResponseSchema>;
export type RepositoryListResponse = z.infer<typeof RepositoryListResponseSchema>;
export type RepositoryWebhookResponse = z.infer<typeof RepositoryWebhookResponseSchema>;
export type TaskReference = z.infer<typeof TaskReferenceSchema>;
export type CreateTaskReferenceRequest = z.infer<typeof CreateTaskReferenceRequestSchema>;
export type TaskReviewResponse = z.infer<typeof TaskReviewResponseSchema>;
export type GithubPullRequestDelivery = z.infer<typeof GithubPullRequestDeliverySchema>;
