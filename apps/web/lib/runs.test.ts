import type { CommandState, Host, RunState } from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';
import { createDemoData } from './api/memory/demo-data';
import { canStateSession, closeOutcomes, launchObstacle, needsReconciliation } from './runs';

const run = (state: RunState, launch: CommandState, sessionId: string | null = null) => {
  const [stored] = createDemoData().runs;
  return {
    ...stored!,
    state,
    sessionId,
    commands: [{ ...stored!.commands[0]!, state: launch }],
  };
};

describe('a run', () => {
  it('can be closed as the API allows', () => {
    const all = ['SUCCEEDED', 'FAILED', 'CANCELLED'];
    expect(closeOutcomes(run('QUEUED', 'queued'))).toEqual(['CANCELLED']);
    expect(closeOutcomes(run('DISPATCHED', 'acknowledged'))).toEqual(['CANCELLED']);
    expect(closeOutcomes(run('STARTING', 'executing'))).toEqual([]);
    expect(closeOutcomes(run('STARTING', 'succeeded'))).toEqual(all);
    expect(closeOutcomes(run('UNKNOWN', 'unknown'))).toEqual(all);
    expect(closeOutcomes(run('EXPIRED', 'expired'))).toEqual([]);
  });

  it('needs a person when nobody knows which agent is its own', () => {
    expect(needsReconciliation(run('STARTING', 'executing'))).toBe(false);
    expect(needsReconciliation(run('STARTING', 'succeeded'))).toBe(true);
    expect(needsReconciliation(run('UNKNOWN', 'unknown', 'one'))).toBe(true);
    expect(canStateSession(run('UNKNOWN', 'unknown'))).toBe(true);
    expect(canStateSession(run('UNKNOWN', 'unknown', 'one'))).toBe(false);
  });
});

it('says the first thing that prevents launching', () => {
  const host = createDemoData().hosts[0]!;
  const [entry] = host.control!;
  const cases: [Partial<Host>, ReturnType<typeof launchObstacle>][] = [
    [{}, null],
    [{ status: 'offline' }, 'offline'],
    [{ mode: 'monitor', control: [] }, 'monitor'],
    [{ control: [{ ...entry!, allowed: ['cancel_agent'], agentTypes: [] }] }, 'policy'],
    [{ control: [{ ...entry!, allowedToMe: [] }] }, 'not_granted'],
    [{ adapters: [] }, 'adapter'],
  ];
  for (const [change, obstacle] of cases) {
    expect(launchObstacle({ ...host, ...change })).toBe(obstacle);
  }
});
