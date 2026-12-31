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
  PlacementSchema,
  WorktreeSchema,
  type Agent,
  type Inventory,
  type Placement,
} from './response.js';

export interface ConfiguredRepositories {
  /** Every local reference. */
  refs: readonly string[];
  /** Local reference of the repository at that path, if any. */
  at(path: string): string | undefined;
}

type Turn = Pick<RuntimeSession, 'state' | 'lastTurnOutcome'>;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** ADR-005, "Estados". */
function toTurn({ state, mainAgent, programStatus, prompt, hasLivePty }: Agent): Turn {
  const outcome = mainAgent?.outcome;
  switch (state) {
    case 'working':
      // After an interruption in a terminal, Orca keeps this state for about two minutes while the
      // program already says that it is idle.
      return mainAgent?.state === 'working' && programStatus?.state === 'idle'
        ? { state: 'unknown' }
        : { state: 'working' };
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
      if (prompt !== '' || !hasLivePty) return { state: 'done' };
      // An open terminal without turns, or whose last one was interrupted. Orca can take seconds to
      // notice that a turn has started, so the program has to agree.
      return { state: !programStatus || programStatus.state === 'idle' ? 'idle' : 'unknown' };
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

/**
 * Says which configured repository a row belongs to: its local reference, `null` if it is none of
 * them, or `undefined` if it may be one of them but it cannot be known.
 */
function repositoryFinder(placements: Placement[], { refs, at }: ConfiguredRepositories) {
  // By repository id, according to its main worktree.
  const known = new Map<string, string | null | undefined>();
  const missing = new Set(refs);
  for (const { hostId, isMainWorktree, repoId, path, workspaceKind } of placements) {
    if (hostId !== 'local' || !path) continue;
    const ref = at(path) ?? null;
    if (isMainWorktree && repoId) {
      // Two main worktrees that disagree identify nothing.
      known.set(repoId, known.has(repoId) && known.get(repoId) !== ref ? undefined : ref);
    } else if (workspaceKind !== 'folder-workspace') {
      continue;
    }
    if (ref) missing.delete(ref);
  }
  return ({ path, repoId, isMainWorktree, workspaceKind }: Placement) => {
    if (!path) return undefined;
    const own = at(path);
    if (own) return own;
    // Nothing but its own path can link these to a repository.
    if (isMainWorktree || workspaceKind === 'folder-workspace') return null;
    if (!repoId) return undefined;
    if (known.has(repoId)) return known.get(repoId);
    // Orca does not list a main worktree hidden in its sidebar. It can only be a configured one if
    // some of those is missing from the list.
    return missing.size === 0 ? null : undefined;
  };
}

/** One session for rows that share an id but differ: what they agree on, in an unknown state. */
function reconcile(a: RuntimeSession, b: RuntimeSession): RuntimeSession {
  // Both are configured. Orca's order changes, so the choice does not depend on it.
  const [repositoryRef] = [a.repositoryRef, b.repositoryRef].sort();
  return {
    externalId: a.externalId,
    kind: 'unknown',
    agentType: a.agentType === b.agentType ? a.agentType : 'unknown',
    state: 'unknown',
    ...(repositoryRef && { repositoryRef }),
    ...(a.workspaceRef && a.workspaceRef === b.workspaceRef && { workspaceRef: a.workspaceRef }),
    ...(a.branch && a.branch === b.branch && { branch: a.branch }),
    observedAt: a.observedAt,
  };
}

const isFinished = ({ state }: RuntimeSession): boolean => state === 'done' || state === 'failed';

/**
 * Only sessions of configured repositories. A row known to belong to another one leaves no trace. A
 * row that may be configured but cannot be placed is not returned either, but it is declared.
 */
export function toSessionInventory(
  { worktrees: rows, hostScope, truncated }: Inventory,
  observedAt: string,
  repositories: ConfiguredRepositories,
): SessionInventory {
  // Nothing was asked for, so nothing can be missing.
  if (repositories.refs.length === 0) return { observedAt, sessions: [], omissions: [] };

  const omissions = new Set<InventoryOmission>();
  if (!hostScope.hostIds.includes('local')) omissions.add('hosts_omitted');
  if (truncated) omissions.add('truncated');

  const placements = rows.map((row) => PlacementSchema.safeParse(row).data);
  const repositoryOf = repositoryFinder(
    placements.filter((placement) => placement !== undefined),
    repositories,
  );

  const found = new Map<string, RuntimeSession>();
  for (const [index, placement] of placements.entries()) {
    if (!placement) {
      omissions.add('invalid_sessions');
      continue;
    }
    const { hostId, path, agents } = placement;
    if (hostId !== undefined && hostId !== 'local') continue;
    const repositoryRef = repositoryOf(placement);
    if (repositoryRef === null || (Array.isArray(agents) && agents.length === 0)) continue;
    const worktree = WorktreeSchema.safeParse(rows[index]);
    if (!worktree.success || !path) {
      omissions.add('invalid_sessions');
      continue;
    }
    if (repositoryRef === undefined) {
      omissions.add('unidentified_sessions');
      continue;
    }

    const branch = toBranch(worktree.data.branch);
    for (const row of worktree.data.agents) {
      const agent = AgentSchema.safeParse(row);
      if (!agent.success) {
        omissions.add('invalid_sessions');
        continue;
      }
      const { orcaSessionId } = agent.data;
      if (!orcaSessionId) {
        omissions.add('unidentified_sessions');
        continue;
      }
      const agentType = AgentTypeSchema.safeParse(agent.data.agentType);
      const session: RuntimeSession = {
        externalId: toExternalId(orcaSessionId),
        kind: 'unknown',
        agentType: agentType.success ? agentType.data : 'unknown',
        ...toTurn(agent.data),
        repositoryRef,
        workspaceRef: `ws-${sha256(worktree.data.worktreeId).slice(0, 32)}`,
        ...(branch && { branch }),
        observedAt,
      };
      const previous = found.get(session.externalId);
      if (previous && !isDeepStrictEqual(previous, session)) {
        found.set(session.externalId, reconcile(previous, session));
        omissions.add('unidentified_sessions');
      } else {
        found.set(session.externalId, session);
      }
    }
  }

  // Finished sessions pile up in Orca's list, so they are the first to go. The sort is stable:
  // otherwise, Orca's order remains.
  const sessions = [...found.values()].sort(
    (a, b) => Number(isFinished(a)) - Number(isFinished(b)),
  );
  if (sessions.length > LIMITS.sessionsPerInventory) omissions.add('truncated');

  return {
    observedAt,
    sessions: sessions.slice(0, LIMITS.sessionsPerInventory),
    omissions: [...omissions],
  };
}
