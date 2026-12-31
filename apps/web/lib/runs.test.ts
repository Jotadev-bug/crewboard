import type { CommandState, Host, RunState } from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';
import { createDemoData } from './api/memory/demo-data';
import {
  canStateSession,
  closeOutcomes,
  isBeingFound,
  launchObstacle,
  needsReconciliation,
  orderObstacle,
} from './runs';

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

  it('does not ask for a person while its agent is still expected to show up', () => {
    const launched = run('STARTING', 'succeeded');
    const asked = Date.parse(launched.createdAt);
    expect(isBeingFound(launched, asked + 30_000)).toBe(true);
    expect(isBeingFound(launched, asked + 121_000)).toBe(false);
    expect(isBeingFound(run('STARTING', 'executing'), asked)).toBe(false);
    expect(isBeingFound(run('UNKNOWN', 'unknown'), asked)).toBe(false);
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

it('says the first thing that prevents asking an agent for something', () => {
  const { hosts, runs } = createDemoData();
  const host = hosts[0]!;
  const its = {
    ...runs.find(({ state }) => state === 'RUNNING')!,
    adapter: { type: 'mock', simulated: true },
  };
  const [entry] = host.control!;
  const [adapter] = host.adapters;
  const { availability } = adapter!;
  if (!availability.available) throw new Error('The demo has an adapter');
  const without = {
    ...availability,
    capabilities: { ...availability.capabilities, sendMessage: false },
  };
  const of = (change: Partial<Host>, run = its) =>
    orderObstacle('send_message', run, { ...host, ...change });
  expect(of({})).toBeNull();
  expect(orderObstacle('send_message', its, undefined)).toBe('revoked');
  expect(of({ status: 'offline' })).toBe('offline');
  expect(of({ mode: 'monitor', control: [] })).toBe('monitor');
  expect(of({ control: [{ ...entry!, allowed: ['cancel_agent'] }] })).toBe('policy');
  expect(of({ control: [{ ...entry!, allowedToMe: ['cancel_agent'] }] })).toBe('not_granted');
  expect(of({ adapters: [] })).toBe('adapter');
  const unable = { adapters: [{ ...adapter!, availability: without }] };
  expect(of(unable)).toBe('unsupported');
  expect(orderObstacle('cancel_agent', its, { ...host, ...unable })).toBeNull();
  // A person stated its agent: the connector did not launch it.
  const [launch] = its.commands;
  expect(of({}, { ...its, commands: [{ ...launch!, state: 'unknown' }] })).toBe('other');
});
