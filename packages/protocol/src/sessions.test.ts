import { describe, expect, it } from 'vitest';
import {
  AgentSessionSchema,
  DomainEventSchema,
  isSessionCurrent,
  LIMITS,
  SessionListQuerySchema,
  SessionListResponseSchema,
  type AgentSession,
} from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-31T12:00:00.000Z';

const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const session: AgentSession = {
  id: uuid(1),
  host: { id: uuid(2), label: 'laptop', ownerUserId: uuid(3), status: 'online', lastSeenAt: NOW },
  adapter: { type: 'orca', simulated: false, available: true },
  kind: 'chat',
  agentType: 'claude',
  state: 'working',
  observedAt: NOW,
  listed: true,
  task: null,
};

describe('agent sessions', () => {
  it('describes a session, linked or not', () => {
    expect(AgentSessionSchema.parse(session)).toEqual(session);
    const linked = {
      ...session,
      lastTurnOutcome: 'succeeded',
      repositoryRef: 'crewboard',
      branch: 'feat/sessions',
      task: { id: uuid(4), projectId: uuid(5), title: 'Show the agents' },
    };
    expect(AgentSessionSchema.parse(linked)).toEqual(linked);
  });

  it('drops the id of the runtime and refuses a path', () => {
    const internal = { externalSessionId: 'abc', workspaceRef: 'ws-1' };
    expect(AgentSessionSchema.parse({ ...session, ...internal })).toEqual(session);
    expect(accepts(AgentSessionSchema, { ...session, repositoryRef: 'C:\\work\\app' })).toBe(false);
  });

  it.each<[string, Partial<AgentSession>, boolean]>([
    ['reachable', {}, true],
    ['host offline', { host: { ...session.host, status: 'offline' } }, false],
    ['host revoked', { host: { ...session.host, status: 'revoked' } }, false],
    ['runtime unreachable', { adapter: { ...session.adapter, available: false } }, false],
    ['not listed', { listed: false }, false],
  ])('%s: current = %s', (_name, change, current) => {
    const changed = AgentSessionSchema.parse({ ...session, ...change });
    expect(isSessionCurrent(changed)).toBe(current);
    // Whatever happens to the machine, the last state stays.
    expect(changed.state).toBe('working');
  });

  it('filters by project or by host, not both', () => {
    expect(accepts(SessionListQuerySchema, {})).toBe(true);
    expect(accepts(SessionListQuerySchema, { projectId: uuid(1) })).toBe(true);
    expect(accepts(SessionListQuerySchema, { hostId: uuid(1) })).toBe(true);
    expect(accepts(SessionListQuerySchema, { projectId: uuid(1), hostId: uuid(2) })).toBe(false);
    expect(accepts(SessionListQuerySchema, { hostId: 'laptop' })).toBe(false);
  });

  it('holds a whole board, and always says whether it is truncated', () => {
    const list = (length: number) => ({
      schemaVersion: 1,
      sessions: Array<AgentSession>(length).fill(session),
      truncated: false,
    });
    expect(LIMITS.sessionsPerList).toBeGreaterThanOrEqual(LIMITS.tasksPerBoard);
    expect(accepts(SessionListResponseSchema, list(LIMITS.sessionsPerList))).toBe(true);
    expect(accepts(SessionListResponseSchema, list(LIMITS.sessionsPerList + 1))).toBe(false);
    expect(accepts(SessionListResponseSchema, { ...list(1), truncated: undefined })).toBe(false);
  });

  it('announces a link without the title of the task', () => {
    const event = {
      schemaVersion: 1,
      eventId: uuid(6),
      orgId: uuid(7),
      resourceId: uuid(4),
      occurredAt: NOW,
      type: 'task.session.changed',
    };
    const payload = { projectId: uuid(5), sessionId: uuid(1), linked: true };
    const parsed = DomainEventSchema.parse({ ...event, payload: { ...payload, title: 'Secret' } });
    expect(parsed.payload).toEqual(payload);
    expect(accepts(DomainEventSchema, { ...event, payload: { projectId: uuid(5) } })).toBe(false);
  });
});
