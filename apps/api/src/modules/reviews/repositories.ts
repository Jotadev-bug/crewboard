import { repositories, reviewRefs } from '@crewboard/database';
import { LIMITS, type Repository } from '@crewboard/protocol';
import { and, asc, eq } from 'drizzle-orm';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { lockActor } from '../organizations/locks.js';
import { findProject, lockProject } from '../projects/projects.js';

const fields = { id: repositories.id, canonicalRemote: repositories.canonicalRemote };

const isOfProject = (orgId: string, projectId: string) =>
  and(eq(repositories.orgId, orgId), eq(repositories.projectId, projectId));

const listOf = (db: Queryable, orgId: string, projectId: string): Promise<Repository[]> =>
  db
    .select(fields)
    .from(repositories)
    .where(isOfProject(orgId, projectId))
    .orderBy(asc(repositories.canonicalRemote));

export type RepositoryService = ReturnType<typeof createRepositoryService>;

/** The repositories that the tasks of a project may refer to (ADR-012, point 1). */
export function createRepositoryService(db: Db, githubHost: string) {
  const lockForChange = async (tx: Tx, orgId: string, actorId: string, projectId: string) => {
    await lockActor(tx, orgId, actorId, 'admin');
    return lockProject(tx, orgId, projectId, 'no key update');
  };

  return {
    async list(orgId: string, projectId: string): Promise<Repository[]> {
      await findProject(db, orgId, projectId);
      return listOf(db, orgId, projectId);
    },

    async find(orgId: string, projectId: string, repositoryId: string): Promise<Repository> {
      const [row] = await db
        .select(fields)
        .from(repositories)
        .where(and(isOfProject(orgId, projectId), eq(repositories.id, repositoryId)));
      if (!row) throw new ApiError('not_found');
      return row;
    },

    /** The one that was there, if it was. */
    async create(
      orgId: string,
      actorId: string,
      projectId: string,
      canonicalRemote: string,
    ): Promise<Repository> {
      if (!canonicalRemote.startsWith(`${githubHost}/`)) throw new ApiError('validation_failed');
      return inTransaction(db, async (tx) => {
        const project = await lockForChange(tx, orgId, actorId, projectId);
        if (project.archivedAt) throw new ApiError('resource_archived');
        const present = await listOf(tx, orgId, projectId);
        const same = present.find((repository) => repository.canonicalRemote === canonicalRemote);
        if (same) return same;
        if (present.length >= LIMITS.repositoriesPerProject) throw new ApiError('limit_reached');
        const [created] = await tx
          .insert(repositories)
          .values({ orgId, projectId, canonicalRemote })
          .returning(fields);
        if (!created) throw new Error('The repository was not inserted');
        return created;
      });
    },

    async remove(
      orgId: string,
      actorId: string,
      projectId: string,
      repositoryId: string,
    ): Promise<void> {
      await inTransaction(db, async (tx) => {
        const project = await lockForChange(tx, orgId, actorId, projectId);
        const isIt = and(isOfProject(orgId, projectId), eq(repositories.id, repositoryId));
        const [found] = await tx.select(fields).from(repositories).where(isIt).for('update');
        if (!found) throw new ApiError('not_found');
        if (project.archivedAt) throw new ApiError('resource_archived');
        const used = await tx
          .select({ id: reviewRefs.id })
          .from(reviewRefs)
          .where(and(eq(reviewRefs.orgId, orgId), eq(reviewRefs.repositoryId, repositoryId)))
          .limit(1);
        if (used.length > 0) throw new ApiError('repository_in_use');
        await tx.delete(repositories).where(isIt);
      });
    },
  };
}
