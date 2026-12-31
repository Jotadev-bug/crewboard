import type { ErrorCode } from '@crewboard/protocol';

/** The API answered with an error. `code` is open: a newer server may send one we do not know. */
export class ApiError extends Error {
  override name = 'ApiError';
  constructor(
    readonly code: ErrorCode | (string & {}),
    readonly requestId: string | null = null,
    /** Seconds to wait, when the API says so (`rate_limited`). */
    readonly retryAfter: number | null = null,
  ) {
    super(code);
  }
}

/** No answer arrived. A mutation may or may not have been applied. */
export class NoResponseError extends Error {
  override name = 'NoResponseError';
}

/** The person can only wait: asking again later may work. Applies to reads, never to mutations. */
export const isTemporary = (error: unknown): boolean =>
  error instanceof NoResponseError ||
  (error instanceof ApiError &&
    ['unavailable', 'internal_error', 'rate_limited'].includes(error.code));

/** What is on screen stays, so that nobody loses what they were writing. */
export const isSignedOut = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'unauthenticated';

/** What was on screen was out of date. */
export const isConflict = (error: unknown): boolean =>
  error instanceof ApiError &&
  ['version_conflict', 'stale_neighbors', 'resource_archived', 'not_found'].includes(error.code);

/** 1 s, then double up to 30 s, spread at random so that clients do not come back all at once. */
export const retryDelay = (failures: number, error?: unknown): number => {
  const asked = error instanceof ApiError ? (error.retryAfter ?? 0) * 1_000 : 0;
  return Math.max(asked, Math.min(1_000 * 2 ** failures, 30_000) * (0.75 + Math.random() / 2));
};

/** Nobody knows whether the change was made. */
export const isUncertain = (error: unknown): boolean => error instanceof NoResponseError;

export const hasCode = (error: unknown, ...codes: ErrorCode[]): error is ApiError =>
  error instanceof ApiError && (codes as string[]).includes(error.code);
