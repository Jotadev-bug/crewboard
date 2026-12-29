import { invitations, organizationMembers, organizations, users } from '@crewboard/database';
import {
  canManageRole,
  type CreateInvitationRequest,
  type Invitation,
  LIMITS,
  type MemberRole,
  type Organization,
} from '@crewboard/protocol';
import { and, count, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { type Db, inTransaction, type Queryable, sqlErrorOf, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, recordAudit, recordEvents } from '../events/record.js';
import { lockMemberships, lockOrganization } from './locks.js';

const INVITATION_HOURS = 72;

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

/** Neither accepted nor revoked. It may have expired: it still takes the place of its email. */
const isPending = and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt));

const emailIs = (email: string) => eq(sql`lower(${invitations.email})`, email.toLowerCase());

const columns = {
  id: invitations.id,
  email: invitations.email,
  role: invitations.role,
  invitedByUserId: invitations.invitedBy,
  createdAt: invitations.createdAt,
  expiresAt: invitations.expiresAt,
};

type InvitationRow = Omit<Invitation, 'createdAt' | 'expiresAt'> & {
  createdAt: Date;
  expiresAt: Date;
};

const toInvitation = (row: InvitationRow): Invitation => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
});

/** The one that registering, previewing or accepting with this token would use. */
export async function findRedeemable(db: Queryable, token: string) {
  const [row] = await db
    .select({
      organizationName: organizations.name,
      email: invitations.email,
      role: invitations.role,
      expiresAt: invitations.expiresAt,
    })
    .from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.orgId))
    .where(
      and(
        eq(invitations.tokenHash, hashOf(token)),
        isPending,
        gt(invitations.expiresAt, sql`now()`),
      ),
    );
  return row;
}

/** Revokes the pending invitations that `where` selects, with their audit. The caller has the lock. */
export async function revokePending(
  tx: Tx,
  orgId: string,
  actor: Actor,
  where: Parameters<typeof and>[0],
): Promise<void> {
  const revoked = await tx
    .update(invitations)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(invitations.orgId, orgId), isPending, where))
    .returning({ id: invitations.id });
  await recordAudit(
    tx,
    orgId,
    actor,
    revoked.map(({ id }) => ({ action: 'invitation.revoked', subjectId: id })),
  );
}

/** The token exists only in what this returns: the database keeps its hash. */
export async function insertInvitation(
  tx: Tx,
  orgId: string,
  actor: Actor,
  { email, role }: { email: string; role: MemberRole },
): Promise<{ invitation: Invitation; token: string }> {
  const token = randomBytes(32).toString('base64url');
  const [row] = await tx
    .insert(invitations)
    .values({
      orgId,
      email,
      role,
      tokenHash: hashOf(token),
      invitedBy: actor.kind === 'user' ? actor.id : null,
      expiresAt: sql`now() + make_interval(hours => ${INVITATION_HOURS})`,
    })
    .returning(columns);
  if (!row) throw new Error('The invitation was not inserted');
  await recordAudit(tx, orgId, actor, [{ action: 'invitation.created', subjectId: row.id }]);
  return { invitation: toInvitation(row), token };
}

/** In the fragment, which browsers do not send, so it stays out of access logs. */
export const invitationUrl = (publicOrigin: string, token: string) =>
  `${publicOrigin}/invite#${token}`;

export type InvitationService = ReturnType<typeof createInvitationService>;

export function createInvitationService(db: Db, publicOrigin: string) {
  /** The role is read again under the lock: it may have changed since the guard. */
  const lockAsManager = async (tx: Tx, orgId: string, actorId: string): Promise<MemberRole> => {
    await lockOrganization(tx, orgId);
    const role = (await lockMemberships(tx, orgId, [actorId], 'share')).get(actorId);
    if (!role) throw new ApiError('not_found');
    return role;
  };

  return {
    async list(orgId: string): Promise<Invitation[]> {
      const rows = await db
        .select(columns)
        .from(invitations)
        .where(and(eq(invitations.orgId, orgId), isPending))
        .orderBy(desc(invitations.createdAt), desc(invitations.id));
      return rows.map(toInvitation);
    },

    async create(
      orgId: string,
      actorId: string,
      { email, role }: CreateInvitationRequest,
    ): Promise<{ invitation: Invitation; acceptUrl: string }> {
      const actor: Actor = { kind: 'user', id: actorId };
      const created = await inTransaction(
        db,
        async (tx) => {
          const actorRole = await lockAsManager(tx, orgId, actorId);
          if (!canManageRole(actorRole, role)) throw new ApiError('forbidden');
          const [previous] = await tx
            .select({ role: invitations.role })
            .from(invitations)
            .where(and(eq(invitations.orgId, orgId), isPending, emailIs(email)))
            .for('update');
          if (previous && !canManageRole(actorRole, previous.role)) throw new ApiError('forbidden');

          const members = await tx
            .select({ id: users.id })
            .from(organizationMembers)
            .innerJoin(users, eq(users.id, organizationMembers.userId))
            .where(and(eq(organizationMembers.orgId, orgId), eq(users.email, email)));
          if (members.length > 0) throw new ApiError('already_member');

          if (previous) await revokePending(tx, orgId, actor, emailIs(email));
          const [pending] = await tx
            .select({ total: count() })
            .from(invitations)
            .where(and(eq(invitations.orgId, orgId), isPending));
          if ((pending?.total ?? 0) >= LIMITS.pendingInvitationsPerOrganization) {
            throw new ApiError('limit_reached');
          }
          return insertInvitation(tx, orgId, actor, { email, role });
        },
        // The lock already puts them in line. In case something else inserts without it.
        (error) => sqlErrorOf(error)?.constraint === 'invitations_one_pending_per_email_key',
      );
      return {
        invitation: created.invitation,
        acceptUrl: invitationUrl(publicOrigin, created.token),
      };
    },

    async revoke(orgId: string, actorId: string, invitationId: string): Promise<void> {
      await inTransaction(db, async (tx) => {
        const actorRole = await lockAsManager(tx, orgId, actorId);
        const isThis = eq(invitations.id, invitationId);
        const [invitation] = await tx
          .select({ role: invitations.role, acceptedAt: invitations.acceptedAt })
          .from(invitations)
          .where(and(eq(invitations.orgId, orgId), isThis))
          .for('update');
        if (!invitation) throw new ApiError('not_found');
        if (!canManageRole(actorRole, invitation.role)) throw new ApiError('forbidden');
        if (invitation.acceptedAt) throw new ApiError('invitation_invalid');
        await revokePending(tx, orgId, { kind: 'user', id: actorId }, isThis);
      });
    },

    async preview(token: string) {
      const invitation = await findRedeemable(db, token);
      if (!invitation) throw new ApiError('invitation_invalid');
      return { ...invitation, expiresAt: invitation.expiresAt.toISOString() };
    },

    async accept(userId: string, token: string): Promise<Organization> {
      const tokenHash = hashOf(token);
      const isThis = eq(invitations.tokenHash, tokenHash);
      return inTransaction(db, async (tx) => {
        // Without locking: it only tells which organization to lock.
        const [found] = await tx
          .select({ orgId: invitations.orgId })
          .from(invitations)
          .where(isThis);
        if (!found) throw new ApiError('invitation_invalid');
        const { orgId } = found;
        const [user] = await tx
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, userId))
          .for('no key update');
        if (!user) throw new ApiError('unauthenticated');
        await lockOrganization(tx, orgId);

        const organizationAs = async (role: MemberRole): Promise<Organization> => {
          const [row] = await tx
            .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
            .from(organizations)
            .where(eq(organizations.id, orgId));
          if (!row) throw new ApiError('invitation_invalid');
          return { ...row, role };
        };
        const currentRole = (await lockMemberships(tx, orgId, [userId], 'share')).get(userId);

        const [redeemed] = await tx
          .update(invitations)
          .set({ acceptedAt: sql`now()`, acceptedBy: userId })
          .where(and(isThis, emailIs(user.email), isPending, gt(invitations.expiresAt, sql`now()`)))
          .returning({ id: invitations.id, role: invitations.role });
        if (!redeemed) {
          const [invitation] = await tx
            .select({ acceptedBy: invitations.acceptedBy })
            .from(invitations)
            .where(isThis);
          // The first answer may have been lost.
          if (invitation?.acceptedBy === userId && currentRole) return organizationAs(currentRole);
          if (await findRedeemable(tx, token)) throw new ApiError('invitation_email_mismatch');
          throw new ApiError('invitation_invalid');
        }

        // From here on, any failure undoes the update and the invitation is still pending.
        if (currentRole) throw new ApiError('already_member');
        const [inOrganization] = await tx
          .select({ total: count() })
          .from(organizationMembers)
          .where(eq(organizationMembers.orgId, orgId));
        const [ofUser] = await tx
          .select({ total: count() })
          .from(organizationMembers)
          .where(eq(organizationMembers.userId, userId));
        if (
          (inOrganization?.total ?? 0) >= LIMITS.membersPerOrganization ||
          (ofUser?.total ?? 0) >= LIMITS.organizationsPerUser
        ) {
          throw new ApiError('limit_reached');
        }
        await tx.insert(organizationMembers).values({ orgId, userId, role: redeemed.role });
        const actor: Actor = { kind: 'user', id: userId };
        const organization = await organizationAs(redeemed.role);
        await recordAudit(tx, orgId, actor, [
          { action: 'invitation.accepted', subjectId: redeemed.id },
        ]);
        await recordEvents(tx, orgId, actor, [
          { type: 'member.changed', resourceId: userId, payload: { role: redeemed.role } },
        ]);
        return organization;
      });
    },
  };
}
