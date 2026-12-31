import {
  BoardSnapshotSchema,
  CreateColumnRequestSchema,
  CreateProjectRequestSchema,
  DeleteColumnRequestSchema,
  ProjectListResponseSchema,
  ProjectResponseSchema,
  PROTOCOL_VERSION,
  RenameColumnRequestSchema,
  ReorderColumnsRequestSchema,
  UpdateProjectRequestSchema,
} from '@crewboard/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Guards, paramOf, personOf } from '../../plugins/guards.js';
import { parseBody, send } from '../../plugins/http.js';
import type { ProjectService } from './projects.js';

const schemaVersion = PROTOCOL_VERSION;

export function projectRoutes(
  app: FastifyInstance,
  projects: ProjectService,
  { session, member, mutation, reading, atOnce, slowReading }: Guards,
): void {
  const viewing = { onRequest: [session, reading, member('viewer')] };
  const managing = { onRequest: [session, mutation, member('admin')] };
  /** Each one holds a connection for longer than any other read. They also count as slow. */
  const readingBoard = atOnce(3);
  const context = (request: FastifyRequest) =>
    [paramOf(request, 'orgId'), personOf(request).id] as const;

  app.get('/organizations/:orgId/projects', viewing, async (request, reply) => {
    const list = await projects.list(paramOf(request, 'orgId'));
    return send(reply, 200, ProjectListResponseSchema, { schemaVersion, projects: list });
  });

  app.post('/organizations/:orgId/projects', managing, async (request, reply) => {
    const input = parseBody(CreateProjectRequestSchema, request.body);
    const created = await projects.create(...context(request), input);
    return send(reply, 201, ProjectResponseSchema, { schemaVersion, ...created });
  });

  app.patch('/organizations/:orgId/projects/:projectId', managing, async (request, reply) => {
    const input = parseBody(UpdateProjectRequestSchema, request.body);
    const projectId = paramOf(request, 'projectId');
    const changed = await projects.update(...context(request), projectId, input);
    return send(reply, 200, ProjectResponseSchema, { schemaVersion, ...changed });
  });

  app.post(
    '/organizations/:orgId/projects/:projectId/columns',
    managing,
    async (request, reply) => {
      const input = parseBody(CreateColumnRequestSchema, request.body);
      const projectId = paramOf(request, 'projectId');
      const changed = await projects.createColumn(...context(request), projectId, input);
      return send(reply, 201, ProjectResponseSchema, { schemaVersion, ...changed });
    },
  );

  app.patch(
    '/organizations/:orgId/projects/:projectId/columns/:columnId',
    managing,
    async (request, reply) => {
      const input = parseBody(RenameColumnRequestSchema, request.body);
      const changed = await projects.renameColumn(
        ...context(request),
        paramOf(request, 'projectId'),
        paramOf(request, 'columnId'),
        input,
      );
      return send(reply, 200, ProjectResponseSchema, { schemaVersion, ...changed });
    },
  );

  app.post(
    '/organizations/:orgId/projects/:projectId/columns/reorder',
    managing,
    async (request, reply) => {
      const { expectedVersion, columnIds } = parseBody(ReorderColumnsRequestSchema, request.body);
      const changed = await projects.reorderColumns(
        ...context(request),
        paramOf(request, 'projectId'),
        { expectedVersion, columnIds: columnIds.map((id) => id.toLowerCase()) },
      );
      return send(reply, 200, ProjectResponseSchema, { schemaVersion, ...changed });
    },
  );

  app.post(
    '/organizations/:orgId/projects/:projectId/columns/:columnId/delete',
    managing,
    async (request, reply) => {
      const { expectedVersion } = parseBody(DeleteColumnRequestSchema, request.body);
      const changed = await projects.deleteColumn(
        ...context(request),
        paramOf(request, 'projectId'),
        paramOf(request, 'columnId'),
        expectedVersion,
      );
      return send(reply, 200, ProjectResponseSchema, { schemaVersion, ...changed });
    },
  );

  app.get('/organizations/:orgId/projects/:projectId/board', viewing, async (request, reply) => {
    const orgId = paramOf(request, 'orgId');
    const projectId = paramOf(request, 'projectId');
    const board = await slowReading(request, reply, () =>
      readingBoard(request, reply, () => projects.board(orgId, projectId)),
    );
    return send(reply, 200, BoardSnapshotSchema, { schemaVersion, ...board });
  });
}
