import { describe, expect, it } from 'vitest';
import {
  CommandEnvelopeSchema,
  CommandReceiptSchema,
  DomainEventSchema,
  ERROR_STATUS,
  ErrorCodeSchema,
  ErrorResponseSchema,
  EventEnvelopeSchema,
  HeartbeatRequestSchema,
  InventoryRequestSchema,
  LeasedCommandSchema,
  LIMITS,
  PairRequestSchema,
  RuntimeSessionSchema,
} from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-26T12:00:00.000Z';

const session = {
  externalId: uuid(1),
  kind: 'chat',
  agentType: 'claude',
  state: 'working',
  observedAt: NOW,
};

const inventory = (sessions: unknown[]) => ({
  schemaVersion: 1,
  adapterType: 'mock',
  epoch: uuid(2),
  sequence: 1,
  inventory: { observedAt: NOW, sessions, omissions: [] },
});

const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('runtime session', () => {
  it('drops private fields before they are sent or stored', () => {
    const leaky = {
      ...session,
      title: 'secret',
      prompt: 'secret',
      lastAssistantMessage: 'secret',
      path: 'C:\\Users\\dev',
    };
    expect(RuntimeSessionSchema.parse(leaky)).toEqual(session);
  });

  it.each([
    ['externalId', 'C:\\Users\\dev\\demo'],
    ['externalId', '00000000::C:/Users/dev/demo'],
    ['externalId', '/home/dev/demo'],
    ['externalId', ''],
    ['repositoryRef', 'C:/Users/dev/demo'],
    ['repositoryRef', '../demo'],
    ['workspaceRef', '/home/dev/demo'],
    ['branch', 'refs/heads/main'],
    ['branch', 'C:/Users/dev/demo'],
    ['branch', '/home/dev/demo'],
    ['state', 'blocked'],
    ['observedAt', '2026-12-26T12:00:00+01:00'],
  ])('rejects %s = %j', (field, value) => {
    expect(accepts(RuntimeSessionSchema, { ...session, [field]: value })).toBe(false);
  });

  it('accepts ids that are not UUIDs and branches with slashes', () => {
    const value = { ...session, externalId: 'term_01:abc', branch: 'feat/dev-003' };
    expect(accepts(RuntimeSessionSchema, value)).toBe(true);
  });

  it.each([
    ['done', 'succeeded', true],
    ['done', 'cancelled', true],
    ['done', undefined, true],
    ['done', 'failed', false],
    ['failed', 'failed', true],
    ['failed', undefined, true],
    ['failed', 'succeeded', false],
    ['failed', 'cancelled', false],
    ['working', 'failed', true],
  ])('state %s with outcome %s: valid = %s', (state, lastTurnOutcome, valid) => {
    expect(accepts(RuntimeSessionSchema, { ...session, state, lastTurnOutcome })).toBe(valid);
  });
});

describe('connector messages', () => {
  it('accepts an empty inventory but not a missing one', () => {
    expect(accepts(InventoryRequestSchema, inventory([]))).toBe(true);
    expect(accepts(InventoryRequestSchema, { ...inventory([]), inventory: undefined })).toBe(false);
  });

  it('requires saying whether the inventory is complete', () => {
    const message = { ...inventory([]), inventory: { observedAt: NOW, sessions: [] } };
    expect(accepts(InventoryRequestSchema, message)).toBe(false);
  });

  it('rejects duplicated sessions, too many sessions and sequence 0', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => ({ ...session, externalId: uuid(n) }));
    expect(accepts(InventoryRequestSchema, inventory([session, session]))).toBe(false);
    expect(accepts(InventoryRequestSchema, inventory(many(LIMITS.sessionsPerInventory)))).toBe(
      true,
    );
    expect(accepts(InventoryRequestSchema, inventory(many(LIMITS.sessionsPerInventory + 1)))).toBe(
      false,
    );
    expect(accepts(InventoryRequestSchema, { ...inventory([]), sequence: 0 })).toBe(false);
  });

  it('fits the largest inventory in the body limit', () => {
    const largest = {
      ...session,
      externalId: 'x'.repeat(256),
      kind: 'terminal',
      agentType: 'x'.repeat(64),
      state: 'waiting_input',
      lastTurnOutcome: 'succeeded',
      repositoryRef: 'x'.repeat(128),
      workspaceRef: 'x'.repeat(128),
      // Three bytes per character in UTF-8.
      branch: '€'.repeat(255),
    };
    expect(accepts(RuntimeSessionSchema, largest)).toBe(true);
    const body = JSON.stringify(inventory(Array(LIMITS.sessionsPerInventory).fill(largest)));
    expect(Buffer.byteLength(body)).toBeLessThan(LIMITS.connectorBodyBytes);
  });

  it('reports an unavailable runtime with a reason instead of an empty inventory', () => {
    const heartbeat = (availability: unknown) => ({
      schemaVersion: 1,
      connectorVersion: '0.0.0',
      mode: 'monitor',
      adapters: [{ adapterType: 'mock', simulated: true, availability }],
    });
    expect(
      accepts(
        HeartbeatRequestSchema,
        heartbeat({ available: false, reason: 'runtime_unreachable' }),
      ),
    ).toBe(true);
    expect(accepts(HeartbeatRequestSchema, heartbeat({ available: false }))).toBe(false);
    expect(accepts(HeartbeatRequestSchema, heartbeat({ available: true, version: '1' }))).toBe(
      false,
    );
  });

  it('ignores an organization sent by the device', () => {
    const request = {
      schemaVersion: 1,
      code: 'ABCD-EFGH-JKMN',
      label: 'laptop',
      os: 'windows',
      connectorVersion: '0.0.0',
    };
    expect(PairRequestSchema.parse({ ...request, orgId: uuid(9) })).toEqual(request);
  });

  it('rejects another schema version', () => {
    expect(accepts(InventoryRequestSchema, { ...inventory([]), schemaVersion: 2 })).toBe(false);
  });
});

describe('commands and receipts', () => {
  const launch = {
    schemaVersion: 1,
    commandId: uuid(3),
    leaseId: uuid(4),
    leaseExpiresInMs: 60_000,
    kind: 'launch_agent',
    payload: {
      runId: uuid(5),
      adapterType: 'mock',
      repositoryRef: 'repo-demo',
      agentType: 'codex',
      taskTitle: 'Demo',
      taskInstructions: '',
    },
  };
  const receipt = { schemaVersion: 1, leaseId: uuid(4), occurredAt: NOW };

  it('accepts a launch and refuses a path as repository', () => {
    expect(LeasedCommandSchema.parse(launch)).toEqual(launch);
    const payload = { ...launch.payload, repositoryRef: '/home/dev/demo' };
    expect(accepts(LeasedCommandSchema, { ...launch, payload })).toBe(false);
  });

  it('refuses an unknown kind, but still reads what is needed to reject it', () => {
    const shell = { ...launch, kind: 'run_shell', payload: { command: 'whoami' } };
    expect(accepts(LeasedCommandSchema, shell)).toBe(false);
    expect(CommandEnvelopeSchema.parse(shell)).toMatchObject({
      commandId: uuid(3),
      leaseId: uuid(4),
    });
  });

  it.each([
    [{ status: 'acknowledged' }, true],
    [{ status: 'executing' }, true],
    [{ status: 'succeeded' }, false],
    [{ status: 'succeeded', result: { kind: 'launch_agent' } }, true],
    [{ status: 'failed' }, false],
    [{ status: 'failed', code: 'not_installed' }, true],
    [{ status: 'rejected', reason: 'policy_denied' }, true],
    [{ status: 'rejected' }, false],
    [{ status: 'unknown' }, true],
    [{ status: 'expired' }, false],
  ])('receipt %j: valid = %s', (body, valid) => {
    expect(accepts(CommandReceiptSchema, { ...receipt, ...body })).toBe(valid);
  });

  it('requires the lease and drops raw error text', () => {
    expect(accepts(CommandReceiptSchema, { ...receipt, leaseId: undefined })).toBe(false);
    const failed = { ...receipt, status: 'failed', code: 'timeout' };
    expect(CommandReceiptSchema.parse({ ...failed, message: 'C:\\Users\\dev' })).toEqual(failed);
  });
});

describe('events and errors', () => {
  // The example of PROJECT.md §9.2 with valid UUIDs and the fields added in v1.
  const event = {
    schemaVersion: 1,
    eventId: uuid(6),
    type: 'agent.session.updated',
    orgId: uuid(7),
    resourceId: uuid(8),
    occurredAt: '2026-12-26T12:00:00Z',
    payload: {
      hostId: uuid(9),
      state: 'working',
      listed: true,
      sourceSequence: 42,
      observedAt: '2026-12-26T11:59:59Z',
    },
  };

  it('accepts the documented event', () => {
    expect(DomainEventSchema.parse(event)).toEqual(event);
  });

  it('has the nine initial types plus members, projects, session links and host control', () => {
    const types = DomainEventSchema.options.map((option) => option.shape.type.value);
    expect(types.sort()).toEqual([
      'agent.session.updated',
      'command.state.changed',
      'host.control.changed',
      'host.status.changed',
      'member.changed',
      'project.created',
      'project.updated',
      'review.updated',
      'run.state.changed',
      'task.comment.created',
      'task.created',
      'task.moved',
      'task.session.changed',
      'task.updated',
    ]);
  });

  it('lets a client recognize and skip a type it does not know', () => {
    const future = { ...event, type: 'task.archived', payload: {} };
    expect(accepts(DomainEventSchema, future)).toBe(false);
    expect(accepts(EventEnvelopeSchema, future)).toBe(true);
  });

  it('maps every error code to an HTTP status of PROJECT.md §9.5, or 500', () => {
    for (const code of ErrorCodeSchema.options) {
      expect([400, 401, 403, 404, 409, 422, 429, 500, 503]).toContain(ERROR_STATUS[code]);
    }
    const body = { error: { code: 'some_future_code', message: 'Nope', requestId: 'req-1' } };
    expect(accepts(ErrorResponseSchema, body)).toBe(true);
  });
});
