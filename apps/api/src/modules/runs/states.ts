import { commands, runs } from '@crewboard/database';
import { type CommandState, isTerminalRunState, type RunState } from '@crewboard/protocol';
import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import type { Tx } from '../../database.js';
import type { NewEvent } from '../events/record.js';

/** From `executing` on, the effect may have happened: it is never undone nor repeated (ADR-009). */
export const NOT_STARTED = [
  'queued',
  'leased',
  'acknowledged',
] as const satisfies readonly CommandState[];

export const commandEvent = (id: string, runId: string, state: CommandState): NewEvent => ({
  type: 'command.state.changed',
  resourceId: id,
  payload: { runId, state },
});

export interface RunRef {
  id: string;
  orgId: string;
  taskId: string;
}

/** The caller has the run locked and has checked that it can go to that state. */
export async function changeRun(
  tx: Tx,
  { id, orgId, taskId }: RunRef,
  state: RunState,
  agentSessionId?: string,
): Promise<NewEvent> {
  const isRunning = state === 'RUNNING' || state === 'WAITING_INPUT';
  await tx
    .update(runs)
    .set({
      state,
      updatedAt: sql`now()`,
      ...(isRunning && { startedAt: sql`coalesce(${runs.startedAt}, now())` }),
      ...(isTerminalRunState(state) && { finishedAt: sql`now()` }),
      ...(agentSessionId !== undefined && { agentSessionId }),
    })
    .where(and(eq(runs.orgId, orgId), eq(runs.id, id)));
  return { type: 'run.state.changed', resourceId: id, payload: { taskId, state } };
}

const CANCELLED_LAUNCH: Partial<Record<RunState, RunState>> = {
  QUEUED: 'CANCELLED',
  DISPATCHED: 'EXPIRED',
};

/**
 * Cancels the commands of `which` that have not started, and the runs that they were going to
 * launch. The caller has the locks that come before the runs in `organizations/locks.ts`.
 */
export async function expireNotStarted(tx: Tx, orgId: string, which: SQL): Promise<NewEvent[]> {
  const affected = and(eq(commands.orgId, orgId), inArray(commands.state, [...NOT_STARTED]), which);
  // Runs are locked before commands, so first look at which ones without locking.
  const candidates = await tx.select({ runId: commands.runId }).from(commands).where(affected);
  if (candidates.length === 0) return [];
  const lockedRuns = await tx
    .select({ id: runs.id, orgId: runs.orgId, taskId: runs.taskId, state: runs.state })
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
  if (locked.length === 0) return [];
  const lockedIds = locked.map(({ id }) => id);
  const expired = await tx
    .update(commands)
    .set({ state: 'expired' })
    .where(and(eq(commands.orgId, orgId), inArray(commands.id, lockedIds)))
    .returning({ id: commands.id, runId: commands.runId, kind: commands.kind });
  const events = expired.map(({ id, runId }) => commandEvent(id, runId, 'expired'));

  const launches = new Set(expired.filter((c) => c.kind === 'launch_agent').map((c) => c.runId));
  for (const run of lockedRuns) {
    const state = CANCELLED_LAUNCH[run.state];
    if (state && launches.has(run.id)) events.push(await changeRun(tx, run, state));
  }
  return events;
}
