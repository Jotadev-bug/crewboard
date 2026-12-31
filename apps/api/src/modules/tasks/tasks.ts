import { ACTIVE_RUN_STATES, boardColumns, runs, tasks } from '@crewboard/database';
import {
  canTransitionTask,
  type CreateTaskRequest,
  LIMITS,
  type MoveTaskRequest,
  type ReviewDecision,
  type Task,
  type TaskState,
  type UpdateTaskRequest,
} from '@crewboard/protocol';
import { and, asc, count, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type NewEvent, recordEvents } from '../events/record.js';
import { lockActor, lockOrganization } from '../organizations/locks.js';
import { columnsOf, lockProject } from '../projects/projects.js';
import { type Place, placeAt, type Placed } from './position.js';

const fields = {
  id: tasks.id,
  projectId: tasks.projectId,
  columnId: tasks.columnId,
  title: tasks.title,
  description: tasks.description,
  priority: tasks.priority,
  assigneeUserId: tasks.assigneeUserId,
  version: tasks.version,
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
  archivedAt: tasks.archivedAt,
};

type TaskRow = Omit<Task, 'createdAt' | 'updatedAt' | 'archivedAt'> & {
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
};

const toTask = (row: TaskRow): Task => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  archivedAt: row.archivedAt?.toISOString() ?? null,
});

const isTask = (orgId: string, taskId: string) => and(eq(tasks.orgId, orgId), eq(tasks.id, taskId));

/** What a person decides by moving a task (ADR-012, point 4). Undefined if it is not a review. */
function decisionOf(from: TaskState, to: TaskState): ReviewDecision | undefined {
  if (from !== 'InReview') return undefined;
  if (to === 'Done') return 'accepted';
  return to === 'InProgress' ? 'changes_requested' : undefined;
}

/** Without locking. The project of a task never changes; its column does. */
export async function findTask(db: Queryable, orgId: string, taskId: string): Promise<TaskRow> {
  const [row] = await db.select(fields).from(tasks).where(isTask(orgId, taskId));
  if (!row) throw new ApiError('not_found');
  return row;
}

/**
 * What sessions, runs and references lock before anything else. While it lasts, nobody else links the
 * task, asks for a run of it, changes its references or archives it.
 */
export async function lockTask(tx: Tx, orgId: string, actorId: string, taskId: string) {
  await lockActor(tx, orgId, actorId, 'member');
  const { projectId } = await findTask(tx, orgId, taskId);
  const project = await lockProject(tx, orgId, projectId, 'share');
  const [task] = await tx
    .select(fields)
    .from(tasks)
    .where(isTask(orgId, taskId))
    .for('no key update');
  if (!task) throw new ApiError('not_found');
  return { ...task, isArchived: Boolean(project.archivedAt ?? task.archivedAt) };
}

/** Cards of a column in order, without the archived ones or `exceptId`. */
async function cardsOf(
  tx: Tx,
  orgId: string,
  columnId: string,
  exceptId?: string,
): Promise<Placed[]> {
  return tx
    .select({ id: tasks.id, position: tasks.position })
    .from(tasks)
    .where(
      and(
        eq(tasks.orgId, orgId),
        eq(tasks.columnId, columnId),
        isNull(tasks.archivedAt),
        exceptId === undefined ? undefined : ne(tasks.id, exceptId),
      ),
    )
    .orderBy(asc(tasks.position), asc(tasks.id));
}

/**
 * Locks by id, in one go, every task that the change writes: the one that asks for a place and those
 * that make room for it. Removing a member locks many tasks too, in the same order.
 */
async function lockTasks(
  tx: Tx,
  orgId: string,
  place: Place | null,
  taskId?: string,
): Promise<TaskRow | undefined> {
  const ids = [...(taskId ? [taskId] : []), ...(place?.moved.map(({ id }) => id) ?? [])];
  if (ids.length === 0) return undefined;
  const rows = await tx
    .select(fields)
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), inArray(tasks.id, ids)))
    .orderBy(asc(tasks.id))
    .for('no key update');
  return rows.find(({ id }) => id === taskId);
}

/** Their order stays the same, so neither their version nor their date changes. */
async function makeRoom(tx: Tx, orgId: string, { moved }: Place): Promise<void> {
  if (moved.length === 0) return;
  await tx.execute(sql`
    update ${tasks} set position = moved.position
      from unnest(
             ${sql.param(moved.map(({ id }) => id))}::uuid[],
             ${sql.param(moved.map(({ position }) => position))}::int[]
           ) as moved (id, position)
     where ${tasks.orgId} = ${orgId} and ${tasks.id} = moved.id`);
}

/** Exact while the caller holds the project with `no key update`. */
async function assertBoardHasRoom(tx: Tx, orgId: string, projectId: string): Promise<void> {
  const [shown] = await tx
    .select({ total: count() })
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.projectId, projectId), isNull(tasks.archivedAt)));
  if ((shown?.total ?? 0) >= LIMITS.tasksPerBoard) throw new ApiError('limit_reached');
}

/** Exact while the caller holds the organization. */
async function assertOrganizationHasRoom(tx: Tx, orgId: string): Promise<void> {
  const [existing] = await tx.select({ total: count() }).from(tasks).where(eq(tasks.orgId, orgId));
  if ((existing?.total ?? 0) >= LIMITS.tasksPerOrganization) throw new ApiError('limit_reached');
}

/** Whoever creates a run (DEV-014) must lock its task first, or it could be archived meanwhile. */
async function assertNoActiveRun(tx: Tx, orgId: string, taskId: string): Promise<void> {
  const active = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.orgId, orgId),
        eq(runs.taskId, taskId),
        inArray(runs.state, [...ACTIVE_RUN_STATES]),
      ),
    )
    .limit(1);
  if (active.length > 0) throw new ApiError('active_run_exists');
}

export type TaskService = ReturnType<typeof createTaskService>;

/** Identifiers must arrive in lower case, as PostgreSQL returns them. */
export function createTaskService(db: Db) {
  /** Last step of every change. */
  const finish = async (
    tx: Tx,
    orgId: string,
    actorId: string,
    row: TaskRow | undefined,
    type: 'task.created' | 'task.updated' | 'task.moved',
  ): Promise<Task> => {
    if (!row) throw new Error('The task was not written');
    const { id: resourceId, projectId, version, columnId } = row;
    const event: NewEvent =
      type === 'task.moved'
        ? { type, resourceId, payload: { projectId, version, columnId } }
        : { type, resourceId, payload: { projectId, version } };
    await recordEvents(tx, orgId, { kind: 'user', id: actorId }, [event]);
    return toTask(row);
  };

  return {
    async read(orgId: string, taskId: string): Promise<Task> {
      return toTask(await findTask(db, orgId, taskId));
    },

    async create(
      orgId: string,
      actorId: string,
      projectId: string,
      input: CreateTaskRequest,
    ): Promise<Task> {
      const { title, description, priority, assigneeUserId } = input;
      return inTransaction(db, async (tx) => {
        const others = assigneeUserId ? [assigneeUserId] : [];
        await lockOrganization(tx, orgId);
        const roles = await lockActor(tx, orgId, actorId, 'member', others);
        const project = await lockProject(tx, orgId, projectId, 'no key update');
        const columns = await columnsOf(tx, orgId, projectId);
        const column = input.columnId
          ? columns.find(({ id }) => id === input.columnId)
          : columns.find(({ kind }) => kind === 'Todo');
        if (!column) throw new ApiError('not_found');
        if (project.archivedAt) throw new ApiError('resource_archived');
        await assertBoardHasRoom(tx, orgId, projectId);
        await assertOrganizationHasRoom(tx, orgId);
        if (column.kind !== 'Todo') throw new ApiError('invalid_transition');
        if (assigneeUserId && !roles.has(assigneeUserId)) {
          throw new ApiError('assignee_not_member');
        }

        const cards = await cardsOf(tx, orgId, column.id);
        const place = placeAt(cards, cards.length);
        await lockTasks(tx, orgId, place);
        await makeRoom(tx, orgId, place);
        const [created] = await tx
          .insert(tasks)
          .values({
            orgId,
            projectId,
            columnId: column.id,
            title,
            description,
            priority,
            assigneeUserId,
            position: place.position,
          })
          .returning(fields);
        return finish(tx, orgId, actorId, created, 'task.created');
      });
    },

    async update(
      orgId: string,
      actorId: string,
      taskId: string,
      { expectedVersion, archived, ...input }: UpdateTaskRequest,
    ): Promise<Task> {
      const { title, description, priority, assigneeUserId } = input;
      const wanted = { title, description, priority, assigneeUserId };
      const isOnlyUnarchiving =
        archived === false && Object.values(wanted).every((value) => value === undefined);
      return inTransaction(db, async (tx) => {
        const others = assigneeUserId ? [assigneeUserId] : [];
        const roles = await lockActor(tx, orgId, actorId, 'member', others);
        const { projectId } = await findTask(tx, orgId, taskId);
        const strength = archived === false ? 'no key update' : 'share';
        const project = await lockProject(tx, orgId, projectId, strength);
        // With that lock nobody else moves cards, so the end of the column stays where it is.
        let place: Place | null = null;
        if (archived === false) {
          const { columnId } = await findTask(tx, orgId, taskId);
          const cards = await cardsOf(tx, orgId, columnId, taskId);
          place = placeAt(cards, cards.length);
        }
        const task = await lockTasks(tx, orgId, place, taskId);
        if (!task) throw new ApiError('not_found');
        const wasArchived = task.archivedAt !== null;
        if (project.archivedAt || (wasArchived && !isOnlyUnarchiving)) {
          throw new ApiError('resource_archived');
        }
        if (task.version !== expectedVersion) throw new ApiError('version_conflict');
        const isUnarchiving = wasArchived && archived === false;
        if (isUnarchiving) await assertBoardHasRoom(tx, orgId, projectId);
        if (assigneeUserId && !roles.has(assigneeUserId)) {
          throw new ApiError('assignee_not_member');
        }
        if (archived) await assertNoActiveRun(tx, orgId, taskId);

        const changes = Object.fromEntries(
          Object.entries(wanted).filter(
            ([key, value]) => value !== undefined && value !== task[key as keyof typeof wanted],
          ),
        );
        if (Object.keys(changes).length === 0 && !archived && !isUnarchiving) return toTask(task);
        if (isUnarchiving && place) await makeRoom(tx, orgId, place);
        const [changed] = await tx
          .update(tasks)
          .set({
            ...changes,
            ...(archived && { archivedAt: sql`now()` }),
            ...(isUnarchiving && place && { archivedAt: null, position: place.position }),
            version: sql`${tasks.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(isTask(orgId, taskId))
          .returning(fields);
        return finish(tx, orgId, actorId, changed, 'task.updated');
      });
    },

    /** docs/protocol/rest.md, "Mover una tarjeta". */
    async move(
      orgId: string,
      actorId: string,
      taskId: string,
      { expectedVersion, columnId, previousTaskId, nextTaskId }: MoveTaskRequest,
    ): Promise<Task> {
      return inTransaction(db, async (tx) => {
        await lockActor(tx, orgId, actorId, 'member');
        const { projectId } = await findTask(tx, orgId, taskId);
        const project = await lockProject(tx, orgId, projectId, 'share');
        // Read again: before that lock, the column could still be deleted.
        const { columnId: sourceId } = await findTask(tx, orgId, taskId);
        const columns = await tx
          .select({ id: boardColumns.id, kind: boardColumns.kind })
          .from(boardColumns)
          .where(
            and(
              eq(boardColumns.orgId, orgId),
              eq(boardColumns.projectId, projectId),
              inArray(boardColumns.id, [sourceId, columnId]),
            ),
          )
          .orderBy(asc(boardColumns.id))
          .for('no key update');
        const target = columns.find(({ id }) => id === columnId);
        const source = columns.find(({ id }) => id === sourceId);
        if (!target || !source) throw new ApiError('not_found');

        // Positions only change under the lock of their column, so the place can be chosen before
        // locking the tasks. The neighbors are the last thing to be reported.
        const cards = await cardsOf(tx, orgId, columnId, taskId);
        const index = previousTaskId ? cards.findIndex(({ id }) => id === previousTaskId) + 1 : 0;
        const areTogether =
          (previousTaskId === null || index > 0) && (cards[index]?.id ?? null) === nextTaskId;
        const place = areTogether ? placeAt(cards, index) : null;

        const task = await lockTasks(tx, orgId, place, taskId);
        if (!task) throw new ApiError('not_found');
        if (project.archivedAt || task.archivedAt) throw new ApiError('resource_archived');
        // Someone moved it while this waited for its old column.
        const hasMoved = task.columnId !== sourceId;
        if (task.version !== expectedVersion || hasMoved) throw new ApiError('version_conflict');
        if (source.kind !== target.kind && !canTransitionTask(source.kind, target.kind)) {
          throw new ApiError('invalid_transition');
        }
        if (!place) throw new ApiError('stale_neighbors');

        const decision = decisionOf(source.kind, target.kind);
        await makeRoom(tx, orgId, place);
        const [moved] = await tx
          .update(tasks)
          .set({
            columnId,
            position: place.position,
            ...(decision && {
              reviewDecision: decision,
              reviewedBy: actorId,
              reviewedAt: sql`now()`,
            }),
            version: sql`${tasks.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(isTask(orgId, taskId))
          .returning(fields);
        return finish(tx, orgId, actorId, moved, 'task.moved');
      });
    },
  };
}
