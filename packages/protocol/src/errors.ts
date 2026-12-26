import { z } from 'zod';

export const ERROR_STATUS = {
  validation_failed: 400,
  unsupported_schema_version: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  version_conflict: 409,
  active_run_exists: 409,
  idempotency_key_reused: 409,
  /** The lease ended or belongs to someone else. */
  lease_lost: 409,
  /** The command already ended in another way. */
  receipt_conflict: 409,
  /** Start a new epoch at sequence 1. */
  inventory_epoch_mismatch: 409,
  unsupported_capability: 422,
  invalid_transition: 422,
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
