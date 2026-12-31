import {
  PROTOCOL_VERSION,
  SessionListQuerySchema,
  SessionListResponseSchema,
} from '@crewboard/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Guards, paramOf, personOf } from '../../plugins/guards.js';
import { parseQuery, send } from '../../plugins/http.js';
import type { Link, SessionService } from './sessions.js';

const schemaVersion = PROTOCOL_VERSION;

export function sessionRoutes(
  app: FastifyInstance,
  sessions: SessionService,
  { session, member, mutation, reading, slowReading }: Guards,
): void {
  const writing = { onRequest: [session, mutation, member('member')] };
  const linkOf = (request: FastifyRequest): Link => ({
    orgId: paramOf(request, 'orgId'),
    actorId: personOf(request).id,
    taskId: paramOf(request, 'taskId'),
    sessionId: paramOf(request, 'sessionId'),
  });

  app.get(
    '/organizations/:orgId/sessions',
    { onRequest: [session, reading, member('viewer')] },
    async (request, reply) => {
      const query = parseQuery(SessionListQuerySchema, request.query);
      const orgId = paramOf(request, 'orgId');
      const list = await slowReading(request, reply, () => sessions.list(orgId, query));
      return send(reply, 200, SessionListResponseSchema, { schemaVersion, ...list });
    },
  );

  const path = '/organizations/:orgId/tasks/:taskId/sessions/:sessionId';
  app.put(path, writing, async (request, reply) => {
    await sessions.link(linkOf(request));
    return reply.status(204).send();
  });
  app.delete(path, writing, async (request, reply) => {
    await sessions.unlink(linkOf(request));
    return reply.status(204).send();
  });
}
