import {
  CommentListQuerySchema,
  CommentListResponseSchema,
  CommentResponseSchema,
  CreateCommentRequestSchema,
  CreateTaskRequestSchema,
  MoveTaskRequestSchema,
  PROTOCOL_VERSION,
  TaskResponseSchema,
  UpdateTaskRequestSchema,
} from '@crewboard/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Guards, paramOf, personOf } from '../../plugins/guards.js';
import { parseBody, parseQuery, send } from '../../plugins/http.js';
import type { CommentService } from './comments.js';
import type { TaskService } from './tasks.js';

const schemaVersion = PROTOCOL_VERSION;

/** As PostgreSQL returns them. Keeps null and undefined, which mean different things in a PATCH. */
const lower = <T extends string | null | undefined>(id: T) => (id ? (id.toLowerCase() as T) : id);

export function taskRoutes(
  app: FastifyInstance,
  tasks: TaskService,
  comments: CommentService,
  { session, member, mutation, reading }: Guards,
): void {
  const viewing = { onRequest: [session, reading, member('viewer')] };
  const writing = { onRequest: [session, mutation, member('member')] };
  const context = (request: FastifyRequest) =>
    [paramOf(request, 'orgId'), personOf(request).id] as const;

  app.post('/organizations/:orgId/projects/:projectId/tasks', writing, async (request, reply) => {
    const input = parseBody(CreateTaskRequestSchema, request.body);
    const task = await tasks.create(...context(request), paramOf(request, 'projectId'), {
      ...input,
      columnId: lower(input.columnId),
      assigneeUserId: lower(input.assigneeUserId),
    });
    return send(reply, 201, TaskResponseSchema, { schemaVersion, task });
  });

  app.get('/organizations/:orgId/tasks/:taskId', viewing, async (request, reply) => {
    const task = await tasks.read(paramOf(request, 'orgId'), paramOf(request, 'taskId'));
    return send(reply, 200, TaskResponseSchema, { schemaVersion, task });
  });

  app.patch('/organizations/:orgId/tasks/:taskId', writing, async (request, reply) => {
    const input = parseBody(UpdateTaskRequestSchema, request.body);
    const task = await tasks.update(...context(request), paramOf(request, 'taskId'), {
      ...input,
      assigneeUserId: lower(input.assigneeUserId),
    });
    return send(reply, 200, TaskResponseSchema, { schemaVersion, task });
  });

  app.post('/organizations/:orgId/tasks/:taskId/move', writing, async (request, reply) => {
    const input = parseBody(MoveTaskRequestSchema, request.body);
    const task = await tasks.move(...context(request), paramOf(request, 'taskId'), {
      ...input,
      columnId: lower(input.columnId),
      previousTaskId: lower(input.previousTaskId),
      nextTaskId: lower(input.nextTaskId),
    });
    return send(reply, 200, TaskResponseSchema, { schemaVersion, task });
  });

  app.get('/organizations/:orgId/tasks/:taskId/comments', viewing, async (request, reply) => {
    const { limit, before } = parseQuery(CommentListQuerySchema, request.query);
    const orgId = paramOf(request, 'orgId');
    const query = { limit, before: lower(before) };
    const page = await comments.list(orgId, paramOf(request, 'taskId'), query);
    return send(reply, 200, CommentListResponseSchema, { schemaVersion, ...page });
  });

  app.post('/organizations/:orgId/tasks/:taskId/comments', writing, async (request, reply) => {
    const { body } = parseBody(CreateCommentRequestSchema, request.body);
    const comment = await comments.create(...context(request), paramOf(request, 'taskId'), body);
    return send(reply, 201, CommentResponseSchema, { schemaVersion, comment });
  });
}
