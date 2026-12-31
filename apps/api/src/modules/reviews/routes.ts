import {
  CreateRepositoryRequestSchema,
  CreateTaskReferenceRequestSchema,
  PROTOCOL_VERSION,
  RepositoryListResponseSchema,
  RepositoryResponseSchema,
  TaskReviewResponseSchema,
} from '@crewboard/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Guards, paramOf, personOf } from '../../plugins/guards.js';
import { parseBody, send } from '../../plugins/http.js';
import type { ReferenceService } from './references.js';
import type { RepositoryService } from './repositories.js';

const schemaVersion = PROTOCOL_VERSION;

export function reviewRoutes(
  app: FastifyInstance,
  repositories: RepositoryService,
  references: ReferenceService,
  { session, member, mutation, reading }: Guards,
): void {
  const viewing = { onRequest: [session, reading, member('viewer')] };
  const writing = { onRequest: [session, mutation, member('member')] };
  const managing = { onRequest: [session, mutation, member('admin')] };
  const context = (request: FastifyRequest) =>
    [paramOf(request, 'orgId'), personOf(request).id] as const;

  const ofProject = '/organizations/:orgId/projects/:projectId/repositories';

  app.get(ofProject, viewing, async (request, reply) => {
    const list = await repositories.list(paramOf(request, 'orgId'), paramOf(request, 'projectId'));
    return send(reply, 200, RepositoryListResponseSchema, { schemaVersion, repositories: list });
  });

  app.post(ofProject, managing, async (request, reply) => {
    const { canonicalRemote } = parseBody(CreateRepositoryRequestSchema, request.body);
    const projectId = paramOf(request, 'projectId');
    const repository = await repositories.create(...context(request), projectId, canonicalRemote);
    return send(reply, 200, RepositoryResponseSchema, { schemaVersion, repository });
  });

  app.delete(`${ofProject}/:repositoryId`, managing, async (request, reply) => {
    const projectId = paramOf(request, 'projectId');
    await repositories.remove(...context(request), projectId, paramOf(request, 'repositoryId'));
    return reply.status(204).send();
  });

  const ofTask = '/organizations/:orgId/tasks/:taskId';

  app.get(`${ofTask}/review`, viewing, async (request, reply) => {
    const review = await references.read(paramOf(request, 'orgId'), paramOf(request, 'taskId'));
    return send(reply, 200, TaskReviewResponseSchema, { schemaVersion, ...review });
  });

  app.post(`${ofTask}/references`, writing, async (request, reply) => {
    const input = parseBody(CreateTaskReferenceRequestSchema, request.body);
    const review = await references.add(...context(request), paramOf(request, 'taskId'), input);
    return send(reply, 200, TaskReviewResponseSchema, { schemaVersion, ...review });
  });

  app.delete(`${ofTask}/references/:referenceId`, writing, async (request, reply) => {
    const taskId = paramOf(request, 'taskId');
    await references.remove(...context(request), taskId, paramOf(request, 'referenceId'));
    return reply.status(204).send();
  });
}
