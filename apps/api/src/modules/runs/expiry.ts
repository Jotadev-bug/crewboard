import { commands, hosts, runs } from '@crewboard/database';
import { canTransitionRun, type CommandState, type RunState } from '@crewboard/protocol';
import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { type Db, inTransaction } from '../../database.js';
import { type NewEvent, recordEvents } from '../events/record.js';
import { changeRun, commandEvent } from './states.js';

export const EXPIRY_INTERVAL_MS = 10_000;

const clock = sql`clock_timestamp()`;

/** Nobody took it in time, or whoever did has not said anything else in time. */
const isOverdue = or(
  and(eq(commands.state, 'queued'), lte(commands.expiresAt, clock)),
  and(
    inArray(commands.state, ['leased', 'acknowledged', 'executing']),
    lte(commands.leaseUntil, clock),
  ),
);

async function expireOfHost(db: Db, orgId: string, hostId: string): Promise<void> {
  await inTransaction(db, async (tx) => {
    // Also a revoked host: its last command still has to end somehow.
    await tx
      .select({ id: hosts.id })
      .from(hosts)
      .where(and(eq(hosts.orgId, orgId), eq(hosts.id, hostId)))
      .for('no key update');
    const isAffected = and(eq(commands.orgId, orgId), eq(commands.hostId, hostId), isOverdue);
    const candidates = await tx.select({ runId: commands.runId }).from(commands).where(isAffected);
    if (candidates.length === 0) return;
    const runIds = [...new Set(candidates.map(({ runId }) => runId))];
    const lockedRuns = await tx
      .select({ id: runs.id, orgId: runs.orgId, taskId: runs.taskId, state: runs.state })
      .from(runs)
      .where(and(eq(runs.orgId, orgId), inArray(runs.id, runIds)))
      .orderBy(asc(runs.id))
      .for('no key update');
    const byId = new Map(lockedRuns.map((run) => [run.id, run]));
    const overdue = await tx
      .select({
        id: commands.id,
        runId: commands.runId,
        kind: commands.kind,
        state: commands.state,
        isStale: sql<boolean>`${commands.expiresAt} <= ${clock}`,
      })
      .from(commands)
      .where(and(isAffected, inArray(commands.runId, runIds)))
      .orderBy(asc(commands.createdAt), asc(commands.id))
      .for('no key update');

    const events: NewEvent[] = [];
    for (const { id, runId, kind, state, isStale } of overdue) {
      // After `executing` the effect may have happened: nobody gets that command again.
      const next: CommandState = state === 'executing' ? 'unknown' : isStale ? 'expired' : 'queued';
      await tx
        .update(commands)
        .set({ state: next, ...(next === 'queued' && { leaseId: null, leaseUntil: null }) })
        .where(and(eq(commands.orgId, orgId), eq(commands.id, id)));
      events.push(commandEvent(id, runId, next));
      const run = byId.get(runId);
      if (kind !== 'launch_agent' || next === 'queued' || !run) continue;
      const runState: RunState = next === 'unknown' ? 'UNKNOWN' : 'EXPIRED';
      if (canTransitionRun(run.state, runState)) events.push(await changeRun(tx, run, runState));
    }
    await recordEvents(tx, orgId, { kind: 'system' }, events);
  });
}

/**
 * Ends the commands and leases whose time has passed. It is the only one that does: everybody else
 * only looks at the clock. Doing it twice, or from two processes, changes nothing.
 */
export async function expireCommands(db: Db, log: FastifyBaseLogger): Promise<void> {
  const waiting = await db
    .selectDistinct({ orgId: commands.orgId, hostId: commands.hostId })
    .from(commands)
    .where(isOverdue);
  for (const { orgId, hostId } of waiting) {
    try {
      await expireOfHost(db, orgId, hostId);
    } catch (err) {
      // The others do not wait for this one. The next round tries again.
      log.error({ event: 'commands.expiry_failed', orgId, hostId, err }, 'commands not expired');
    }
  }
}
