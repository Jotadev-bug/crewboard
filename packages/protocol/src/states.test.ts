import { describe, expect, it } from 'vitest';
import {
  canTransitionCommand,
  canTransitionRun,
  canTransitionTask,
  COMMAND_STATES,
  COMMAND_TRANSITIONS,
  isTerminalCommandState,
  isTerminalRunState,
  RUN_STATES,
  RUN_TRANSITIONS,
  TASK_STATES,
  TASK_TRANSITIONS,
} from './index.js';

const reachable = (from: string, graph: Record<string, readonly string[]>): string[] => {
  const seen = new Set([from]);
  for (const state of seen) for (const next of graph[state] ?? []) seen.add(next);
  return [...seen].sort();
};

const edges = (graph: Record<string, readonly string[]>): string[] =>
  Object.entries(graph).flatMap(([from, targets]) => targets.map((to) => `${from} -> ${to}`));

describe('state machines', () => {
  it('has the task transitions of PROJECT.md §10.1 and no others', () => {
    expect(edges(TASK_TRANSITIONS).sort()).toEqual(
      [
        'Todo -> Ready',
        'Ready -> InProgress',
        'InProgress -> NeedsInput',
        'NeedsInput -> InProgress',
        'InProgress -> InReview',
        'InReview -> InProgress',
        'InReview -> Done',
        'InProgress -> Blocked',
        'Blocked -> Ready',
        'Done -> Todo',
      ].sort(),
    );
  });

  it('has the run transitions of PROJECT.md §10.2 plus the three of ADR-009', () => {
    expect(edges(RUN_TRANSITIONS).sort()).toEqual(
      [
        'QUEUED -> DISPATCHED',
        'DISPATCHED -> STARTING',
        'STARTING -> RUNNING',
        'RUNNING -> WAITING_INPUT',
        'WAITING_INPUT -> RUNNING',
        'RUNNING -> SUCCEEDED',
        'RUNNING -> FAILED',
        'RUNNING -> CANCELLED',
        'STARTING -> FAILED',
        'STARTING -> UNKNOWN',
        'DISPATCHED -> REJECTED',
        'DISPATCHED -> EXPIRED',
        'DISPATCHED -> UNKNOWN',
        'RUNNING -> UNKNOWN',
        'UNKNOWN -> RUNNING',
        'UNKNOWN -> SUCCEEDED',
        'UNKNOWN -> FAILED',
        'UNKNOWN -> CANCELLED',
        // ADR-009
        'QUEUED -> EXPIRED',
        'QUEUED -> CANCELLED',
        'WAITING_INPUT -> UNKNOWN',
      ].sort(),
    );
  });

  it('can reach every state from the initial one', () => {
    expect(reachable('Todo', TASK_TRANSITIONS)).toEqual([...TASK_STATES].sort());
    expect(reachable('QUEUED', RUN_TRANSITIONS)).toEqual([...RUN_STATES].sort());
    expect(reachable('queued', COMMAND_TRANSITIONS)).toEqual([...COMMAND_STATES].sort());
  });

  it('marks as terminal exactly the states without a way out', () => {
    for (const state of RUN_STATES) {
      expect(isTerminalRunState(state)).toBe(RUN_TRANSITIONS[state].length === 0);
    }
    for (const state of COMMAND_STATES) {
      expect(isTerminalCommandState(state)).toBe(COMMAND_TRANSITIONS[state].length === 0);
    }
  });

  it('never returns a command to the queue or expires it once the effect may have started', () => {
    const afterStart = reachable('executing', COMMAND_TRANSITIONS);
    expect(afterStart).not.toContain('queued');
    expect(afterStart).not.toContain('leased');
    expect(afterStart).not.toContain('expired');
  });

  it('refuses shortcuts', () => {
    expect(canTransitionTask('InProgress', 'Done')).toBe(false);
    expect(canTransitionTask('InReview', 'Done')).toBe(true);
    expect(canTransitionRun('UNKNOWN', 'QUEUED')).toBe(false);
    expect(canTransitionCommand('leased', 'succeeded')).toBe(false);
  });
});
