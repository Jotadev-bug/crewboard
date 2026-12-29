import type { FastifyServerOptions } from 'fastify';
import type { LogLevel } from './config.js';

export interface SafeError {
  class: string;
  code?: string;
  constraint?: string;
  table?: string;
  frames?: string[];
  cause?: SafeError;
}

const MAX_CAUSES = 5;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const nameOrNothing = (value: unknown) =>
  typeof value === 'string' && NAME.test(value) ? value : undefined;

/**
 * Lines of the stack after the message. The message goes first because one with line breaks, such
 * as an SQL parameter, can imitate a frame: looking at the shape of each line is not enough.
 */
function framesOf(error: Error): string[] | undefined {
  const { stack, message } = error;
  if (typeof stack !== 'string' || typeof message !== 'string' || message === '') return undefined;
  const start = stack.indexOf(message);
  if (start === -1) return undefined;
  return stack
    .slice(start + message.length)
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '));
}

/**
 * The only way an error reaches a log or a terminal (ADR-002, point 10). Drizzle repeats the query
 * parameters in `message`, `stack` and `params`, and PostgreSQL in `detail`: tokens, password
 * hashes and emails. Only the fields listed here get out.
 */
export function serializeError(error: unknown, depth = 0): SafeError {
  if (!(error instanceof Error)) return { class: typeof error };
  const { code, constraint, table } = error as {
    code?: unknown;
    constraint?: unknown;
    table?: unknown;
  };
  const safe: SafeError = { class: nameOrNothing(error.constructor.name) ?? 'Error' };
  // SQLSTATE codes start with a digit.
  if (typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code)) safe.code = code;
  const constraintName = nameOrNothing(constraint);
  if (constraintName) safe.constraint = constraintName;
  const tableName = nameOrNothing(table);
  if (tableName) safe.table = tableName;
  const frames = framesOf(error);
  if (frames) safe.frames = frames;
  if (error.cause instanceof Error && depth < MAX_CAUSES) {
    safe.cause = serializeError(error.cause, depth + 1);
  }
  return safe;
}

const errorIn = (value: unknown): Error | undefined => {
  if (value instanceof Error) return value;
  const { err } = (value ?? {}) as { err?: unknown };
  return err instanceof Error ? err : undefined;
};

/** Pino and Fastify use the message of an error as the text of the line when there is no other. */
function withoutErrorMessage(args: unknown[]): unknown[] {
  const error = errorIn(args[0]);
  if (!error) return args;
  const fields = args[0] instanceof Error ? { err: error } : args[0];
  const text = args[1];
  const safeText = typeof text === 'string' && !text.includes(error.message) ? text : 'error';
  return [fields, safeText];
}

export function loggerOptions(
  level: LogLevel,
  stream?: { write(line: string): void },
): NonNullable<FastifyServerOptions['logger']> {
  return {
    level,
    ...(stream && { stream }),
    hooks: {
      logMethod(args, method) {
        method.apply(this, withoutErrorMessage(args) as typeof args);
      },
    },
    serializers: {
      err: serializeError as never,
      // Without the query, the headers or the body.
      req: (request) => ({
        method: request.method,
        path: request.url.split('?', 1)[0],
        ip: request.ip,
      }),
      res: (reply) => ({ statusCode: reply.statusCode }),
    },
  };
}
