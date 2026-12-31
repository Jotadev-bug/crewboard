import { CursorSchema, EventStreamQuerySchema } from '@crewboard/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { OutgoingHttpHeaders } from 'node:http';
import { type Guards, paramOf, personOf, sessionOf } from '../../plugins/guards.js';
import { parseQuery } from '../../plugins/http.js';
import type { EventStreams, From } from './streams.js';

/** Tabs of the same person, in all their organizations. */
const STREAMS_PER_PERSON = 20;

/** The header wins: when reconnecting, the browser repeats the URL with its old `after`. */
function startOf(request: FastifyRequest): From {
  const header = request.headers['last-event-id'];
  if (header !== undefined) {
    const cursor = CursorSchema.safeParse(header);
    return cursor.success ? BigInt(cursor.data) : null;
  }
  const { after } = parseQuery(EventStreamQuerySchema, request.query);
  return after === undefined ? undefined : BigInt(after);
}

export function eventRoutes(
  app: FastifyInstance,
  streams: EventStreams,
  { session, member, perPerson, atOnce }: Guards,
): void {
  const open = atOnce(STREAMS_PER_PERSON);

  app.get(
    '/organizations/:orgId/events',
    {
      onRequest: [session, perPerson(30, '1 minute'), member('viewer')],
      // It would open a stream that nobody can read.
      exposeHeadRoute: false,
    },
    async (request, reply) => {
      const from = startOf(request);
      const subscriber = {
        sessionId: sessionOf(request),
        userId: personOf(request).id,
        orgId: paramOf(request, 'orgId'),
      };
      await open(request, reply, () =>
        streams.serve(subscriber, from, reply.raw, () => {
          reply.hijack();
          // Among them, the cookie of a session that has just been renewed.
          return reply.getHeaders() as OutgoingHttpHeaders;
        }),
      );
    },
  );
}
