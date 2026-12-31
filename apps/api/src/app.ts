import rateLimit from '@fastify/rate-limit';
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type RouteOptions,
} from 'fastify';
import { randomUUID } from 'node:crypto';
import type { Config } from './config.js';
import type { Db } from './database.js';
import { publicCodeOf, sendError } from './errors.js';
import { loggerOptions } from './logging.js';
import { createAccountService } from './modules/auth/accounts.js';
import { authRoutes } from './modules/auth/routes.js';
import { createListener } from './modules/events/listener.js';
import { eventRoutes } from './modules/events/routes.js';
import { createEventStreams, type StreamTimings } from './modules/events/streams.js';
import { createDeviceService } from './modules/hosts/devices.js';
import { createGrantService } from './modules/hosts/grants.js';
import { createHostService } from './modules/hosts/hosts.js';
import { connectorRoutes, hostRoutes } from './modules/hosts/routes.js';
import { createInvitationService } from './modules/organizations/invitations.js';
import { createMemberService } from './modules/organizations/members.js';
import { organizationRoutes } from './modules/organizations/routes.js';
import { createProjectService } from './modules/projects/projects.js';
import { projectRoutes } from './modules/projects/routes.js';
import { createReferenceService } from './modules/reviews/references.js';
import { createRepositoryService } from './modules/reviews/repositories.js';
import { githubWebhookRoutes, reviewRoutes } from './modules/reviews/routes.js';
import { createWebhookService } from './modules/reviews/webhook.js';
import { createCommandQueue } from './modules/runs/queue.js';
import { runRoutes } from './modules/runs/routes.js';
import { createRunService } from './modules/runs/runs.js';
import { sessionRoutes } from './modules/sessions/routes.js';
import { createSessionService } from './modules/sessions/sessions.js';
import { createCommentService } from './modules/tasks/comments.js';
import { taskRoutes } from './modules/tasks/routes.js';
import { createTaskService } from './modules/tasks/tasks.js';
import { createGuards } from './plugins/guards.js';
import { closePromptly } from './plugins/close.js';
import { configureHttp } from './plugins/http.js';

export interface AppOptions {
  config: Config;
  db: Db;
  logStream?: { write(line: string): void };
  /** Lets a test see every route that exists, including those added later. */
  onRoute?: (route: RouteOptions) => void;
  /** So that a test does not have to wait for a heartbeat. */
  streamTimings?: Partial<StreamTimings>;
  /** How long a connector waits for a command. */
  claimWaitMs?: number;
}

export async function buildApp(options: AppOptions) {
  const { config, db, logStream, onRoute, streamTimings, claimWaitMs } = options;
  const app: FastifyInstance = Fastify({
    logger: loggerOptions(config.logLevel, logStream),
    genReqId: () => randomUUID(),
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    // It decides request.ip and, with it, the rate limits.
    trustProxy: config.trustedProxies.length > 0 ? config.trustedProxies : false,
    // Such as a URL that cannot be decoded. They happen before any hook.
    frameworkErrors: (error, request, reply) => {
      sendError(reply as FastifyReply, publicCodeOf(error), request.id);
    },
  });
  if (onRoute) app.addHook('onRoute', onRoute);
  app.decorateRequest('person', null);
  app.decorateRequest('sessionId', null);
  app.decorateRequest('memberRole', null);
  app.decorateRequest('device', null);
  configureHttp(app, config.publicOrigin);
  closePromptly(app);
  await app.register(rateLimit, { global: false });

  const accounts = createAccountService({
    db,
    publicOrigin: config.publicOrigin,
    authSecret: config.authSecret,
    registrationMode: config.registrationMode,
    logLibraryErrors: (level, errors) => {
      const [err] = errors;
      app.log.error({ event: 'auth.library', libraryLevel: level, err }, 'better-auth');
    },
    onSweepFailed: (userId, err) =>
      app.log.error({ event: 'auth.session_sweep_failed', userId, err }, 'sessions left open'),
  });
  const devices = createDeviceService(db, config.deviceOfflineAfterSeconds);
  const guards = createGuards(app, db, accounts, devices);
  const hosts = createHostService(db, config.deviceOfflineAfterSeconds);
  const members = createMemberService(db);
  const invitations = createInvitationService(db, config.publicOrigin);

  const projects = createProjectService(db);
  const tasks = createTaskService(db);
  const comments = createCommentService(db);
  const sessions = createSessionService(db, config.deviceOfflineAfterSeconds);

  const repositories = createRepositoryService(db, config.githubHost);
  const references = createReferenceService(db);
  const webhooks = createWebhookService(db, config.publicOrigin, config.githubWebhookKey);

  const runs = createRunService(db, config.deviceOfflineAfterSeconds);

  const listener = createListener(config.databaseUrl, (err) =>
    app.log.warn({ event: 'events.listener_lost', err }, 'events will arrive later'),
  );
  const streams = createEventStreams(db, config.databaseUrl, listener, app.log, streamTimings);
  const queue = createCommandQueue(db, listener, claimWaitMs);
  // Before the server stops listening: it waits for the connections that are open.
  app.addHook('preClose', async () => {
    queue.close();
    await Promise.all([streams.close(), listener.close()]);
  });

  await app.register(
    async (api) => {
      authRoutes(api, accounts, guards);
      organizationRoutes(api, members, invitations, guards);
      projectRoutes(api, projects, guards);
      taskRoutes(api, tasks, comments, guards);
      eventRoutes(api, streams, guards);
      hostRoutes(api, hosts, createGrantService(db), guards);
      sessionRoutes(api, sessions, guards);
      runRoutes(api, runs, guards);
      reviewRoutes(api, repositories, references, webhooks, guards);
      await api.register(async (scope) => githubWebhookRoutes(scope, webhooks, guards));
      connectorRoutes(api, devices, queue, guards);
    },
    { prefix: '/api/v1' },
  );
  return app;
}
