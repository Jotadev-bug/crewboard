import {
  commands,
  hostCredentials,
  hosts,
  invitations,
  organizationMembers,
  organizations,
  runs,
  tasks,
  users,
} from '@crewboard/database';
import {
  canManageRole,
  type Member,
  MEMBER_ROLES,
  type MemberRole,
  type Organization,
  type RemoveMemberRequest,
  type RunState,
  type UpdateMemberRequest,
} from '@crewboard/protocol';
import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { type Db, inTransaction, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, type NewEvent, recordAudit, recordEvents } from '../events/record.js';
import { revokePending } from './invitations.js';
import { lockMemberships, lockOrganization } from './locks.js';

const columns = {
  userId: users.id,
  displayName: users.displayName,
  email: users.email,
  role: organizationMembers.role,
  joinedAt: organizationMembers.createdAt,
};

type MemberRow = Omit<Member, 'joinedAt' | 'email'> & { email: string; joinedAt: Date };

const toMember = (row: MemberRow, seesEmail: boolean): Member => ({
  ...row,
  email: seesEmail ? row.email : null,
  joinedAt: row.joinedAt.toISOString(),
});

const isMember = (orgId: string, userId: string) =>
  and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId));

/** The caller has the lock of the organization, so two owners cannot leave at the same time. */
async function assertNotLastOwner(tx: Tx, orgId: string): Promise<void> {
  const [owners] = await tx
    .select({ total: count() })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.role, 'owner')));
  if ((owners?.total ?? 0) <= 1) throw new ApiError('last_owner');
}

/** Not started yet: from `executing` on, the effect may have happened (ADR-009). */
const NOT_STARTED = ['queued', 'leased', 'acknowledged'] as const;

const CANCELLED_LAUNCH: Partial<Record<RunState, RunState>> = {
  QUEUED: 'CANCELLED',
  DISPATCHED: 'EXPIRED',
};

/**
 * What a person loses when they leave the organization or become a viewer: their hosts in it, with
 * their credentials, and the commands that have not started, both those for their hosts and those
 * they requested on the hosts of others. DEV-009 (pairing codes) and DEV-013 (grants) add theirs
 * here, not somewhere else. The caller has the locks of the organization and of the membership.
 */
async function revokeHostsAndCommands(
  tx: Tx,
  orgId: string,
  actor: Actor,
  userId: string,
): Promise<NewEvent[]> {
  const events: NewEvent[] = [];

  const owned = await tx
    .select({ id: hosts.id, lastSeenAt: hosts.lastSeenAt, revokedAt: hosts.revokedAt })
    .from(hosts)
    .where(and(eq(hosts.orgId, orgId), eq(hosts.ownerUserId, userId)))
    .orderBy(asc(hosts.id))
    .for('no key update');
  const hostIds = owned.map(({ id }) => id);
  const active = owned.filter(({ revokedAt }) => revokedAt === null);
  if (hostIds.length > 0) {
    await tx
      .update(hosts)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(hosts.orgId, orgId), inArray(hosts.id, hostIds), isNull(hosts.revokedAt)));
    await tx
      .update(hostCredentials)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(hostCredentials.orgId, orgId),
          inArray(hostCredentials.hostId, hostIds),
          isNull(hostCredentials.revokedAt),
        ),
      );
  }
  for (const { id, lastSeenAt } of active) {
    const payload = { status: 'revoked' as const, lastSeenAt: lastSeenAt?.toISOString() ?? null };
    events.push({ type: 'host.status.changed', resourceId: id, payload });
  }
  await recordAudit(
    tx,
    orgId,
    actor,
    active.map(({ id }) => ({ action: 'host.revoked', subjectId: id })),
  );

  const affected = and(
    eq(commands.orgId, orgId),
    inArray(commands.state, [...NOT_STARTED]),
    or(
      eq(commands.requestedBy, userId),
      hostIds.length > 0 ? inArray(commands.hostId, hostIds) : undefined,
    ),
  );
  // Runs are locked before commands, so first look at which ones without locking.
  const candidates = await tx.select({ runId: commands.runId }).from(commands).where(affected);
  if (candidates.length === 0) return events;
  const lockedRuns = await tx
    .select({ id: runs.id, taskId: runs.taskId, state: runs.state })
    .from(runs)
    .where(
      and(eq(runs.orgId, orgId), inArray(runs.id, [...new Set(candidates.map((c) => c.runId))])),
    )
    .orderBy(asc(runs.id))
    .for('no key update');
  const runIds = lockedRuns.map(({ id }) => id);
  // A connector may have started one meanwhile: `affected` is checked again on the locked rows.
  const locked = await tx
    .select({ id: commands.id })
    .from(commands)
    .where(and(affected, inArray(commands.runId, runIds)))
    .orderBy(asc(commands.id))
    .for('no key update');
  if (locked.length === 0) return events;
  const lockedIds = locked.map(({ id }) => id);
  const expired = await tx
    .update(commands)
    .set({ state: 'expired' })
    .where(and(eq(commands.orgId, orgId), inArray(commands.id, lockedIds)))
    .returning({ id: commands.id, runId: commands.runId, kind: commands.kind });
  for (const { id, runId } of expired) {
    events.push({
      type: 'command.state.changed',
      resourceId: id,
      payload: { runId, state: 'expired' },
    });
  }

  const launches = new Set(expired.filter((c) => c.kind === 'launch_agent').map((c) => c.runId));
  for (const run of lockedRuns) {
    const state = CANCELLED_LAUNCH[run.state];
    if (!state || !launches.has(run.id)) continue;
    await tx
      .update(runs)
      .set({ state, finishedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(runs.orgId, orgId), eq(runs.id, run.id)));
    events.push({
      type: 'run.state.changed',
      resourceId: run.id,
      payload: { taskId: run.taskId, state },
    });
  }
  return events;
}

/** Archived ones too: the database does not let a member with tasks leave. */
async function reassignTasks(
  tx: Tx,
  orgId: string,
  from: string,
  to: string | null,
): Promise<NewEvent[]> {
  const assigned = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.assigneeUserId, from)))
    .orderBy(asc(tasks.id))
    .for('no key update');
  if (assigned.length === 0) return [];
  const changed = await tx
    .update(tasks)
    .set({
      assigneeUserId: to,
      version: sql`${tasks.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(tasks.orgId, orgId), eq(tasks.assigneeUserId, from)))
    .returning({ id: tasks.id, projectId: tasks.projectId, version: tasks.version });
  return changed.map(({ id, projectId, version }) => ({
    type: 'task.updated',
    resourceId: id,
    payload: { projectId, version },
  }));
}

export type MemberService = ReturnType<typeof createMemberService>;

export function createMemberService(db: Db) {
  return {
    async organizationsOf(userId: string): Promise<Organization[]> {
      return db
        .select({
          id: organizations.id,
          name: organizations.name,
          slug: organizations.slug,
          role: organizationMembers.role,
        })
        .from(organizationMembers)
        .innerJoin(organizations, eq(organizations.id, organizationMembers.orgId))
        .where(eq(organizationMembers.userId, userId))
        .orderBy(asc(sql`lower(${organizations.name})`), asc(organizations.id));
    },

    async list(orgId: string, reader: { id: string; role: MemberRole }): Promise<Member[]> {
      const rows = await db
        .select(columns)
        .from(organizationMembers)
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(eq(organizationMembers.orgId, orgId))
        .orderBy(asc(sql`lower(${users.displayName})`), asc(users.id));
      const seesAll = reader.role === 'owner' || reader.role === 'admin';
      return rows.map((row) => toMember(row, seesAll || row.userId === reader.id));
    },

    async changeRole(
      orgId: string,
      actorId: string,
      userId: string,
      { expectedRole, role }: UpdateMemberRequest,
    ): Promise<Member> {
      const actor: Actor = { kind: 'user', id: actorId };
      return inTransaction(db, async (tx) => {
        await lockOrganization(tx, orgId);
        const roles = await lockMemberships(tx, orgId, [actorId, userId], 'update');
        const actorRole = roles.get(actorId);
        const current = roles.get(userId);
        if (!actorRole || !current) throw new ApiError('not_found');
        // Nobody can raise their own role either: no role manages one above itself.
        if (!canManageRole(actorRole, current) || !canManageRole(actorRole, role)) {
          throw new ApiError('forbidden');
        }
        if (current !== expectedRole) throw new ApiError('version_conflict');

        if (current !== role) {
          if (current === 'owner') await assertNotLastOwner(tx, orgId);
          // Otherwise, a demoted owner could come back with an invitation made beforehand.
          const lost = MEMBER_ROLES.filter((invited) => !canManageRole(role, invited));
          await revokePending(
            tx,
            orgId,
            actor,
            and(eq(invitations.invitedBy, userId), inArray(invitations.role, lost)),
          );
          await tx.update(organizationMembers).set({ role }).where(isMember(orgId, userId));
          await recordAudit(tx, orgId, actor, [
            { action: 'member.role_changed', subjectId: userId },
          ]);
          // A viewer cannot have hosts or request anything, not even to revoke their own host.
          const lostAccess =
            role === 'viewer' ? await revokeHostsAndCommands(tx, orgId, actor, userId) : [];
          await recordEvents(tx, orgId, actor, [
            { type: 'member.changed', resourceId: userId, payload: { role } },
            ...lostAccess,
          ]);
        }

        const [row] = await tx
          .select(columns)
          .from(organizationMembers)
          .innerJoin(users, eq(users.id, organizationMembers.userId))
          .where(isMember(orgId, userId));
        if (!row) throw new ApiError('not_found');
        return toMember(row, true);
      });
    },

    /** Removes someone else, or oneself when both ids are the same. */
    async remove(
      orgId: string,
      actorId: string,
      userId: string,
      { reassignTasksTo }: RemoveMemberRequest,
    ): Promise<void> {
      const actor: Actor = { kind: 'user', id: actorId };
      const isLeaving = actorId === userId;
      await inTransaction(db, async (tx) => {
        await lockOrganization(tx, orgId);
        const involved = [actorId, userId, ...(reassignTasksTo ? [reassignTasksTo] : [])];
        const roles = await lockMemberships(tx, orgId, involved, 'update');
        const actorRole = roles.get(actorId);
        const current = roles.get(userId);
        if (!actorRole || !current) throw new ApiError('not_found');
        if (isLeaving ? reassignTasksTo !== null : !canManageRole(actorRole, current)) {
          throw new ApiError('forbidden');
        }
        if (current === 'owner') await assertNotLastOwner(tx, orgId);
        if (reassignTasksTo && (reassignTasksTo === userId || !roles.has(reassignTasksTo))) {
          throw new ApiError('assignee_not_member');
        }

        // Otherwise they could come back with one of them.
        await revokePending(tx, orgId, actor, eq(invitations.invitedBy, userId));
        const taskEvents = await reassignTasks(tx, orgId, userId, reassignTasksTo);
        const lostAccess = await revokeHostsAndCommands(tx, orgId, actor, userId);
        await tx.delete(organizationMembers).where(isMember(orgId, userId));
        await recordAudit(tx, orgId, actor, [
          { action: isLeaving ? 'member.left' : 'member.removed', subjectId: userId },
        ]);
        await recordEvents(tx, orgId, actor, [
          { type: 'member.changed', resourceId: userId, payload: { role: null } },
          ...taskEvents,
          ...lostAccess,
        ]);
      });
    },
  };
}
