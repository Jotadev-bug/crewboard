import { describe, expect, it } from 'vitest';
import {
  CloseRunRequestSchema,
  COMMAND_TIMEOUT_SECONDS,
  EXECUTION_LEASE_SECONDS,
  HeartbeatRequestSchema,
  HostSchema,
  LIMITS,
  type RunDetail,
  RunDetailSchema,
  RunListQuerySchema,
  SendRunMessageRequestSchema,
  SetHostGrantsRequestSchema,
} from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-31T12:00:00.000Z';

const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const repository = {
  repositoryRef: 'crewboard',
  allowed: ['launch_agent', 'send_message'],
  agentTypes: ['claude'],
};

describe('local policy in a heartbeat', () => {
  const readOnly = { listSessions: true, launch: false, sendMessage: false, cancel: false };
  const heartbeat = (mode: string, control?: unknown, capabilities: object = readOnly) => ({
    schemaVersion: 1,
    connectorVersion: '0.0.0',
    mode,
    adapters: [
      {
        adapterType: 'mock',
        simulated: true,
        availability: { available: true, version: '1', versionTested: true, capabilities },
      },
    ],
    ...(control !== undefined && { control }),
  });

  it.each(['launch', 'sendMessage', 'cancel'])('monitor mode cannot announce %s', (name) => {
    const more = { ...readOnly, [name]: true };
    expect(accepts(HeartbeatRequestSchema, heartbeat('monitor', undefined, more))).toBe(false);
    expect(accepts(HeartbeatRequestSchema, heartbeat('control', undefined, more))).toBe(true);
  });

  it('monitor mode allows nothing in any repository', () => {
    expect(accepts(HeartbeatRequestSchema, heartbeat('monitor'))).toBe(true);
    expect(accepts(HeartbeatRequestSchema, heartbeat('monitor', []))).toBe(true);
    expect(accepts(HeartbeatRequestSchema, heartbeat('monitor', [repository]))).toBe(false);
  });

  it.each<[string, unknown[], boolean]>([
    ['one repository', [repository], true],
    ['the same twice', [repository, repository], false],
    ['a path', [{ ...repository, repositoryRef: 'C:\\work\\app' }], false],
    ['launching no agent', [{ ...repository, agentTypes: [] }], false],
    ['agents without launching', [{ ...repository, allowed: ['send_message'] }], false],
    ['a shell', [{ ...repository, allowed: ['run_shell'] }], false],
    ['nothing allowed', [{ ...repository, allowed: [], agentTypes: [] }], false],
  ])('control mode with %s: valid = %s', (_name, control, valid) => {
    expect(accepts(HeartbeatRequestSchema, heartbeat('control', control))).toBe(valid);
  });

  it('fits in the body limit with the largest policy', () => {
    const control = Array.from({ length: LIMITS.controlledRepositoriesPerHost }, (_, n) => ({
      repositoryRef: `${n}`.padEnd(128, 'x'),
      allowed: ['launch_agent', 'send_message', 'cancel_agent'],
      agentTypes: Array<string>(LIMITS.agentTypesPerRepository).fill('x'.repeat(64)),
    }));
    const body = heartbeat('control', control);
    expect(accepts(HeartbeatRequestSchema, body)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(LIMITS.connectorBodyBytes / 2);
  });

  it('tells each person what they can request on a host', () => {
    const host = {
      id: uuid(1),
      label: 'laptop',
      os: 'linux',
      ownerUserId: uuid(2),
      status: 'online',
      lastSeenAt: NOW,
      mode: 'control',
      connectorVersion: '0.0.0',
      pairedAt: NOW,
      adapters: [],
    };
    const control = [{ ...repository, allowedToMe: [] }];
    expect(HostSchema.parse({ ...host, control })).toEqual({ ...host, control });
    expect(accepts(HostSchema, { ...host, control: [repository] })).toBe(false);
  });
});

describe('grants', () => {
  it('replaces all of them, and an empty list takes them away', () => {
    const request = (grants: unknown[]) => ({ schemaVersion: 1, grants });
    const grant = { repositoryRef: 'crewboard', allowed: ['launch_agent'] };
    expect(accepts(SetHostGrantsRequestSchema, request([]))).toBe(true);
    expect(accepts(SetHostGrantsRequestSchema, request([grant]))).toBe(true);
    expect(accepts(SetHostGrantsRequestSchema, request([grant, grant]))).toBe(false);
    expect(accepts(SetHostGrantsRequestSchema, request([{ ...grant, allowed: [] }]))).toBe(false);
  });
});

describe('runs', () => {
  const run: RunDetail = {
    id: uuid(1),
    taskId: uuid(2),
    attempt: 1,
    state: 'UNKNOWN',
    host: {
      id: uuid(3),
      label: 'laptop',
      ownerUserId: uuid(4),
      status: 'offline',
      lastSeenAt: NOW,
    },
    adapter: { type: 'mock', simulated: true },
    repositoryRef: 'crewboard',
    agentType: 'claude',
    requestedBy: { userId: uuid(4), displayName: 'Ana' },
    sessionId: null,
    createdAt: NOW,
    startedAt: null,
    finishedAt: null,
    commands: [
      {
        id: uuid(5),
        kind: 'launch_agent',
        state: 'unknown',
        reason: 'timeout',
        requestedBy: { userId: uuid(4), displayName: 'Ana' },
        createdAt: NOW,
        expiresAt: NOW,
      },
    ],
  };

  it('describes a run without the lease, the payload or the id of the runtime', () => {
    const [command] = run.commands;
    const internal = { leaseId: uuid(9), payload: { message: 'secret' } };
    const stored = { ...run, commands: [{ ...command, ...internal }], externalSessionId: 'abc' };
    expect(RunDetailSchema.parse(stored)).toEqual(run);
  });

  it('is closed only with a result that a person can state', () => {
    const close = (outcome: string) => ({ schemaVersion: 1, outcome });
    for (const outcome of ['SUCCEEDED', 'FAILED', 'CANCELLED']) {
      expect(accepts(CloseRunRequestSchema, close(outcome))).toBe(true);
    }
    for (const outcome of ['UNKNOWN', 'RUNNING', 'EXPIRED', 'REJECTED']) {
      expect(accepts(CloseRunRequestSchema, close(outcome))).toBe(false);
    }
  });

  it('is listed by project or by task, never without a filter', () => {
    expect(accepts(RunListQuerySchema, { projectId: uuid(1) })).toBe(true);
    expect(accepts(RunListQuerySchema, { taskId: uuid(1) })).toBe(true);
    expect(accepts(RunListQuerySchema, { projectId: uuid(1), taskId: uuid(2) })).toBe(false);
    expect(accepts(RunListQuerySchema, {})).toBe(false);
  });

  it('refuses an empty message', () => {
    expect(accepts(SendRunMessageRequestSchema, { schemaVersion: 1, message: ' \n' })).toBe(false);
  });

  it('leaves time to report that the runtime did not answer', () => {
    expect(EXECUTION_LEASE_SECONDS).toBeGreaterThan(COMMAND_TIMEOUT_SECONDS);
  });
});
