import type { AdapterUnavailableReason, RuntimeSession } from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';
import { adapterContractCases, type AdapterContractHarness } from './contract-tests.js';
import { AdapterError, type AgentAdapter } from './index.js';

// The cases must be able to fail: each test breaks one rule of an otherwise valid adapter.

const observedAt = '2026-12-26T12:00:00.000Z';
const session: RuntimeSession = {
  externalId: 'session-1',
  kind: 'chat',
  agentType: 'claude',
  state: 'working',
  observedAt,
};

const adapter = (overrides: Partial<AgentAdapter> = {}): AgentAdapter => ({
  id: 'sample',
  simulated: true,
  probe: async () => ({
    available: true,
    version: '1',
    versionTested: true,
    capabilities: { listSessions: true, launch: false, sendMessage: false, cancel: false },
  }),
  listSessions: async () => ({ observedAt, sessions: [session], omissions: [] }),
  ...overrides,
});

const down = (reason: AdapterUnavailableReason) => () =>
  adapter({
    probe: async () => ({ available: false, reason }),
    listSessions: async () => {
      throw new AdapterError(reason, 'none');
    },
  });

const valid: AdapterContractHarness = {
  ready: () => adapter(),
  empty: () => adapter({ listSessions: async () => ({ observedAt, sessions: [], omissions: [] }) }),
  partial: () =>
    adapter({ listSessions: async () => ({ observedAt, sessions: [], omissions: ['truncated'] }) }),
  unrecognizedState: () =>
    adapter({
      listSessions: async () => ({
        observedAt,
        sessions: [{ ...session, state: 'unknown' }],
        omissions: [],
      }),
    }),
  unavailable: {
    not_installed: down('not_installed'),
    runtime_unreachable: down('runtime_unreachable'),
    incompatible_version: down('incompatible_version'),
    permission_denied: down('permission_denied'),
    unexpected_response: down('unexpected_response'),
  },
};

async function failures(harness: AdapterContractHarness): Promise<string[]> {
  const failed: string[] = [];
  for (const { name, run } of adapterContractCases(harness)) {
    await run().catch(() => failed.push(name));
  }
  return failed;
}

const LIST = 'lists sessions with only the allowed fields';
const CAPABILITIES = 'implements what it announces and refuses the rest without effects';

describe('adapterContractCases', () => {
  it('passes a valid adapter', async () => {
    expect(await failures(valid)).toEqual([]);
  });

  it('catches an unreachable runtime reported as an empty list', async () => {
    const silent = () =>
      adapter({
        probe: async () => ({ available: false, reason: 'runtime_unreachable' }),
        listSessions: async () => ({ observedAt, sessions: [], omissions: [] }),
      });
    expect(
      await failures({
        ...valid,
        unavailable: { ...valid.unavailable, runtime_unreachable: silent },
      }),
    ).toEqual(['reports runtime_unreachable and does not turn it into an empty inventory']);
  });

  it('catches private fields in a session', async () => {
    const leaky = { ...session, title: 'from the conversation' };
    const ready = () =>
      adapter({
        listSessions: async () => ({ observedAt, sessions: [leaky], omissions: [] }),
      });
    expect(await failures({ ...valid, ready })).toContain(LIST);
  });

  it('catches a capability that is announced but missing', async () => {
    const ready = () =>
      adapter({
        probe: async () => ({
          available: true,
          version: '1',
          versionTested: true,
          capabilities: { listSessions: true, launch: false, sendMessage: true, cancel: false },
        }),
      });
    expect(await failures({ ...valid, ready })).toEqual([CAPABILITIES]);
  });

  it('catches an operation that works without being announced', async () => {
    const ready = () => adapter({ cancel: async () => ({ outcome: 'accepted' }) });
    expect(await failures({ ...valid, ready })).toEqual([CAPABILITIES]);
  });

  it('catches a hidden retry of an uncertain launch', async () => {
    let launches = 0;
    const scenario = () => ({
      adapter: adapter({
        launch: async () => {
          launches += 2;
          return { outcome: 'unknown' };
        },
      }),
      input: {
        runId: 'run-1',
        repositoryRef: 'repo-demo',
        agentType: 'codex',
        taskTitle: 'Demo',
        taskInstructions: '',
        operationId: 'operation-1',
      },
      launches: () => launches,
    });
    const launch = { started: scenario, pending_discovery: scenario, unknown: scenario };
    expect(await failures({ ...valid, launch })).toContain(
      'launch: unknown is reported as such and happens at most once',
    );
  });
});
