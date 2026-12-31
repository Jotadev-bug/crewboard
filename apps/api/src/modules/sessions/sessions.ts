import { agentSessions, hostAdapters, hosts, projects, tasks } from '@crewboard/database';
import { type AgentSession, LIMITS, type SessionListQuery } from '@crewboard/protocol';
import { and, asc, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { recordEvents } from '../events/record.js';
import { isOnline } from '../hosts/hosts.js';
import { lockActor } from '../organizations/locks.js';
import { lockProject } from '../projects/projects.js';
import { findTask } from '../tasks/tasks.js';

interface SessionRow {
  session: typeof agentSessions.$inferSelect;
  host: Pick<
    typeof hosts.$inferSelect,
    'id' | 'label' | 'ownerUserId' | 'lastSeenAt' | 'revokedAt'
  >;
  online: boolean;
  adapter: { type: string; simulated: boolean; available: boolean };
  task: AgentSession['task'];
}

/** The id of the runtime and its workspace stay here. */
function toAgentSession({ session, host, online, adapter, task }: SessionRow): AgentSession {
  const { kind, agentType, lastTurnOutcome, repositoryRef, branch } = session.metadata;
  if (kind === undefined || agentType === undefined) throw new Error('A session lacks its details');
  return {
    id: session.id,
    host: {
      id: host.id,
      label: host.label,
      ownerUserId: host.ownerUserId,
      status: host.revokedAt ? 'revoked' : online ? 'online' : 'offline',
      lastSeenAt: host.lastSeenAt?.toISOString() ?? null,
    },
    adapter,
    kind,
    agentType,
    state: session.runtimeState,
    ...(lastTurnOutcome !== undefined && { lastTurnOutcome }),
    observedAt: session.observedAt.toISOString(),
    listed: session.listed,
    ...(repositoryRef !== undefined && { repositoryRef }),
    ...(branch !== undefined && { branch }),
    task,
  };
}

const isSession = (orgId: string, sessionId: string) =>
  and(eq(agentSessions.orgId, orgId), eq(agentSessions.id, sessionId));

async function assertProjectExists(db: Queryable, orgId: string, projectId: string): Promise<void> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId)));
  if (rows.length === 0) throw new ApiError('not_found');
}

async function assertHostIsActive(db: Queryable, orgId: string, hostId: string): Promise<void> {
  const rows = await db
    .select({ id: hosts.id })
    .from(hosts)
    .where(and(eq(hosts.orgId, orgId), eq(hosts.id, hostId), isNull(hosts.revokedAt)));
  if (rows.length === 0) throw new ApiError('not_found');
}

/** What both changes lock before the session. While it lasts, nobody else links this task. */
async function lockTask(tx: Tx, orgId: string, actorId: string, taskId: string) {
  await lockActor(tx, orgId, actorId, 'member');
  const { projectId } = await findTask(tx, orgId, taskId);
  const project = await lockProject(tx, orgId, projectId, 'share');
  const [task] = await tx
    .select({ archivedAt: tasks.archivedAt })
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.id, taskId)))
    .for('no key update');
  if (!task) throw new ApiError('not_found');
  return { projectId, isArchived: Boolean(project.archivedAt ?? task.archivedAt) };
}

async function lockSession(tx: Tx, orgId: string, sessionId: string) {
  const [session] = await tx
    .select({ taskId: agentSessions.taskId, listed: agentSessions.listed })
    .from(agentSessions)
    .where(isSession(orgId, sessionId))
    .for('no key update');
  if (!session) throw new ApiError('not_found');
  return session;
}

/** Writes the link, or its absence, and announces it. */
async function saveLink(
  tx: Tx,
  { orgId, actorId, taskId, sessionId }: Link,
  projectId: string,
  linked: boolean,
): Promise<void> {
  await tx
    .update(agentSessions)
    .set({ taskId: linked ? taskId : null })
    .where(isSession(orgId, sessionId));
  await recordEvents(tx, orgId, { kind: 'user', id: actorId }, [
    {
      type: 'task.session.changed',
      resourceId: taskId,
      payload: { projectId, sessionId, linked },
    },
  ]);
}

export interface Link {
  orgId: string;
  actorId: string;
  taskId: string;
  sessionId: string;
}

export type SessionService = ReturnType<typeof createSessionService>;

/** Agent sessions and their link to a task (ADR-011). What saves them is `hosts/inventory.ts`. */
export function createSessionService(db: Db, offlineAfterSeconds: number) {
  return {
    async list(
      orgId: string,
      { projectId, hostId }: SessionListQuery,
    ): Promise<{ sessions: AgentSession[]; truncated: boolean }> {
      const rows = await db.transaction(
        async (tx) => {
          if (projectId !== undefined) await assertProjectExists(tx, orgId, projectId);
          if (hostId !== undefined) await assertHostIsActive(tx, orgId, hostId);
          const isAsked =
            projectId !== undefined
              ? and(eq(tasks.projectId, projectId), isNull(tasks.archivedAt))
              : and(
                  isNull(hosts.revokedAt),
                  or(eq(agentSessions.listed, true), isNotNull(agentSessions.taskId)),
                  hostId === undefined ? undefined : eq(agentSessions.hostId, hostId),
                );
          return tx
            .select({
              session: agentSessions,
              host: {
                id: hosts.id,
                label: hosts.label,
                ownerUserId: hosts.ownerUserId,
                lastSeenAt: hosts.lastSeenAt,
                revokedAt: hosts.revokedAt,
              },
              online: isOnline(offlineAfterSeconds),
              adapter: {
                type: hostAdapters.adapterType,
                simulated: hostAdapters.simulated,
                available: hostAdapters.available,
              },
              task: { id: tasks.id, projectId: tasks.projectId, title: tasks.title },
            })
            .from(agentSessions)
            .innerJoin(
              hosts,
              and(eq(hosts.orgId, agentSessions.orgId), eq(hosts.id, agentSessions.hostId)),
            )
            .innerJoin(
              hostAdapters,
              and(
                eq(hostAdapters.orgId, agentSessions.orgId),
                eq(hostAdapters.hostId, agentSessions.hostId),
                eq(hostAdapters.adapterType, agentSessions.adapterType),
              ),
            )
            .leftJoin(
              tasks,
              and(eq(tasks.orgId, agentSessions.orgId), eq(tasks.id, agentSessions.taskId)),
            )
            .where(and(eq(agentSessions.orgId, orgId), isAsked))
            .orderBy(
              desc(sql`${agentSessions.runtimeState} in ('waiting_input', 'working')`),
              desc(agentSessions.observedAt),
              asc(agentSessions.id),
            )
            .limit(LIMITS.sessionsPerList + 1);
        },
        // So that a host revoked in between gives 404 and not an empty list.
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
      return {
        sessions: rows.slice(0, LIMITS.sessionsPerList).map(toAgentSession),
        truncated: rows.length > LIMITS.sessionsPerList,
      };
    },

    /** Only the owner of the host: nobody else knows what its sessions do (ADR-011, point 3). */
    async link(link: Link): Promise<void> {
      const { orgId, actorId, taskId, sessionId } = link;
      await inTransaction(db, async (tx) => {
        const { projectId, isArchived } = await lockTask(tx, orgId, actorId, taskId);
        // The host of a session never changes, so it can be read before locking.
        const [found] = await tx
          .select({ hostId: agentSessions.hostId })
          .from(agentSessions)
          .where(isSession(orgId, sessionId));
        if (!found) throw new ApiError('not_found');
        // Revoking the host waits for it, or it waits and sees the host revoked.
        const [host] = await tx
          .select({ ownerUserId: hosts.ownerUserId, revokedAt: hosts.revokedAt })
          .from(hosts)
          .where(and(eq(hosts.orgId, orgId), eq(hosts.id, found.hostId)))
          .for('share');
        if (!host) throw new ApiError('not_found');
        const session = await lockSession(tx, orgId, sessionId);

        const isOwner = host.ownerUserId === actorId;
        if (isOwner && session.taskId === taskId) return;
        if (!session.listed || host.revokedAt) throw new ApiError('not_found');
        if (!isOwner) throw new ApiError('forbidden');
        if (isArchived) throw new ApiError('resource_archived');
        const others = await tx
          .select({ id: agentSessions.id })
          .from(agentSessions)
          .where(and(eq(agentSessions.orgId, orgId), eq(agentSessions.taskId, taskId)));
        if (session.taskId !== null || others.length > 0) throw new ApiError('already_linked');
        await saveLink(tx, link, projectId, true);
      });
    },

    /** Always possible: it corrects the task and does not touch the machine. */
    async unlink(link: Link): Promise<void> {
      const { orgId, actorId, taskId, sessionId } = link;
      await inTransaction(db, async (tx) => {
        const { projectId } = await lockTask(tx, orgId, actorId, taskId);
        const session = await lockSession(tx, orgId, sessionId);
        if (session.taskId === taskId) await saveLink(tx, link, projectId, false);
      });
    },
  };
}
