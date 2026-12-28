import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { InventoryOmission, RuntimeSession, SessionInventory } from '@crewboard/adapter-core';
import {
  AgentTypeSchema,
  BranchNameSchema,
  ExternalSessionIdSchema,
  LIMITS,
} from '@crewboard/protocol';
import {
  AgentSchema,
  HostedSchema,
  WorktreeSchema,
  type Inventory,
  type Worktree,
} from './response.js';

/** Local reference of the configured repository at that path, if any. */
export type ResolveRepository = (path: string) => string | undefined;

type Turn = Pick<RuntimeSession, 'state' | 'lastTurnOutcome'>;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** ADR-005, "Estados". `working`, `blocked` and `waiting` have not been observed yet. */
function toTurn(state: string, outcome: string | null | undefined): Turn {
  switch (state) {
    case 'working':
      return { state: 'working' };
    case 'blocked':
    case 'waiting':
      return { state: 'waiting_input' };
    case 'done':
      break;
    default:
      return { state: 'unknown' };
  }
  switch (outcome) {
    case undefined:
    case null:
      return { state: 'done' };
    case 'success':
      return { state: 'done', lastTurnOutcome: 'succeeded' };
    case 'failure':
      return { state: 'failed', lastTurnOutcome: 'failed' };
    case 'cancellation':
      return { state: 'done', lastTurnOutcome: 'cancelled' };
    default:
      return { state: 'unknown' };
  }
}

const toExternalId = (id: string): string =>
  ExternalSessionIdSchema.safeParse(id).success ? id : `sha256.${sha256(id)}`;

function toBranch(branch: string | null | undefined): string | undefined {
  const name = BranchNameSchema.safeParse(branch?.replace(/^refs\/heads\//, ''));
  return name.success ? name.data : undefined;
}

/** Resolves a worktree by its own path or, failing that, by the main worktree of its repository. */
function repositoryFinder(worktrees: Worktree[], resolve: ResolveRepository) {
  const byRepoId = new Map<string, string | undefined>();
  for (const { isMainWorktree, repoId, path } of worktrees) {
    if (!isMainWorktree || !repoId || !path) continue;
    const ref = resolve(path);
    // Two main worktrees that disagree identify nothing.
    const conflict = byRepoId.has(repoId) && byRepoId.get(repoId) !== ref;
    byRepoId.set(repoId, conflict ? undefined : ref);
  }
  return ({ path, repoId }: Worktree): string | undefined =>
    (path ? resolve(path) : undefined) ?? (repoId ? byRepoId.get(repoId) : undefined);
}

/** Lowest first, for the cut at the contract limit: finished sessions pile up in Orca's list. */
const priority = ({ repositoryRef, state }: RuntimeSession): number =>
  (repositoryRef ? 0 : 2) + (state === 'done' || state === 'failed' ? 1 : 0);

export function toSessionInventory(
  { worktrees: rows, hostScope, truncated }: Inventory,
  observedAt: string,
  resolve: ResolveRepository,
): SessionInventory {
  const omissions = new Set<InventoryOmission>();
  if (!hostScope.hostIds.includes('local')) omissions.add('hosts_omitted');
  if (truncated) omissions.add('truncated');

  const worktrees: Worktree[] = [];
  for (const row of rows) {
    const host = HostedSchema.safeParse(row);
    if (host.success && host.data.hostId !== 'local') continue;
    const worktree = WorktreeSchema.safeParse(row);
    if (host.success && worktree.success) worktrees.push(worktree.data);
    else omissions.add('invalid_sessions');
  }

  const repositoryOf = repositoryFinder(worktrees, resolve);
  // `null` marks an id shared by rows that contradict each other.
  const found = new Map<string, RuntimeSession | null>();
  for (const worktree of worktrees) {
    const repositoryRef = repositoryOf(worktree);
    const branch = toBranch(worktree.branch);
    for (const row of worktree.agents) {
      const agent = AgentSchema.safeParse(row);
      if (!agent.success || !AgentTypeSchema.safeParse(agent.data.agentType).success) {
        omissions.add('invalid_sessions');
        continue;
      }
      const { orcaSessionId, agentType, state, mainAgent } = agent.data;
      if (!orcaSessionId) {
        omissions.add('unidentified_sessions');
        continue;
      }
      const session: RuntimeSession = {
        externalId: toExternalId(orcaSessionId),
        kind: 'unknown',
        agentType,
        ...toTurn(state, mainAgent?.outcome),
        ...(repositoryRef && { repositoryRef }),
        workspaceRef: `ws-${sha256(worktree.worktreeId).slice(0, 32)}`,
        ...(branch && { branch }),
        observedAt,
      };
      const previous = found.get(session.externalId);
      if (previous === undefined) {
        found.set(session.externalId, session);
      } else if (!isDeepStrictEqual(previous, session)) {
        found.set(session.externalId, null);
        omissions.add('unidentified_sessions');
      }
    }
  }

  // The sort is stable: within the same priority, Orca's order remains.
  const sessions = [...found.values()]
    .filter((session) => session !== null)
    .sort((a, b) => priority(a) - priority(b));
  if (sessions.length > LIMITS.sessionsPerInventory) omissions.add('truncated');

  return {
    observedAt,
    sessions: sessions.slice(0, LIMITS.sessionsPerInventory),
    omissions: [...omissions],
  };
}
