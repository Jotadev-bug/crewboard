import { commands, hostControlGrants, hosts, runs, users } from '@crewboard/database';
import { type HostGrant, type HostGrantListResponse, LIMITS } from '@crewboard/protocol';
import { and, asc, count, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { type Db, inTransaction } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, recordAudit, recordEvents } from '../events/record.js';
import { lockActor } from '../organizations/locks.js';
import { isAtLeast } from '../organizations/roles.js';
import { expireNotStarted, NOT_STARTED } from '../runs/states.js';

const isActiveHost = (orgId: string, hostId: string) =>
  and(eq(hosts.orgId, orgId), eq(hosts.id, hostId), isNull(hosts.revokedAt));

const sameActions = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((kind) => b.includes(kind));

export type GrantService = ReturnType<typeof createGrantService>;

/** What the owner of a host lets others request there (ADR-006). The connector still decides. */
export function createGrantService(db: Db) {
  return {
    async list(orgId: string, hostId: string): Promise<HostGrantListResponse['grants']> {
      const [host] = await db
        .select({ id: hosts.id })
        .from(hosts)
        .where(isActiveHost(orgId, hostId));
      if (!host) throw new ApiError('not_found');
      return db
        .select({
          userId: hostControlGrants.userId,
          displayName: users.displayName,
          repositoryRef: hostControlGrants.repositoryRef,
          allowed: hostControlGrants.allowed,
        })
        .from(hostControlGrants)
        .innerJoin(users, eq(users.id, hostControlGrants.userId))
        .where(and(eq(hostControlGrants.orgId, orgId), eq(hostControlGrants.hostId, hostId)))
        .orderBy(
          asc(sql`lower(${users.displayName})`),
          asc(users.id),
          asc(hostControlGrants.repositoryRef),
        );
    },

    /** Replaces every grant of a person on a host, and cancels what they no longer cover. */
    async set(
      { orgId, hostId, userId }: { orgId: string; hostId: string; userId: string },
      actorId: string,
      grants: readonly HostGrant[],
    ): Promise<void> {
      const actor: Actor = { kind: 'user', id: actorId };
      await inTransaction(db, async (tx) => {
        // Removing the person waits, or this waits and sees that they are no longer a member.
        const roles = await lockActor(tx, orgId, actorId, 'member', [userId]);
        const [host] = await tx
          .select({ ownerUserId: hosts.ownerUserId })
          .from(hosts)
          .where(isActiveHost(orgId, hostId))
          .for('no key update');
        if (!host) throw new ApiError('not_found');
        const actorRole = roles.get(actorId);
        const canOnlyTake = actorRole && isAtLeast(actorRole, 'admin') && grants.length === 0;
        if (host.ownerUserId !== actorId && !canOnlyTake) throw new ApiError('forbidden');
        if (userId === host.ownerUserId) throw new ApiError('validation_failed');
        const role = roles.get(userId);
        if (grants.length > 0 && !(role && isAtLeast(role, 'member'))) {
          throw new ApiError('grantee_not_member');
        }

        const ofHost = and(
          eq(hostControlGrants.orgId, orgId),
          eq(hostControlGrants.hostId, hostId),
        );
        const ofPerson = and(ofHost, eq(hostControlGrants.userId, userId));
        const [others] = await tx
          .select({ total: count() })
          .from(hostControlGrants)
          .where(and(ofHost, ne(hostControlGrants.userId, userId)));
        if (grants.length > 0 && (others?.total ?? 0) + grants.length > LIMITS.grantsPerHost) {
          throw new ApiError('limit_reached');
        }

        const before = await tx.select().from(hostControlGrants).where(ofPerson);
        const allowedIn = new Map(grants.map((g) => [g.repositoryRef, g.allowed]));
        const isSame =
          before.length === grants.length &&
          before.every((g) => sameActions(g.allowed, allowedIn.get(g.repositoryRef) ?? []));
        if (isSame) return;

        const refs = [...allowedIn.keys()];
        await tx
          .delete(hostControlGrants)
          .where(
            and(
              ofPerson,
              refs.length > 0 ? notInArray(hostControlGrants.repositoryRef, refs) : undefined,
            ),
          );
        if (grants.length > 0) {
          await tx
            .insert(hostControlGrants)
            .values(grants.map((grant) => ({ orgId, hostId, userId, ...grant })))
            .onConflictDoUpdate({
              target: [
                hostControlGrants.orgId,
                hostControlGrants.hostId,
                hostControlGrants.userId,
                hostControlGrants.repositoryRef,
              ],
              set: { allowed: sql`excluded.allowed` },
            });
        }

        // Neither the kind of a command nor the repository of its run ever change.
        const waiting = await tx
          .select({
            id: commands.id,
            kind: commands.kind,
            repositoryRef: runs.repositoryRef,
          })
          .from(commands)
          .innerJoin(runs, and(eq(runs.orgId, commands.orgId), eq(runs.id, commands.runId)))
          .where(
            and(
              eq(commands.orgId, orgId),
              eq(commands.hostId, hostId),
              eq(commands.requestedBy, userId),
              inArray(commands.state, [...NOT_STARTED]),
            ),
          );
        const uncovered = waiting
          .filter(({ kind, repositoryRef }) => !allowedIn.get(repositoryRef)?.includes(kind))
          .map(({ id }) => id);
        const expired =
          uncovered.length > 0
            ? await expireNotStarted(tx, orgId, inArray(commands.id, uncovered))
            : [];

        await recordAudit(tx, orgId, actor, [{ action: 'host.grants_changed', subjectId: hostId }]);
        await recordEvents(tx, orgId, actor, [
          { type: 'host.control.changed', resourceId: hostId, payload: {} },
          ...expired,
        ]);
      });
    },
  };
}
