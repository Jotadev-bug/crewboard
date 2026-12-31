import { invitations, organizationMembers, organizations, tasks, users } from '@crewboard/database';
import {
  canManageRole,
  type Member,
  MEMBER_ROLES,
  type MemberRole,
  type Organization,
  type UpdateMemberRequest,
} from '@crewboard/protocol';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { type Db, inTransaction, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, type NewEvent, recordAudit, recordEvents } from '../events/record.js';
import { deletePairingCode, revokeHostsAndCommands } from '../hosts/revocation.js';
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
          // A viewer cannot have hosts or request anything, not even to revoke their own host.
          if (role === 'viewer') await deletePairingCode(tx, orgId, userId);
          await tx.update(organizationMembers).set({ role }).where(isMember(orgId, userId));
          await recordAudit(tx, orgId, actor, [
            { action: 'member.role_changed', subjectId: userId },
          ]);
          const lostAccess =
            role === 'viewer'
              ? await revokeHostsAndCommands(tx, orgId, actor, { ownerUserId: userId })
              : [];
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
      reassignTasksTo: string | null,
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
        await deletePairingCode(tx, orgId, userId);
        const taskEvents = await reassignTasks(tx, orgId, userId, reassignTasksTo);
        const lostAccess = await revokeHostsAndCommands(tx, orgId, actor, { ownerUserId: userId });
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
