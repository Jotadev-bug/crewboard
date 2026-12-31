import {
  CreateRepositoryRequestSchema,
  CreateTaskReferenceRequestSchema,
  GithubPullRequestDeliverySchema,
  GithubSignatureSchema,
  LIMITS,
  PROTOCOL_VERSION,
  RepositoryListResponseSchema,
  RepositoryResponseSchema,
  RepositoryWebhookResponseSchema,
  TaskReviewResponseSchema,
} from '@crewboard/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../../errors.js';
import { type Guards, paramOf, personOf } from '../../plugins/guards.js';
import { parseBody, parseQuery, send } from '../../plugins/http.js';
import type { ReferenceService } from './references.js';
import type { RepositoryService } from './repositories.js';
import type { DeliveryOutcome, WebhookService } from './webhook.js';

const schemaVersion = PROTOCOL_VERSION;

export function reviewRoutes(
  app: FastifyInstance,
  repositories: RepositoryService,
  references: ReferenceService,
  webhooks: WebhookService,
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

  app.get(
    `${ofProject}/:repositoryId/webhook`,
    { onRequest: [session, reading, member('admin')] },
    async (request, reply) => {
      const { id } = await repositories.find(
        paramOf(request, 'orgId'),
        paramOf(request, 'projectId'),
        paramOf(request, 'repositoryId'),
      );
      const webhook = await webhooks.readSettings(...context(request), id);
      return send(reply, 200, RepositoryWebhookResponseSchema, { schemaVersion, webhook });
    },
  );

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

function parseDelivery(body: Buffer) {
  let json: unknown;
  try {
    json = JSON.parse(body.toString('utf8'));
  } catch {
    throw new ApiError('validation_failed');
  }
  return parseQuery(GithubPullRequestDeliverySchema, json);
}

/** It must be registered in a scope of its own: there, a body is the bytes that were signed. */
export function githubWebhookRoutes(
  app: FastifyInstance,
  webhooks: WebhookService,
  { perIp }: Guards,
): void {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) =>
    done(null, body),
  );
  const isThere = async (request: FastifyRequest) => {
    if (!webhooks.isEnabled) throw new ApiError('not_found');
    paramOf(request, 'repositoryId');
  };

  app.post(
    '/webhooks/github/:repositoryId',
    { onRequest: [isThere, perIp(300, '1 minute')], bodyLimit: LIMITS.webhookBodyBytes },
    async (request, reply) => {
      const { body, headers } = request;
      const repositoryId = paramOf(request, 'repositoryId');
      // Nothing else of a delivery reaches the log.
      const log = (outcome: DeliveryOutcome | 'rejected') => {
        const delivery = String(headers['x-github-delivery'] ?? '').slice(0, 64);
        request.log.info({ event: 'github.delivery', delivery, repositoryId, outcome }, 'webhook');
      };
      if (!Buffer.isBuffer(body)) throw new ApiError('validation_failed');
      const signature = GithubSignatureSchema.safeParse(headers['x-hub-signature-256']);
      if (!signature.success || !webhooks.isSignedBy(repositoryId, body, signature.data)) {
        log('rejected');
        throw new ApiError('unauthenticated');
      }
      const isPullRequest = headers['x-github-event'] === 'pull_request';
      log(isPullRequest ? await webhooks.receive(repositoryId, parseDelivery(body)) : 'ignored');
      return reply.status(204).send();
    },
  );
}
