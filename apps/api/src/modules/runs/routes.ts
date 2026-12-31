import {
  AttachRunSessionRequestSchema,
  CloseRunRequestSchema,
  CreateRunRequestSchema,
  IdempotencyKeySchema,
  PROTOCOL_VERSION,
  type RunDetail,
  RunListQuerySchema,
  RunListResponseSchema,
  RunResponseSchema,
  SendRunMessageRequestSchema,
} from '@crewboard/protocol';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from '../../errors.js';
import { type Guards, paramOf, personOf } from '../../plugins/guards.js';
import { parseBody, parseQuery, send } from '../../plugins/http.js';
import type { Ask, RunService } from './runs.js';

const schemaVersion = PROTOCOL_VERSION;

const askOf = (request: FastifyRequest): Ask => ({
  orgId: paramOf(request, 'orgId'),
  actorId: personOf(request).id,
});

function keyOf(request: FastifyRequest): string {
  const parsed = IdempotencyKeySchema.safeParse(request.headers['idempotency-key']);
  if (!parsed.success) throw new ApiError('validation_failed');
  return parsed.data;
}

const answer = (reply: FastifyReply, status: number, run: RunDetail) =>
  send(reply, status, RunResponseSchema, { schemaVersion, run });

export function runRoutes(app: FastifyInstance, runs: RunService, guards: Guards): void {
  const { session, member, mutation, reading, perPerson, slowReading } = guards;
  const read = { onRequest: [session, reading, member('viewer')] };
  const write = { onRequest: [session, mutation, member('member')] };
  // The three that reach a machine share the limit.
  const order = {
    onRequest: [session, mutation, perPerson(20, '1 minute'), member('member')],
  };

  app.get('/organizations/:orgId/runs', read, async (request, reply) => {
    const query = parseQuery(RunListQuerySchema, request.query);
    const orgId = paramOf(request, 'orgId');
    const list = await slowReading(request, reply, () => runs.list(orgId, query));
    return send(reply, 200, RunListResponseSchema, { schemaVersion, runs: list });
  });

  app.get('/organizations/:orgId/runs/:runId', read, async (request, reply) => {
    const [orgId, runId] = [paramOf(request, 'orgId'), paramOf(request, 'runId')];
    return answer(reply, 200, await slowReading(request, reply, () => runs.get(orgId, runId)));
  });

  // 202: whether it is done is said later by the machine.
  app.post('/organizations/:orgId/tasks/:taskId/runs', order, async (request, reply) => {
    const key = keyOf(request);
    const body = parseBody(CreateRunRequestSchema, request.body);
    const run = await runs.create(askOf(request), paramOf(request, 'taskId'), key, body);
    return answer(reply, 202, run);
  });

  app.post('/organizations/:orgId/runs/:runId/messages', order, async (request, reply) => {
    const key = keyOf(request);
    const { message } = parseBody(SendRunMessageRequestSchema, request.body);
    const run = await runs.sendMessage(askOf(request), paramOf(request, 'runId'), key, message);
    return answer(reply, 202, run);
  });

  app.post('/organizations/:orgId/runs/:runId/cancel', order, async (request, reply) => {
    const key = keyOf(request);
    return answer(reply, 202, await runs.cancel(askOf(request), paramOf(request, 'runId'), key));
  });

  app.post('/organizations/:orgId/runs/:runId/attach', write, async (request, reply) => {
    const body = parseBody(AttachRunSessionRequestSchema, request.body);
    return answer(reply, 200, await runs.attach(askOf(request), paramOf(request, 'runId'), body));
  });

  app.post('/organizations/:orgId/runs/:runId/close', write, async (request, reply) => {
    const body = parseBody(CloseRunRequestSchema, request.body);
    return answer(reply, 200, await runs.close(askOf(request), paramOf(request, 'runId'), body));
  });
}
