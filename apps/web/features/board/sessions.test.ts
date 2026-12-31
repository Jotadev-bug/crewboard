import type { AgentSession } from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';
import { text } from '../../lib/text';
import { needsAttention, staleReason } from './sessions';

type Health = Parameters<typeof staleReason>[0];
const health = (status: AgentSession['host']['status'], available = true, listed = true) =>
  ({ host: { status }, adapter: { available }, listed }) as Health;

describe('staleReason', () => {
  it.each([
    [health('online'), false, null],
    [health('online'), true, 'page'],
    [health('revoked', false, false), false, 'revoked'],
    [health('offline', false, false), false, 'offline'],
    [health('online', false, false), false, 'adapter'],
    [health('online', true, false), false, 'unlisted'],
  ])('%j, page lost: %s -> %s', (session, lost, reason) => {
    expect(staleReason(session, lost)).toBe(reason);
  });
});

it('never says that the last known state is from now', () => {
  const now = Date.parse('2026-12-31T12:00:30.000Z');
  expect(text.agent.lastKnownAgo('2026-12-31T12:00:00.000Z', now)).toBe('hace menos de 1 min');
  expect(text.agent.lastKnownAgo('2026-12-31T09:00:00.000Z', now)).toBe('hace 3 h');
});

it('asks for attention also when the last turn failed', () => {
  expect(needsAttention({ state: 'idle', lastTurnOutcome: 'failed' })).toBe(true);
  expect(needsAttention({ state: 'waiting_input' })).toBe(true);
  expect(needsAttention({ state: 'done', lastTurnOutcome: 'succeeded' })).toBe(false);
});
