import { ERROR_STATUS, type ErrorCode, type ErrorResponse } from '@crewboard/protocol';
import type { FastifyReply } from 'fastify';
import { isDatabaseUnavailable } from './database.js';

/** A failure the client may know about. Anything else becomes `internal_error`. */
export class ApiError extends Error {
  constructor(
    readonly publicCode: ErrorCode,
    options?: ErrorOptions,
  ) {
    super(publicCode, options);
  }
}

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  validation_failed: 'The request is not valid.',
  unsupported_schema_version: 'This version of the client is not supported. Update it.',
  unauthenticated: 'Sign in to continue.',
  invalid_credentials: 'The email or the password is not correct.',
  forbidden: 'You do not have permission to do this.',
  origin_rejected: 'The request does not come from this site.',
  registration_closed: 'An invitation is required to register.',
  invitation_email_mismatch: 'The invitation is for another email.',
  not_found: 'Not found.',
  invitation_invalid: 'The invitation is not valid. Ask for another one.',
  reset_token_invalid: 'The link is not valid. Ask for another one.',
  version_conflict: 'Someone else changed this. Reload and try again.',
  email_taken: 'That email is already registered.',
  already_member: 'That person is already a member.',
  last_owner: 'The organization needs at least one owner.',
  limit_reached: 'The maximum has been reached.',
  assignee_not_member: 'The new assignee is not another member of the organization.',
  rate_limited: 'Too many requests. Try again later.',
  internal_error: 'Something went wrong.',
  unavailable: 'The service is not available. Try again later.',
};

export function publicCodeOf(error: unknown): ErrorCode {
  if (error instanceof ApiError) return error.publicCode;
  if (isDatabaseUnavailable(error)) return 'unavailable';
  const { code, statusCode } = (error ?? {}) as { code?: unknown; statusCode?: unknown };
  // Fastify rejects the body before our schemas see it: size, content type or malformed JSON.
  if (typeof code === 'string' && code.startsWith('FST_') && Number(statusCode) < 500) {
    return 'validation_failed';
  }
  return 'internal_error';
}

/** The only shape in which an error leaves the API. Returns the status that was sent. */
export function sendError(reply: FastifyReply, code: ErrorCode, requestId: string): number {
  const body: ErrorResponse = { error: { code, message: MESSAGES[code] ?? code, requestId } };
  const status: number = ERROR_STATUS[code];
  reply.status(status).send(body);
  return status;
}
