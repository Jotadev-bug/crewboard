import { taskComments, tasks, users } from '@crewboard/database';
import type { Comment, CommentListQuery } from '@crewboard/protocol';
import { and, desc, eq, sql } from 'drizzle-orm';
import { type Db, inTransaction } from '../../database.js';
import { ApiError } from '../../errors.js';
import { recordEvents } from '../events/record.js';
import { lockActor } from '../organizations/locks.js';
import { lockProject } from '../projects/projects.js';
import { findTask } from './tasks.js';

const fields = {
  id: taskComments.id,
  author: { userId: users.id, displayName: users.displayName },
  body: taskComments.body,
  createdAt: taskComments.createdAt,
};

const toComment = (row: Omit<Comment, 'createdAt'> & { createdAt: Date }): Comment => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
});

const isOfTask = (orgId: string, taskId: string) =>
  and(eq(taskComments.orgId, orgId), eq(taskComments.taskId, taskId));

export type CommentService = ReturnType<typeof createCommentService>;

export function createCommentService(db: Db) {
  return {
    /** They never change, so the pages need no common snapshot. */
    async list(
      orgId: string,
      taskId: string,
      { before, limit }: CommentListQuery,
    ): Promise<{ comments: Comment[]; nextBefore: string | null }> {
      await findTask(db, orgId, taskId);
      if (before) {
        const [last] = await db
          .select({ id: taskComments.id })
          .from(taskComments)
          .where(and(isOfTask(orgId, taskId), eq(taskComments.id, before)));
        if (!last) throw new ApiError('not_found');
      }
      // Compared inside PostgreSQL: a JavaScript date would lose the microseconds.
      const isOlder = before
        ? sql`(${taskComments.createdAt}, ${taskComments.id}) < (
            select last.created_at, last.id from ${taskComments} as last
             where last.org_id = ${orgId} and last.id = ${before})`
        : undefined;
      const rows = await db
        .select(fields)
        .from(taskComments)
        .innerJoin(users, eq(users.id, taskComments.authorUserId))
        .where(and(isOfTask(orgId, taskId), isOlder))
        .orderBy(desc(taskComments.createdAt), desc(taskComments.id))
        .limit(limit + 1);
      const comments = rows.slice(0, limit).map(toComment);
      const nextBefore = rows.length > limit ? (comments.at(-1)?.id ?? null) : null;
      return { comments, nextBefore };
    },

    async create(orgId: string, actorId: string, taskId: string, body: string): Promise<Comment> {
      return inTransaction(db, async (tx) => {
        await lockActor(tx, orgId, actorId, 'member');
        const { projectId } = await findTask(tx, orgId, taskId);
        const project = await lockProject(tx, orgId, projectId, 'share');
        // Archiving waits for it, but two people can comment at the same time.
        const [task] = await tx
          .select({ archivedAt: tasks.archivedAt })
          .from(tasks)
          .where(and(eq(tasks.orgId, orgId), eq(tasks.id, taskId)))
          .for('share');
        if (!task) throw new ApiError('not_found');
        if (project.archivedAt || task.archivedAt) throw new ApiError('resource_archived');

        const [inserted] = await tx
          .insert(taskComments)
          .values({ orgId, taskId, authorUserId: actorId, body })
          .returning({ id: taskComments.id });
        if (!inserted) throw new Error('The comment was not inserted');
        const [comment] = await tx
          .select(fields)
          .from(taskComments)
          .innerJoin(users, eq(users.id, taskComments.authorUserId))
          .where(and(isOfTask(orgId, taskId), eq(taskComments.id, inserted.id)));
        if (!comment) throw new Error('The comment is not there');
        await recordEvents(tx, orgId, { kind: 'user', id: actorId }, [
          { type: 'task.comment.created', resourceId: comment.id, payload: { taskId } },
        ]);
        return toComment(comment);
      });
    },
  };
}
