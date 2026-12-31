import { boardColumns, orgEventCursors, projects, tasks } from '@crewboard/database';
import {
  type BoardColumn,
  type BoardSnapshot,
  type CreateColumnRequest,
  type CreateProjectRequest,
  LIMITS,
  type Project,
  TASK_STATES,
  type TaskState,
  type UpdateProjectRequest,
} from '@crewboard/protocol';
import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, recordEvents } from '../events/record.js';
import { lockActor, lockOrganization } from '../organizations/locks.js';

/** In the language of the web. Whoever administers the project can rename them. */
const COLUMN_NAMES: Record<TaskState, string> = {
  Todo: 'Por hacer',
  Ready: 'Lista para empezar',
  InProgress: 'En curso',
  NeedsInput: 'Espera respuesta',
  Blocked: 'Bloqueada',
  InReview: 'En revisión',
  Done: 'Hecha',
};

const fields = {
  id: projects.id,
  name: projects.name,
  description: projects.description,
  version: projects.version,
  createdAt: projects.createdAt,
  archivedAt: projects.archivedAt,
};

type ProjectRow = Omit<Project, 'createdAt' | 'archivedAt'> & {
  createdAt: Date;
  archivedAt: Date | null;
};

const toProject = (row: ProjectRow): Project => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  archivedAt: row.archivedAt?.toISOString() ?? null,
});

const isProject = (orgId: string, projectId: string) =>
  and(eq(projects.orgId, orgId), eq(projects.id, projectId));

const isColumn = (orgId: string, projectId: string, columnId: string) =>
  and(
    eq(boardColumns.orgId, orgId),
    eq(boardColumns.projectId, projectId),
    eq(boardColumns.id, columnId),
  );

/**
 * `share` keeps the project and its columns as they are. `no key update` also stops whoever holds
 * `share`: it is for changing them and for adding tasks to the board, which are counted.
 */
export async function lockProject(
  tx: Tx,
  orgId: string,
  projectId: string,
  strength: 'share' | 'no key update',
): Promise<ProjectRow> {
  const [row] = await tx
    .select(fields)
    .from(projects)
    .where(isProject(orgId, projectId))
    .for(strength);
  if (!row) throw new ApiError('not_found');
  return row;
}

/** Without locking. */
export async function findProject(
  db: Queryable,
  orgId: string,
  projectId: string,
): Promise<ProjectRow> {
  const [row] = await db.select(fields).from(projects).where(isProject(orgId, projectId));
  if (!row) throw new ApiError('not_found');
  return row;
}

/** In board order. */
export async function columnsOf(
  db: Queryable,
  orgId: string,
  projectId: string,
): Promise<BoardColumn[]> {
  return db
    .select({ id: boardColumns.id, name: boardColumns.name, kind: boardColumns.kind })
    .from(boardColumns)
    .where(and(eq(boardColumns.orgId, orgId), eq(boardColumns.projectId, projectId)))
    .orderBy(asc(boardColumns.position), asc(boardColumns.id));
}

interface ProjectAndColumns {
  project: Project;
  columns: BoardColumn[];
}

interface Change {
  orgId: string;
  actorId: string;
  projectId: string;
  expectedVersion: number;
  /** The one to change. It must exist, and that is checked before the version. */
  columnId?: string;
  /** The only thing that an archived project admits. */
  isUnarchiving?: boolean;
}

interface Before {
  project: ProjectRow;
  columns: BoardColumn[];
}

export type ProjectService = ReturnType<typeof createProjectService>;

export function createProjectService(db: Db) {
  /**
   * `apply` returns the new values of the project, or null if everything stays the same. Any other
   * result raises the version, which also covers the columns.
   */
  const change = (
    { orgId, actorId, projectId, expectedVersion, columnId, isUnarchiving = false }: Change,
    apply: (
      tx: Tx,
      before: Before,
    ) => Promise<{ name?: string; description?: string; archived?: boolean } | null>,
  ): Promise<ProjectAndColumns> =>
    inTransaction(db, async (tx) => {
      await lockActor(tx, orgId, actorId, 'admin');
      const project = await lockProject(tx, orgId, projectId, 'no key update');
      const columns = await columnsOf(tx, orgId, projectId);
      if (columnId !== undefined && !columns.some(({ id }) => id === columnId)) {
        throw new ApiError('not_found');
      }
      if (project.archivedAt && !isUnarchiving) throw new ApiError('resource_archived');
      if (project.version !== expectedVersion) throw new ApiError('version_conflict');

      const changes = await apply(tx, { project, columns });
      if (!changes) return { project: toProject(project), columns };
      const { archived, ...texts } = changes;
      const [changed] = await tx
        .update(projects)
        .set({
          ...texts,
          ...(archived !== undefined && { archivedAt: archived ? sql`now()` : null }),
          version: sql`${projects.version} + 1`,
        })
        .where(isProject(orgId, projectId))
        .returning(fields);
      if (!changed) throw new Error('The locked project is not there');
      const after = await columnsOf(tx, orgId, projectId);
      await recordEvents(tx, orgId, { kind: 'user', id: actorId }, [
        {
          type: 'project.updated',
          resourceId: projectId,
          payload: { version: changed.version },
        },
      ]);
      return { project: toProject(changed), columns: after };
    });

  return {
    async list(orgId: string): Promise<Project[]> {
      const rows = await db
        .select(fields)
        .from(projects)
        .where(eq(projects.orgId, orgId))
        .orderBy(asc(sql`lower(${projects.name})`), asc(projects.id));
      return rows.map(toProject);
    },

    async create(
      orgId: string,
      actorId: string,
      { name, description }: CreateProjectRequest,
    ): Promise<ProjectAndColumns> {
      const actor: Actor = { kind: 'user', id: actorId };
      return inTransaction(db, async (tx) => {
        await lockOrganization(tx, orgId);
        await lockActor(tx, orgId, actorId, 'admin');
        // Archived ones too: the list includes them and they can come back.
        const [existing] = await tx
          .select({ total: count() })
          .from(projects)
          .where(eq(projects.orgId, orgId));
        if ((existing?.total ?? 0) >= LIMITS.projectsPerOrganization) {
          throw new ApiError('limit_reached');
        }
        const [project] = await tx
          .insert(projects)
          .values({ orgId, name, description })
          .returning(fields);
        if (!project) throw new Error('The project was not inserted');
        await tx.insert(boardColumns).values(
          TASK_STATES.map((kind, i) => ({
            orgId,
            projectId: project.id,
            name: COLUMN_NAMES[kind],
            kind,
            position: i + 1,
          })),
        );
        const columns = await columnsOf(tx, orgId, project.id);
        await recordEvents(tx, orgId, actor, [
          {
            type: 'project.created',
            resourceId: project.id,
            payload: { version: project.version },
          },
        ]);
        return { project: toProject(project), columns };
      });
    },

    async update(
      orgId: string,
      actorId: string,
      projectId: string,
      { expectedVersion, name, description, archived }: UpdateProjectRequest,
    ): Promise<ProjectAndColumns> {
      const isUnarchiving = archived === false && name === undefined && description === undefined;
      return change(
        { orgId, actorId, projectId, expectedVersion, isUnarchiving },
        async (_tx, { project }) => {
          const changes = {
            ...(name !== undefined && name !== project.name && { name }),
            ...(description !== undefined &&
              description !== project.description && { description }),
            ...(archived !== undefined &&
              archived !== (project.archivedAt !== null) && { archived }),
          };
          return Object.keys(changes).length > 0 ? changes : null;
        },
      );
    },

    async createColumn(
      orgId: string,
      actorId: string,
      projectId: string,
      { expectedVersion, name, kind }: CreateColumnRequest,
    ): Promise<ProjectAndColumns> {
      return change({ orgId, actorId, projectId, expectedVersion }, async (tx, { columns }) => {
        if (columns.length >= LIMITS.columnsPerProject) throw new ApiError('limit_reached');
        const [last] = await tx
          .select({ position: sql<number>`coalesce(max(${boardColumns.position}), 0)` })
          .from(boardColumns)
          .where(and(eq(boardColumns.orgId, orgId), eq(boardColumns.projectId, projectId)));
        // Without gaps, unlike the tasks: there are few and reordering writes them all.
        const position = (last?.position ?? 0) + 1;
        await tx.insert(boardColumns).values({ orgId, projectId, name, kind, position });
        return {};
      });
    },

    async renameColumn(
      orgId: string,
      actorId: string,
      projectId: string,
      columnId: string,
      { expectedVersion, name }: { expectedVersion: number; name: string },
    ): Promise<ProjectAndColumns> {
      return change(
        { orgId, actorId, projectId, expectedVersion, columnId },
        async (tx, { columns }) => {
          if (columns.find(({ id }) => id === columnId)?.name === name) return null;
          await tx
            .update(boardColumns)
            .set({ name })
            .where(isColumn(orgId, projectId, columnId));
          return {};
        },
      );
    },

    async reorderColumns(
      orgId: string,
      actorId: string,
      projectId: string,
      { expectedVersion, columnIds }: { expectedVersion: number; columnIds: string[] },
    ): Promise<ProjectAndColumns> {
      return change({ orgId, actorId, projectId, expectedVersion }, async (tx, { columns }) => {
        const wanted = new Set(columnIds);
        const isSameSet =
          columnIds.length === columns.length && columns.every(({ id }) => wanted.has(id));
        // The caller did not know about a column, or about its deletion.
        if (!isSameSet) throw new ApiError('version_conflict');
        if (columns.every(({ id }, i) => id === columnIds[i])) return null;
        await tx.execute(sql`
          update ${boardColumns} set position = wanted.position
            from unnest(${sql.param(columnIds)}::uuid[]) with ordinality as wanted (id, position)
           where ${boardColumns.orgId} = ${orgId}
             and ${boardColumns.projectId} = ${projectId}
             and ${boardColumns.id} = wanted.id`);
        return {};
      });
    },

    async deleteColumn(
      orgId: string,
      actorId: string,
      projectId: string,
      columnId: string,
      expectedVersion: number,
    ): Promise<ProjectAndColumns> {
      return change(
        { orgId, actorId, projectId, expectedVersion, columnId },
        async (tx, { columns }) => {
          const isInColumn = and(eq(tasks.orgId, orgId), eq(tasks.columnId, columnId));
          const [shown] = await tx
            .select({ total: count() })
            .from(tasks)
            .where(and(isInColumn, isNull(tasks.archivedAt)));
          if ((shown?.total ?? 0) > 0) throw new ApiError('column_not_empty');
          const kind = columns.find(({ id }) => id === columnId)?.kind;
          const heir = columns.find((column) => column.kind === kind && column.id !== columnId);
          if (!heir) throw new ApiError('last_column_of_kind');

          // By id, like everyone else: someone may be removing the assignee of several of them.
          const archived = tx
            .select({ id: tasks.id })
            .from(tasks)
            .where(and(isInColumn, isNotNull(tasks.archivedAt)))
            .orderBy(asc(tasks.id))
            .for('no key update');
          await tx
            .update(tasks)
            .set({
              columnId: heir.id,
              version: sql`${tasks.version} + 1`,
              updatedAt: sql`now()`,
            })
            .where(and(eq(tasks.orgId, orgId), inArray(tasks.id, archived)));
          await tx.delete(boardColumns).where(isColumn(orgId, projectId, columnId));
          return {};
        },
      );
    },

    /** The cursor and the content come from the same snapshot (ADR-003, point 4). */
    async board(orgId: string, projectId: string): Promise<Omit<BoardSnapshot, 'schemaVersion'>> {
      return db.transaction(
        async (tx) => {
          const [cursor] = await tx
            .select({ last: orgEventCursors.lastCursor })
            .from(orgEventCursors)
            .where(eq(orgEventCursors.orgId, orgId));
          if (!cursor) throw new Error('The organization has no event cursor');
          const [project] = await tx
            .select(fields)
            .from(projects)
            .where(isProject(orgId, projectId));
          if (!project) throw new ApiError('not_found');
          const columns = await columnsOf(tx, orgId, projectId);
          const cards = await tx
            .select({
              id: tasks.id,
              columnId: tasks.columnId,
              title: tasks.title,
              priority: tasks.priority,
              assigneeUserId: tasks.assigneeUserId,
              version: tasks.version,
              updatedAt: tasks.updatedAt,
            })
            .from(tasks)
            .where(
              and(eq(tasks.orgId, orgId), eq(tasks.projectId, projectId), isNull(tasks.archivedAt)),
            )
            .orderBy(asc(tasks.columnId), asc(tasks.position), asc(tasks.id));
          return {
            cursor: String(cursor.last),
            project: toProject(project),
            columns,
            tasks: cards.map((card) => ({ ...card, updatedAt: card.updatedAt.toISOString() })),
          };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },
  };
}
