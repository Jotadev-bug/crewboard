import { type AgentSession, isSessionCurrent, type Run } from '@crewboard/protocol';

/** Why the state of an agent is only the last known one. `page`: ours could not be refreshed. */
export type StaleReason = 'page' | 'revoked' | 'offline' | 'adapter' | 'unlisted';

/** The first reason that explains the others, or null if the state is the present one. */
export function staleReason(
  session: Pick<AgentSession, 'host' | 'adapter' | 'listed'>,
  pageLost: boolean,
): StaleReason | null {
  if (pageLost) return 'page';
  if (isSessionCurrent(session)) return null;
  if (session.host.status !== 'online') return session.host.status;
  return session.adapter.available ? 'unlisted' : 'adapter';
}

/** Someone has to look at it. It says nothing about the state of the task. */
export const needsAttention = ({
  state,
  lastTurnOutcome,
}: Pick<AgentSession, 'state' | 'lastTurnOutcome'>): boolean =>
  state === 'failed' || state === 'waiting_input' || lastTurnOutcome === 'failed';

/** The same for the runs of its tasks that have not ended. */
export interface BoardRuns {
  byTask: ReadonlyMap<string, Run> | undefined;
  lost: boolean;
}

/** What the board knows about the agents of its tasks. */
export interface BoardSessions {
  /** By task. Undefined if they have not been read: it is not the same as having none. */
  byTask: ReadonlyMap<string, AgentSession> | undefined;
  /** When they were read. */
  loadedAt: number;
  /** They cannot be read now. */
  failed: boolean;
  /** What is shown may be old. */
  lost: boolean;
}
