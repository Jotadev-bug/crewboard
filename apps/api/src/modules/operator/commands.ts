import {
  authAccounts,
  authSessions,
  authVerifications,
  invitations,
  organizationMembers,
  organizations,
  orgEventCursors,
  pairingCodes,
  users,
} from '@crewboard/database';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Db, inTransaction, sqlErrorOf } from '../../database.js';
import { createAuth } from '../auth/better-auth.js';
import { sweepSessions } from '../auth/sessions.js';
import { type Actor, type NewAuditEntry, recordAudit, recordEvents } from '../events/record.js';
import { revokeHostsAndCommands } from '../hosts/revocation.js';
import { insertInvitation, invitationUrl, revokePending } from '../organizations/invitations.js';

// Commands of whoever runs the instance (ADR-002, point 5). They have no route and no session is
// equivalent to them, not even one of an owner.

/** Its message is safe to show: it never includes a token, a hash or an email. */
export class OperatorError extends Error {}

const operator: Actor = { kind: 'system' };

export interface OperatorDeps {
  db: Db;
  publicOrigin: string;
  authSecret: string;
  logLibraryErrors: (level: string, errors: Error[]) => void;
  /** Time for the requests in progress to end. Only the tests change it. */
  settleMs?: number;
}

/** Returns the link for the first owner. The organization has no members until they accept. */
export async function createOrganization(
  { db, publicOrigin }: OperatorDeps,
  { name, slug, ownerEmail }: { name: string; slug: string; ownerEmail: string },
): Promise<string> {
  try {
    const token = await inTransaction(db, async (tx) => {
      const [organization] = await tx
        .insert(organizations)
        .values({ name, slug })
        .returning({ id: organizations.id });
      if (!organization) throw new Error('The organization was not inserted');
      const orgId = organization.id;
      await tx.insert(orgEventCursors).values({ orgId });
      await recordAudit(tx, orgId, operator, [
        { action: 'organization.created', subjectId: orgId },
      ]);
      const owner = { email: ownerEmail, role: 'owner' as const };
      return (await insertInvitation(tx, orgId, operator, owner)).token;
    });
    return invitationUrl(publicOrigin, token);
  } catch (error) {
    if (sqlErrorOf(error)?.constraint === 'organizations_slug_key') {
      throw new OperatorError(
        'That slug is already in use. Nothing changed. If nobody has joined that organization yet, --reissue makes a new link.',
      );
    }
    throw error;
  }
}

/** Another link for an organization that nobody has joined. The earlier ones stop working. */
export async function reissueOwnerLink(
  { db, publicOrigin }: OperatorDeps,
  { slug, ownerEmail }: { slug: string; ownerEmail: string },
): Promise<string> {
  const token = await inTransaction(db, async (tx) => {
    // The same lock as accepting an invitation: if someone joins now, one of the two waits.
    const [organization] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, slug))
      .for('no key update');
    if (!organization) throw new OperatorError('No organization has that slug. Nothing changed.');
    const orgId = organization.id;
    const [members] = await tx
      .select({ total: count() })
      .from(organizationMembers)
      .where(eq(organizationMembers.orgId, orgId));
    // The last owner cannot leave, so an empty organization is one that nobody has joined.
    if ((members?.total ?? 0) > 0) {
      throw new OperatorError('That organization already has members. Nothing changed.');
    }
    await revokePending(tx, orgId, operator, undefined);
    const owner = { email: ownerEmail, role: 'owner' as const };
    return (await insertInvitation(tx, orgId, operator, owner)).token;
  });
  return invitationUrl(publicOrigin, token);
}

const MAX_RESET_ATTEMPTS = 10;

/**
 * Leaves the account without a password and returns a link to choose one. Closing the sessions
 * would not be enough: whoever knows the old password could sign in and change it, which cancels
 * the link.
 */
export async function issueResetLink(
  deps: OperatorDeps,
  { email }: { email: string },
): Promise<{ userId: string; link: string }> {
  const { db, publicOrigin, authSecret, logLibraryErrors, settleMs = 2_000 } = deps;
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (!user) throw new OperatorError('Nobody is registered with that email. Nothing changed.');
  const userId = user.id;

  const hasPassword = async () => {
    const accounts = await db
      .select({ password: authAccounts.password })
      .from(authAccounts)
      .where(eq(authAccounts.userId, userId));
    return accounts.some(({ password }) => password !== null);
  };
  for (let attempt = 0; attempt === 0 || (await hasPassword()); attempt += 1) {
    if (attempt === MAX_RESET_ATTEMPTS) {
      throw new OperatorError('The password keeps changing. Try again, with the API stopped.');
    }
    await db.transaction(async (tx) => {
      await tx
        .update(authAccounts)
        .set({ password: null, updatedAt: sql`now()` })
        .where(eq(authAccounts.userId, userId));
      await tx.delete(authSessions).where(eq(authSessions.userId, userId));
      await tx.delete(authVerifications).where(eq(authVerifications.value, userId));
    });
    // A request that had already checked the old password may still save another one.
    await sleep(settleMs);
  }
  await sweepSessions(db, userId);

  let issued: string | undefined;
  const auth = createAuth({
    db,
    publicBaseUrl: publicOrigin,
    authSecret,
    log: logLibraryErrors,
    sendResetToken: (token) => {
      issued = token;
    },
  });
  await auth.api.requestPasswordReset({ body: { email } });
  if (!issued) throw new Error('The library did not issue a reset token');
  // Not the URL that the library builds: it has the token in the path, which proxies log.
  return { userId, link: `${publicOrigin}/reset#${issued}` };
}

/** After restoring a backup, before starting the API: what was revoked since then is alive again. */
export async function revokeAllSessions({ db }: OperatorDeps): Promise<void> {
  await inTransaction(db, async (tx) => {
    await tx.delete(authSessions);
    await tx.delete(authVerifications);
    const revoked = await tx
      .update(invitations)
      .set({ revokedAt: sql`now()` })
      .where(and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
      .returning({ id: invitations.id, orgId: invitations.orgId });
    const byOrganization = new Map<string, NewAuditEntry[]>();
    for (const { id, orgId } of revoked) {
      const entries = byOrganization.get(orgId) ?? [];
      entries.push({ action: 'invitation.revoked', subjectId: id });
      byOrganization.set(orgId, entries);
    }
    await tx.delete(pairingCodes);
    for (const [orgId, entries] of byOrganization) await recordAudit(tx, orgId, operator, entries);
  });
}

/** After restoring a backup too: every machine has to be paired again. Their agents keep running. */
export async function revokeAllHosts({ db }: OperatorDeps): Promise<void> {
  await inTransaction(db, async (tx) => {
    const all = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .orderBy(asc(organizations.id))
      .for('no key update');
    await tx.delete(pairingCodes);
    for (const { id } of all) {
      const events = await revokeHostsAndCommands(tx, id, operator, 'every host');
      await recordEvents(tx, id, operator, events);
    }
  });
}
