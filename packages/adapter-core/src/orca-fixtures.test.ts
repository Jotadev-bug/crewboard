import { readFileSync } from 'node:fs';
import {
  AdapterAvailabilitySchema,
  SessionInventorySchema,
  type InventoryOmission,
  type RuntimeSession,
  type RuntimeState,
  type TurnOutcome,
} from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';

// Checks that the contract can express what a real runtime returned. The mapping below is the one
// decided in ADR-005, written only for this test: the adapter itself belongs to packages/adapter-orca.

interface OrcaAgent {
  orcaSessionId: string;
  agentType: string;
  state: string;
  mainAgent: { outcome?: string };
}

interface OrcaWorktrees {
  worktrees: { branch: string; agents: OrcaAgent[] }[];
  hostScope: { hostIds: string[] };
  truncated: boolean;
}

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../adapter-orca/fixtures/1.4.313/win32/${name}.json`, import.meta.url),
      'utf8',
    ),
  ).stdout;

const observedAt = '2026-12-26T12:00:00.000Z';

function turn(
  state: string,
  outcome?: string,
): { state: RuntimeState; lastTurnOutcome?: TurnOutcome } {
  if (state === 'working') return { state: 'working' };
  if (state === 'blocked' || state === 'waiting') return { state: 'waiting_input' };
  if (state !== 'done') return { state: 'unknown' };
  if (outcome === undefined) return { state: 'done' };
  if (outcome === 'success') return { state: 'done', lastTurnOutcome: 'succeeded' };
  if (outcome === 'failure') return { state: 'failed', lastTurnOutcome: 'failed' };
  if (outcome === 'cancellation') return { state: 'done', lastTurnOutcome: 'cancelled' };
  return { state: 'unknown' };
}

function toInventory(result: OrcaWorktrees) {
  const sessions = result.worktrees.flatMap(({ branch, agents }) =>
    agents.map((agent): RuntimeSession => ({
      externalId: agent.orcaSessionId,
      kind: 'unknown',
      agentType: agent.agentType,
      ...turn(agent.state, agent.mainAgent.outcome),
      ...(branch ? { branch: branch.replace(/^refs\/heads\//, '') } : {}),
      observedAt,
    })),
  );
  const omissions: InventoryOmission[] = [];
  if (!result.hostScope.hostIds.includes('local')) omissions.push('hosts_omitted');
  if (result.truncated) omissions.push('truncated');
  return { observedAt, sessions, omissions };
}

describe('contract against the Orca 1.4.313 fixtures', () => {
  const inventory = toInventory(fixture('worktree-ps').result);

  it('represents every observed session without losing or adding anything', () => {
    expect(SessionInventorySchema.parse(inventory)).toEqual(inventory);
    expect(inventory.omissions).toEqual([]);
  });

  it('keeps success, failure, cancellation and silence apart', () => {
    const seen = inventory.sessions.map((s) => `${s.state}/${s.lastTurnOutcome ?? 'not reported'}`);
    expect([...new Set(seen)].sort()).toEqual([
      'done/cancelled',
      'done/not reported',
      'done/succeeded',
      'failed/failed',
    ]);
  });

  it('does not let the private data of the fixture through', () => {
    const json = JSON.stringify(SessionInventorySchema.parse(inventory));
    expect(json).not.toMatch(/Synthetic|Users|::/);
  });

  it('refuses the worktree id, which contains an absolute path', () => {
    const { worktreeId } = fixture('worktree-ps').result.worktrees[1];
    const sessions = [{ ...inventory.sessions[0], workspaceRef: worktreeId }];
    expect(SessionInventorySchema.safeParse({ ...inventory, sessions }).success).toBe(false);
  });

  it('tells a truncated or hostless listing from a complete one', () => {
    const real = fixture('worktree-ps').result;
    const cut = { ...real, truncated: true, hostScope: { hostIds: [], omittedHostIds: ['local'] } };
    expect(toInventory(cut).omissions).toEqual(['hosts_omitted', 'truncated']);
  });

  it('tells a real empty list from a runtime that is off', () => {
    expect(fixture('agent-list-empty')).toMatchObject({ ok: true, result: { agents: [] } });
    expect(fixture('agent-list-runtime-off')).toMatchObject({
      ok: false,
      error: { code: 'runtime_unavailable' },
    });
  });

  it.each(['status-ready', 'status-not-running', 'status-stale-bootstrap'])(
    'represents %s as an availability',
    (name) => {
      const { reachable, appVersion } = fixture(name).result.runtime;
      const availability = reachable
        ? {
            available: true,
            version: appVersion,
            versionTested: true,
            capabilities: { listSessions: true, launch: false, sendMessage: false, cancel: false },
          }
        : { available: false, reason: 'runtime_unreachable' };
      expect(AdapterAvailabilitySchema.parse(availability)).toEqual(availability);
      expect(availability.available).toBe(name === 'status-ready');
    },
  );
});
