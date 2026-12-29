import { DrizzleQueryError } from 'drizzle-orm/errors';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { loggerOptions, serializeError } from './logging.js';

const SECRET = 'secret-token';
/** Looks exactly like the lines of a stack. */
const FAKE_FRAMES = `x\n    at ${SECRET} (/srv/app.js:10:20)\n    at async ${SECRET} (/srv/app.js:1:2)`;

function queryError(parameter: string) {
  const cause = Object.assign(new Error(`invalid value ${parameter}`), {
    code: '23505',
    constraint: 'auth_sessions_token_key',
    table: 'auth_sessions',
    detail: `Key (token)=(${parameter}) already exists.`,
    where: parameter,
  });
  return new DrizzleQueryError('insert into auth_sessions values ($1)', [parameter], cause);
}

describe('serializeError', () => {
  it('keeps what helps to find the failure', () => {
    const safe = serializeError(queryError(SECRET));
    expect(safe).toMatchObject({
      class: 'DrizzleQueryError',
      cause: {
        class: 'Error',
        code: '23505',
        constraint: 'auth_sessions_token_key',
        table: 'auth_sessions',
      },
    });
    expect(safe.frames?.[0]).toMatch(/^at .*logging\.test\.ts:\d+:\d+/);
  });

  it.each([SECRET, FAKE_FRAMES])('never includes a parameter', (parameter) => {
    expect(JSON.stringify(serializeError(queryError(parameter)))).not.toContain(SECRET);
  });

  it('omits the frames if it cannot tell them from the message', () => {
    for (const message of ['another', '']) {
      const error = new Error(FAKE_FRAMES);
      // Node writes the stack the first time it is read, with the message it has then.
      expect(error.stack).toContain(SECRET);
      error.message = message;
      expect(serializeError(error).frames).toBeUndefined();
    }
  });

  it('refuses a code or a name that could be text', () => {
    const error = Object.assign(new Error('x'), { code: `a ${SECRET}`, table: `a ${SECRET}` });
    expect(serializeError(error)).toEqual({ class: 'Error', frames: expect.any(Array) });
    expect(serializeError(SECRET)).toEqual({ class: 'string' });
  });

  it('stops with a chain of causes that never ends', () => {
    const error = new Error('x');
    error.cause = error;
    expect(() => JSON.stringify(serializeError(error))).not.toThrow();
  });
});

describe('the logger of the server', () => {
  it('uses it however the error is logged', () => {
    const lines: string[] = [];
    const app = Fastify({
      logger: loggerOptions('trace', { write: (line) => void lines.push(line) }),
    });
    const error = queryError(FAKE_FRAMES);
    app.log.error(error);
    app.log.error({ err: error });
    app.log.error({ err: error }, error.message);
    app.log.error(error, 'with text');
    expect(lines).toHaveLength(4);
    expect(lines.join('')).not.toContain(SECRET);
    for (const line of lines) expect(JSON.parse(line).err.class).toBe('DrizzleQueryError');
    expect(JSON.parse(lines[3] ?? '').msg).toBe('with text');
  });
});
