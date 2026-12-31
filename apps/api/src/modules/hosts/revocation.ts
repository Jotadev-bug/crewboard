import {
  commands,
  hostControlGrants,
  hostCredentials,
  hosts,
  pairingCodes,
} from '@crewboard/database';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../../database.js';
import { type Actor, type NewEvent, recordAudit } from '../events/record.js';
import { expireNotStarted } from '../runs/states.js';

export type RevocationScope =
  /** Their hosts, and the commands they requested on the hosts of others. */
  { ownerUserId: string } | { hostId: string } | 'every host';

/**
 * The only way to revoke a host (ADR-010, point 5): the hosts of the scope with their credentials
 * and grants, and the commands that have not started, with their runs. A person also loses the
 * grants they had on the hosts of others. The agents of those machines are not stopped. Returns the
 * events, for `recordEvents`. The caller has the locks that come before the hosts in
 * `organizations/locks.ts`.
 */
export async function revokeHostsAndCommands(
  tx: Tx,
  orgId: string,
  actor: Actor,
  scope: RevocationScope,
): Promise<NewEvent[]> {
  const events: NewEvent[] = [];
  let inScope;
  let requestedBy: string | undefined;
  if (scope !== 'every host') {
    if ('hostId' in scope) inScope = eq(hosts.id, scope.hostId);
    else {
      requestedBy = scope.ownerUserId;
      inScope = eq(hosts.ownerUserId, requestedBy);
    }
  }

  const affectedHosts = await tx
    .select({ id: hosts.id, lastSeenAt: hosts.lastSeenAt, revokedAt: hosts.revokedAt })
    .from(hosts)
    .where(and(eq(hosts.orgId, orgId), inScope))
    .orderBy(asc(hosts.id))
    .for('no key update');
  const hostIds = affectedHosts.map(({ id }) => id);
  const active = affectedHosts.filter(({ revokedAt }) => revokedAt === null);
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

  if (hostIds.length === 0 && requestedBy === undefined) return events;
  const lost = await tx
    .delete(hostControlGrants)
    .where(
      and(
        eq(hostControlGrants.orgId, orgId),
        or(
          requestedBy === undefined ? undefined : eq(hostControlGrants.userId, requestedBy),
          hostIds.length > 0 ? inArray(hostControlGrants.hostId, hostIds) : undefined,
        ),
      ),
    )
    .returning({ hostId: hostControlGrants.hostId });
  // Those of the revoked hosts go with them, and nobody lists those hosts any more.
  const elsewhere = [...new Set(lost.map(({ hostId }) => hostId))]
    .filter((id) => !hostIds.includes(id))
    .sort();
  await recordAudit(
    tx,
    orgId,
    actor,
    elsewhere.map((id) => ({ action: 'host.grants_changed', subjectId: id })),
  );
  for (const id of elsewhere) {
    events.push({ type: 'host.control.changed', resourceId: id, payload: {} });
  }

  const affected = or(
    requestedBy === undefined ? undefined : eq(commands.requestedBy, requestedBy),
    hostIds.length > 0 ? inArray(commands.hostId, hostIds) : undefined,
  );
  if (affected) events.push(...(await expireNotStarted(tx, orgId, affected)));
  return events;
}

/**
 * Of someone who leaves or becomes a viewer. Apart from the function above because codes are locked
 * before tasks, and before the membership goes: the database would not let it go.
 */
export async function deletePairingCode(tx: Tx, orgId: string, userId: string): Promise<void> {
  await tx
    .delete(pairingCodes)
    .where(and(eq(pairingCodes.orgId, orgId), eq(pairingCodes.userId, userId)));
}
