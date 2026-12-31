import { repositories, reviewRefs, tasks, users } from '@crewboard/database';
import {
  type CreateTaskReferenceRequest,
  LIMITS,
  parsePullRequestUrl,
  type TaskReference,
  taskReferenceUrl,
  type TaskReviewResponse,
} from '@crewboard/protocol';
import { and, asc, eq } from 'drizzle-orm';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { recordEvents } from '../events/record.js';
import { findTask, lockTask } from '../tasks/tasks.js';

type Review = Omit<TaskReviewResponse, 'schemaVersion'>;

const fields = {
  id: reviewRefs.id,
  repositoryId: reviewRefs.repositoryId,
  canonicalRemote: repositories.canonicalRemote,
  kind: reviewRefs.kind,
  value: reviewRefs.value,
  prState: reviewRefs.prState,
  prUpdatedAt: reviewRefs.prUpdatedAt,
  createdAt: reviewRefs.createdAt,
};

type ReferenceRow = Pick<
  typeof reviewRefs.$inferSelect,
  'id' | 'repositoryId' | 'kind' | 'value' | 'prState' | 'prUpdatedAt' | 'createdAt'
> & { canonicalRemote: string };

function toReference(row: ReferenceRow): TaskReference {
  const { id, repositoryId, canonicalRemote, kind, value, prState, prUpdatedAt } = row;
  const common = { id, repositoryId, canonicalRemote, createdAt: row.createdAt.toISOString() };
  switch (kind) {
    case 'branch': {
      const url = taskReferenceUrl(canonicalRemote, { kind, branch: value });
      return { ...common, kind, branch: value, url };
    }
    case 'commit': {
      const url = taskReferenceUrl(canonicalRemote, { kind, commitSha: value });
      return { ...common, kind, commitSha: value, url };
    }
    case 'pull_request': {
      const number = Number(value);
      const reported =
        prState && prUpdatedAt ? { state: prState, updatedAt: prUpdatedAt.toISOString() } : null;
      const url = taskReferenceUrl(canonicalRemote, { kind, number });
      return { ...common, kind, number, url, reported };
    }
  }
}

const isOfTask = (orgId: string, taskId: string) =>
  and(eq(reviewRefs.orgId, orgId), eq(reviewRefs.taskId, taskId));

/** Of a task that exists. */
async function reviewOf(db: Queryable, orgId: string, taskId: string): Promise<Review> {
  const rows = await db
    .select(fields)
    .from(reviewRefs)
    .innerJoin(
      repositories,
      and(eq(repositories.orgId, reviewRefs.orgId), eq(repositories.id, reviewRefs.repositoryId)),
    )
    .where(isOfTask(orgId, taskId))
    .orderBy(asc(reviewRefs.createdAt), asc(reviewRefs.id));
  const [last] = await db
    .select({
      decision: tasks.reviewDecision,
      reviewer: { userId: users.id, displayName: users.displayName },
      decidedAt: tasks.reviewedAt,
    })
    .from(tasks)
    // The reviewer may have left the organization.
    .innerJoin(users, eq(users.id, tasks.reviewedBy))
    .where(and(eq(tasks.orgId, orgId), eq(tasks.id, taskId)));
  return {
    references: rows.map(toReference),
    lastDecision:
      last?.decision && last.decidedAt
        ? {
            decision: last.decision,
            reviewer: last.reviewer,
            decidedAt: last.decidedAt.toISOString(),
          }
        : null,
  };
}

/** What is stored of a request. Of a link, only the repository and the number. */
function targetOf(input: CreateTaskReferenceRequest) {
  switch (input.kind) {
    case 'branch':
      return { repositoryId: input.repositoryId.toLowerCase(), value: input.branch };
    case 'commit':
      return { repositoryId: input.repositoryId.toLowerCase(), value: input.commitSha };
    case 'pull_request': {
      const link = parsePullRequestUrl(input.url);
      if (!link) throw new ApiError('validation_failed');
      return { canonicalRemote: link.canonicalRemote, value: String(link.number) };
    }
  }
}

/** Locked until the commit, so that nobody deletes it meanwhile. */
async function lockRepository(
  tx: Tx,
  orgId: string,
  projectId: string,
  target: ReturnType<typeof targetOf>,
): Promise<string | undefined> {
  const [row] = await tx
    .select({ id: repositories.id })
    .from(repositories)
    .where(
      and(
        eq(repositories.orgId, orgId),
        eq(repositories.projectId, projectId),
        'canonicalRemote' in target
          ? eq(repositories.canonicalRemote, target.canonicalRemote)
          : eq(repositories.id, target.repositoryId),
      ),
    )
    .for('share');
  return row?.id;
}

export type ReferenceService = ReturnType<typeof createReferenceService>;

/** Branches, commits and pull requests of a task. Nobody asks GitHub whether they exist (ADR-012). */
export function createReferenceService(db: Db) {
  const announce = (tx: Tx, orgId: string, actorId: string, taskId: string, resourceId: string) =>
    recordEvents(tx, orgId, { kind: 'user', id: actorId }, [
      { type: 'review.updated', resourceId, payload: { taskId } },
    ]);

  return {
    async read(orgId: string, taskId: string): Promise<Review> {
      await findTask(db, orgId, taskId);
      return reviewOf(db, orgId, taskId);
    },

    /** Without another event if it was already there. */
    async add(
      orgId: string,
      actorId: string,
      taskId: string,
      input: CreateTaskReferenceRequest,
    ): Promise<Review> {
      const { kind } = input;
      const target = targetOf(input);
      const { value } = target;
      return inTransaction(db, async (tx) => {
        const task = await lockTask(tx, orgId, actorId, taskId);
        const repositoryId = await lockRepository(tx, orgId, task.projectId, target);
        if (!repositoryId && kind !== 'pull_request') throw new ApiError('not_found');
        if (task.isArchived) throw new ApiError('resource_archived');
        const present = await tx
          .select({
            repositoryId: reviewRefs.repositoryId,
            kind: reviewRefs.kind,
            value: reviewRefs.value,
          })
          .from(reviewRefs)
          .where(isOfTask(orgId, taskId));
        const isPresent = present.some(
          (row) => row.repositoryId === repositoryId && row.kind === kind && row.value === value,
        );
        if (!isPresent) {
          if (present.length >= LIMITS.referencesPerTask) throw new ApiError('limit_reached');
          if (!repositoryId) throw new ApiError('repository_not_in_project');
          const [created] = await tx
            .insert(reviewRefs)
            .values({ orgId, taskId, repositoryId, kind, value })
            .returning({ id: reviewRefs.id });
          if (!created) throw new Error('The reference was not inserted');
          await announce(tx, orgId, actorId, taskId, created.id);
        }
        return reviewOf(tx, orgId, taskId);
      });
    },

    async remove(
      orgId: string,
      actorId: string,
      taskId: string,
      referenceId: string,
    ): Promise<void> {
      await inTransaction(db, async (tx) => {
        const task = await lockTask(tx, orgId, actorId, taskId);
        const isIt = and(isOfTask(orgId, taskId), eq(reviewRefs.id, referenceId));
        const [found] = await tx
          .select({ id: reviewRefs.id })
          .from(reviewRefs)
          .where(isIt)
          .for('update');
        if (!found) throw new ApiError('not_found');
        if (task.isArchived) throw new ApiError('resource_archived');
        await tx.delete(reviewRefs).where(isIt);
        await announce(tx, orgId, actorId, taskId, referenceId);
      });
    },
  };
}
