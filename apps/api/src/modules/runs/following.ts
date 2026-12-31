import { ACTIVE_RUN_STATES, agentSessions, commands, runs, tasks } from '@crewboard/database';
import { type RunState, type RuntimeState, TERMINAL_RUN_STATES } from '@crewboard/protocol';
import { aliasedTable, and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { sqlErrorOf, type Tx } from '../../database.js';
import type { NewEvent } from '../events/record.js';
import { changeRun, type RunRef } from './states.js';

/** What a session says about its run. Any other state changes nothing: a turn is not a run. */
const RUN_STATE_OF: Partial<Record<RuntimeState, RunState>> = {
  working: 'RUNNING',
  waiting_input: 'WAITING_INPUT',
};

/** Where a session counts. Before, nothing has started; after, a person said how it ended. */
const FOLLOWED = [
  'STARTING',
  'RUNNING',
  'WAITING_INPUT',
  'UNKNOWN',
] as const satisfies readonly RunState[];

interface SessionRef {
  id: string;
  /** The task it is linked to. */
  taskId: string | null;
}

/** Whether some other run that has not ended has this session. */
export async function isInUse(tx: Tx, run: RunRef, sessionId: string): Promise<boolean> {
  const [other] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.orgId, run.orgId),
        eq(runs.agentSessionId, sessionId),
        ne(runs.id, run.id),
        inArray(runs.state, [...ACTIVE_RUN_STATES]),
      ),
    )
    .limit(1);
  return other !== undefined;
}

type LinkingRun = RunRef & { attempt: number };

/**
 * Whether the session of a run can be linked to its task: when both are free, or already linked to
 * each other. The session of an earlier run of that task, already finished, gives up its place.
 * Undefined if there is another link, which is not touched.
 */
export async function findPlace(
  tx: Tx,
  { orgId, taskId, attempt }: LinkingRun,
  session: SessionRef,
): Promise<{ projectId: string; linkedId: string | null } | undefined> {
  if (session.taskId !== null && session.taskId !== taskId) return undefined;
  const [place] = await tx
    .select({ projectId: tasks.projectId, linkedId: agentSessions.id })
    .from(tasks)
    .leftJoin(
      agentSessions,
      and(eq(agentSessions.orgId, tasks.orgId), eq(agentSessions.taskId, tasks.id)),
    )
    .where(and(eq(tasks.orgId, orgId), eq(tasks.id, taskId)));
  if (!place) throw new Error('A run lacks its task');
  if (place.linkedId === null || place.linkedId === session.id) return place;
  const [earlier] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.orgId, orgId),
        eq(runs.taskId, taskId),
        eq(runs.agentSessionId, place.linkedId),
        lt(runs.attempt, attempt),
        inArray(runs.state, [...TERMINAL_RUN_STATES]),
      ),
    )
    .limit(1);
  return earlier && place;
}

/** Undefined if there is no place for the link, or someone else takes it at the same time. */
export async function linkToTask(
  tx: Tx,
  run: LinkingRun,
  session: SessionRef,
): Promise<NewEvent[] | undefined> {
  const { orgId, taskId } = run;
  const place = await findPlace(tx, run, session);
  if (!place) return undefined;
  const { projectId, linkedId } = place;
  if (linkedId === session.id) return [];
  try {
    // A savepoint: someone may be linking the same task to a session of another host.
    return await tx.transaction(async (step) => {
      const change = async (sessionId: string, linked: boolean): Promise<NewEvent> => {
        await step
          .update(agentSessions)
          .set({ taskId: linked ? taskId : null })
          .where(and(eq(agentSessions.orgId, orgId), eq(agentSessions.id, sessionId)));
        return {
          type: 'task.session.changed',
          resourceId: taskId,
          payload: { projectId, sessionId, linked },
        };
      };
      const events = linkedId === null ? [] : [await change(linkedId, false)];
      events.push(await change(session.id, true));
      return events;
    });
  } catch (error) {
    if (sqlErrorOf(error)?.code === '23505') return undefined;
    throw error;
  }
}

/**
 * Gives each run of an adapter the session that its receipt named, and moves it as that session
 * does. Called when an inventory is saved and when a launch succeeds, because either can come first.
 * A session that is missing, unknown or out of reach says nothing about its run.
 *
 * The host must be locked. Whoever changes a run in one of these states locks it first.
 */
export async function followSessions(
  tx: Tx,
  { orgId, hostId, adapterType }: { orgId: string; hostId: string; adapterType: string },
): Promise<NewEvent[]> {
  const launch = aliasedTable(commands, 'launch');
  const found = await tx
    .select({
      run: {
        id: runs.id,
        orgId: runs.orgId,
        taskId: runs.taskId,
        attempt: runs.attempt,
        state: runs.state,
        agentSessionId: runs.agentSessionId,
      },
      session: {
        id: agentSessions.id,
        taskId: agentSessions.taskId,
        runtimeState: agentSessions.runtimeState,
        listed: agentSessions.listed,
      },
    })
    .from(runs)
    .innerJoin(
      launch,
      and(
        eq(launch.orgId, runs.orgId),
        eq(launch.hostId, runs.hostId),
        eq(launch.runId, runs.id),
        eq(launch.kind, 'launch_agent'),
      ),
    )
    .innerJoin(
      agentSessions,
      and(
        eq(agentSessions.orgId, runs.orgId),
        eq(agentSessions.hostId, runs.hostId),
        eq(agentSessions.adapterType, runs.adapterType),
        or(
          eq(agentSessions.id, runs.agentSessionId),
          and(
            sql`${runs.agentSessionId} is null`,
            eq(launch.state, 'succeeded'),
            eq(agentSessions.externalSessionId, sql`${launch.result} ->> 'externalSessionId'`),
          ),
        ),
      ),
    )
    .where(
      and(
        eq(runs.orgId, orgId),
        eq(runs.hostId, hostId),
        eq(runs.adapterType, adapterType),
        inArray(runs.state, [...FOLLOWED]),
      ),
    )
    .orderBy(runs.id);

  const events: NewEvent[] = [];
  for (const { run, session } of found) {
    const told = session.listed ? RUN_STATE_OF[session.runtimeState] : undefined;
    if (run.agentSessionId !== null) {
      if (told && told !== run.state) events.push(await changeRun(tx, run, told));
    } else if (!(await isInUse(tx, run, session.id))) {
      events.push(await changeRun(tx, run, told ?? 'RUNNING', session.id));
      events.push(...((await linkToTask(tx, run, session)) ?? []));
    }
  }
  return events;
}
