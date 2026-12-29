import { LIMITS, PROTOCOL_VERSION } from '@crewboard/protocol';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ApiError, publicCodeOf, sendError } from '../errors.js';

/** Structural, so that this app does not need its own copy of zod. */
interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
  parse(value: unknown): T;
}

export function parseBody<T>(schema: Schema<T>, body: unknown): T {
  const version = (body as { schemaVersion?: unknown } | null | undefined)?.schemaVersion;
  if (typeof version === 'number' && version !== PROTOCOL_VERSION) {
    throw new ApiError('unsupported_schema_version');
  }
  const result = schema.safeParse(body);
  if (!result.success) throw new ApiError('validation_failed');
  return result.data;
}

/** Values arrive as text, or as a list when they are repeated. */
export function parseQuery<T>(schema: Schema<T>, query: unknown): T {
  const result = schema.safeParse(query);
  if (!result.success) throw new ApiError('validation_failed');
  return result.data;
}

/** Only what the schema declares leaves the API. A value that does not fit is a bug: 500. */
export function send<T>(reply: FastifyReply, status: number, schema: Schema<T>, body: T) {
  return reply.status(status).send(schema.parse(body));
}

/** They authenticate with a device token or a signature, never with a cookie. */
const WITHOUT_COOKIES = ['/api/v1/connector/', '/api/v1/webhooks/'];

export function configureHttp(app: FastifyInstance, publicOrigin: string): void {
  // Cookies travel on their own, so every human mutation must prove where it comes from
  // (ADR-002, point 3). It looks at the route, not at the URL that the client wrote.
  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (request.method === 'GET' || request.method === 'HEAD') return;
    const route = request.routeOptions.url ?? '';
    if (WITHOUT_COOKIES.some((prefix) => route.startsWith(prefix))) return;
    if (request.headers.origin !== publicOrigin) throw new ApiError('origin_rejected');
  });

  // Only JSON: a form on another site can send the other types without asking first.
  app.removeAllContentTypeParsers();
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser<string>(
    'application/json',
    { parseAs: 'string', bodyLimit: LIMITS.webBodyBytes },
    (request, body, done) => {
      // Some routes have no body, and a client may still declare its type.
      if (body === '') done(null, undefined);
      else parseJson(request, body, done);
    },
  );

  app.setErrorHandler((error, request, reply) => {
    const status = sendError(reply, publicCodeOf(error), request.id);
    if (status >= 500) request.log.error({ err: error }, 'request failed');
  });

  app.setNotFoundHandler((request, reply) => {
    sendError(reply, 'not_found', request.id);
  });
}
