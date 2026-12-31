import {
  AdapterError,
  type AdapterCapabilities,
  type AdapterUnavailableReason,
  type LaunchInput,
  type LaunchResult,
} from '@crewboard/adapter-core';
import {
  adapterContractCases,
  type AdapterContractHarness,
} from '@crewboard/adapter-core/contract-tests';
import { AdapterUnavailableReasonSchema } from '@crewboard/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockAdapter, type MockScenario, type MockSession } from './index.js';

const working: MockSession = {
  externalId: 'mock-session-1',
  kind: 'chat',
  agentType: 'claude',
  state: 'working',
  repositoryRef: 'repo-demo',
};

const input: LaunchInput = {
  runId: 'run-1',
  repositoryRef: 'repo-demo',
  agentType: 'codex',
  taskTitle: 'Demo',
  taskInstructions: 'Do the thing',
  operationId: 'operation-1',
};

const ALL: AdapterCapabilities = {
  listSessions: true,
  launch: true,
  sendMessage: true,
  cancel: true,
};

const create =
  (scenario: Partial<MockScenario> = {}) =>
  () =>
    new MockAdapter({ now: () => new Date('2026-12-26T12:00:00Z'), ...scenario });

const launching = (launchOutcome: LaunchResult['outcome']) => () => {
  const adapter = create({ capabilities: ALL, launchOutcome })();
  return { adapter, input, launches: () => adapter.launched.size };
};

const readOnly: AdapterContractHarness = {
  ready: create({ sessions: [working] }),
  empty: create(),
  partial: create({ sessions: [working], omissions: ['truncated'] }),
  unrecognizedState: create({ sessions: [{ ...working, state: 'unknown' }] }),
  unavailable: Object.fromEntries(
    AdapterUnavailableReasonSchema.options.map((reason) => [
      reason,
      create({ unavailable: reason }),
    ]),
  ) as Record<AdapterUnavailableReason, () => MockAdapter>,
};

const full: AdapterContractHarness = {
  ...readOnly,
  ready: create({ sessions: [working], capabilities: ALL }),
  launch: {
    started: launching('started'),
    pending_discovery: launching('pending_discovery'),
    unknown: launching('unknown'),
  },
};

describe.each([
  ['read-only', readOnly],
  ['all capabilities', full],
])('adapter contract: mock, %s', (_, harness) => {
  for (const { name, run } of adapterContractCases(harness)) it(name, run);
});

describe('MockAdapter', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is labelled as simulated and refuses to run in production', () => {
    expect(create()().simulated).toBe(true);
    vi.stubEnv('NODE_ENV', 'production');
    expect(create()).toThrow(/development and tests/);
  });

  it('creates one session when the same launch is repeated', async () => {
    const adapter = create({ capabilities: ALL })();
    const first = await adapter.launch(input);
    expect(await adapter.launch(input)).toEqual(first);
    expect((await adapter.listSessions()).sessions).toHaveLength(1);
  });

  it('leaves the session behind when the launch result is uncertain', async () => {
    const adapter = create({ capabilities: ALL, launchOutcome: 'unknown' })();
    expect(await adapter.launch(input)).toEqual({ outcome: 'unknown' });
    expect((await adapter.listSessions()).sessions).toHaveLength(1);
  });

  it('cancels as a turn outcome, without calling it a failure', async () => {
    const adapter = create({ capabilities: ALL, sessions: [working] })();
    await adapter.cancel({ externalSessionId: working.externalId, operationId: 'operation-2' });
    expect((await adapter.listSessions()).sessions[0]).toMatchObject({
      state: 'done',
      lastTurnOutcome: 'cancelled',
    });
  });

  it('takes a message once, and leaves the agent working when the result is uncertain', async () => {
    const idle: MockSession = { ...working, state: 'idle' };
    const adapter = create({ capabilities: ALL, sessions: [idle], requestOutcome: 'unknown' })();
    const message = {
      externalSessionId: working.externalId,
      message: 'hi',
      operationId: 'operation-4',
    };
    expect(await adapter.sendMessage(message)).toEqual({ outcome: 'unknown' });
    adapter.update({ sessions: [idle], requestOutcome: 'accepted' });
    expect(await adapter.sendMessage(message)).toEqual({ outcome: 'unknown' });
    expect((await adapter.listSessions()).sessions[0]?.state).toBe('idle');
    expect(adapter.requested.size).toBe(1);
  });

  it('fails without effect on an unknown session', async () => {
    const adapter = create({ capabilities: ALL })();
    await expect(
      adapter.sendMessage({ externalSessionId: 'nope', message: 'hi', operationId: 'operation-3' }),
    ).rejects.toEqual(new AdapterError('session_not_found', 'none'));
  });

  it('keeps its sessions while the runtime is unreachable', async () => {
    const adapter = create({ sessions: [working] })();
    adapter.update({ unavailable: 'runtime_unreachable' });
    await expect(adapter.listSessions()).rejects.toMatchObject({ code: 'runtime_unreachable' });
    adapter.update({ unavailable: undefined });
    expect((await adapter.listSessions()).sessions).toHaveLength(1);
  });
});
