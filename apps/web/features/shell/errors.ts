import type { ErrorCode } from '@crewboard/protocol';
import { ApiError, NoResponseError } from '../../lib/api/errors';
import { text } from '../../lib/text';

/** What a page says better than the general text of a code. */
export type Says = Partial<Record<ErrorCode, string>>;

export function describeError(error: unknown, says: Says = {}): string {
  if (error instanceof NoResponseError) return text.error.noResponse;
  if (!(error instanceof ApiError)) return text.error.unexpected;
  if (error.code === 'rate_limited' && error.retryAfter !== null) {
    return text.error.rateLimited(error.retryAfter);
  }
  return says[error.code as ErrorCode] ?? text.error.byCode(error.code);
}

interface Schema {
  safeParse(
    value: unknown,
  ): { success: true } | { success: false; error: { issues: { path: PropertyKey[] }[] } };
}

/** The protocol decides what is valid. Here each field that is not gets its text. */
export function invalidFields<K extends string>(
  schema: Schema,
  body: object,
  texts: Record<K, string>,
): Partial<Record<K, string>> {
  const result = schema.safeParse(body);
  if (result.success) return {};
  const wrong = new Set(result.error.issues.map(({ path }) => path[0]));
  return Object.fromEntries(Object.entries(texts).filter(([field]) => wrong.has(field))) as Partial<
    Record<K, string>
  >;
}
