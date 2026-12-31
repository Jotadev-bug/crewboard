import { z } from 'zod';

export const ERROR_STATUS = {
  validation_failed: 400,
  unsupported_schema_version: 400,
  unauthenticated: 401,
  /** Wrong email or password. Never says which one. */
  invalid_credentials: 401,
  forbidden: 403,
  /** Missing or foreign `Origin` header in a mutation. */
  origin_rejected: 403,
  registration_closed: 403,
  /** The invitation is for another email. */
  invitation_email_mismatch: 403,
  not_found: 404,
  /** Unknown, expired, revoked or already used. Never says which one. */
  invitation_invalid: 404,
  reset_token_invalid: 404,
  /** Unknown, expired, replaced or already used. Never says which one. */
  pairing_code_invalid: 404,
  version_conflict: 409,
  active_run_exists: 409,
  /** The task has another session, or the session another task. Unlink first. */
  already_linked: 409,
  idempotency_key_reused: 409,
  /** The lease ended or belongs to someone else. */
  lease_lost: 409,
  /** The command already ended in another way. */
  receipt_conflict: 409,
  /** Start a new epoch at sequence 1. */
  inventory_epoch_mismatch: 409,
  /** Send a heartbeat that includes the adapter, then the same inventory again. */
  adapter_not_registered: 409,
  email_taken: 409,
  already_member: 409,
  last_owner: 409,
  /** The two cards are no longer next to each other. Load the board again. */
  stale_neighbors: 409,
  /** It has tasks that are not archived. */
  column_not_empty: 409,
  /** Every task state needs at least one column. */
  last_column_of_kind: 409,
  /** The only change allowed is `archived: false`, alone. */
  resource_archived: 409,
  /** Some task has a reference to it. */
  repository_in_use: 409,
  /** Nothing was requested: a machine that is not there does not get orders for later. */
  host_offline: 409,
  /** One of the per-user, per-organization or per-project maximums in LIMITS. */
  limit_reached: 409,
  unsupported_capability: 422,
  invalid_transition: 422,
  assignee_not_member: 422,
  /** Only a member who is not a viewer can receive a grant. */
  grantee_not_member: 422,
  /** The link is to a repository that is not in the project of the task. */
  repository_not_in_project: 422,
  rate_limited: 429,
  internal_error: 500,
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const ErrorCodeSchema = z.enum(Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]]);

/** `code` is open for readers, so an older client can still show a newer error. */
export const ErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1).max(64),
    message: z.string().max(500),
    requestId: z.string().min(1).max(128),
  }),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
