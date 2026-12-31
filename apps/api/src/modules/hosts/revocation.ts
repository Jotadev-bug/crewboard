import { commands, hostCredentials, hosts, pairingCodes, runs } from '@crewboard/database';
import type { RunState } from '@crewboard/protocol';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../../database.js';
import { type Actor, type NewEvent, recordAudit } from '../events/record.js';

/** Not started yet: from `executing` on, the effect may have happened (ADR-009). */
const NOT_STARTED = ['queued', 'leased', 'acknowledged'] as const;

const CANCELLED_LAUNCH: Partial<Record<RunState, RunState>> = {
  QUEUED: 'CANCELLED',
  DISPATCHED: 'EXPIRED',
};

export type RevocationScope =
  /** Their hosts, and the commands they requested on the hosts of others. */
  { ownerUserId: string } | { hostId: string } | 'every host';

/**
 * The only way to revoke a host (ADR-010, point 5): the hosts of the scope with their credentials,
 * and the commands that have not started, with their runs. The agents of those machines are not
 * stopped. Returns the events, for `recordEvents`. The caller has the locks that come before the
 * hosts in `organizations/locks.ts`. DEV-013 (grants) adds here what a person loses.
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
  const affected = and(
    eq(commands.orgId, orgId),
    inArray(commands.state, [...NOT_STARTED]),
    or(
      requestedBy === undefined ? undefined : eq(commands.requestedBy, requestedBy),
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

/**
 * Of someone who leaves or becomes a viewer. Apart from the function above because codes are locked
 * before tasks, and before the membership goes: the database would not let it go.
 */
export async function deletePairingCode(tx: Tx, orgId: string, userId: string): Promise<void> {
  await tx
    .delete(pairingCodes)
    .where(and(eq(pairingCodes.orgId, orgId), eq(pairingCodes.userId, userId)));
}
