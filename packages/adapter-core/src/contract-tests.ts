import assert from 'node:assert/strict';
import {
  AdapterAvailabilitySchema,
  AdapterTypeSchema,
  AdapterUnavailableReasonSchema,
  SessionInventorySchema,
  type AdapterUnavailableReason,
  type SessionInventory,
} from '@crewboard/protocol';
import type { AgentAdapter, LaunchInput, LaunchResult } from './contract.js';
import { AdapterError } from './errors.js';

type Create = () => AgentAdapter | Promise<AgentAdapter>;

/** An adapter ready to launch, plus how many launches really reached the runtime. */
export interface LaunchScenario {
  adapter: AgentAdapter;
  input: LaunchInput;
  launches(): number;
}

type CreateLaunch = () => LaunchScenario | Promise<LaunchScenario>;

/**
 * How to put the adapter under test in each situation. A real adapter does it by replacing its
 * process runner with recorded output, not by touching the runtime of whoever runs the tests.
 */
export interface AdapterContractHarness {
  /** Available, with at least one session and a complete inventory. */
  ready: Create;
  /** Available, with no sessions. */
  empty: Create;
  /** Available, but the runtime admits that it is not listing everything. */
  partial: Create;
  /** Available, with exactly one session in a state the adapter does not recognize. */
  unrecognizedState: Create;
  unavailable: Record<AdapterUnavailableReason, Create>;
  /**
   * Required if `ready` announces `launch`. `pending_discovery` may be left out by an adapter that
   * always knows the session it launched.
   */
  launch?: Record<Exclude<LaunchResult['outcome'], 'pending_discovery'>, CreateLaunch> & {
    pending_discovery?: CreateLaunch;
  };
}

export interface AdapterContractCase {
  name: string;
  run(): Promise<void>;
}

/** Schemas drop unknown keys, so a difference means the adapter returned something not allowed. */
function assertExact(schema: { parse(value: unknown): unknown }, value: unknown): void {
  assert.deepEqual(schema.parse(value), value, 'the adapter returned fields outside the contract');
}

async function inventoryOf(adapter: AgentAdapter): Promise<SessionInventory> {
  const inventory = await adapter.listSessions();
  assertExact(SessionInventorySchema, inventory);
  return inventory;
}

async function capabilitiesOf(adapter: AgentAdapter) {
  const probe = await adapter.probe();
  assertExact(AdapterAvailabilitySchema, probe);
  assert.ok(probe.available, 'the adapter should be available');
  return probe.capabilities;
}

const isAdapterError =
  (code: string, effect?: string) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof AdapterError, `expected AdapterError, got ${String(error)}`);
    assert.equal(error.code, code);
    if (effect) assert.equal(error.effect, effect);
    return true;
  };

/**
 * Cases every adapter must pass. They do not depend on a test runner:
 *
 *     for (const { name, run } of adapterContractCases(harness)) it(name, run);
 */
export function adapterContractCases(harness: AdapterContractHarness): AdapterContractCase[] {
  const unavailable = AdapterUnavailableReasonSchema.options.map((reason) => ({
    name: `reports ${reason} and does not turn it into an empty inventory`,
    async run() {
      const adapter = await harness.unavailable[reason]();
      const probe = await adapter.probe();
      assertExact(AdapterAvailabilitySchema, probe);
      assert.ok(!probe.available, 'the adapter should not be available');
      assert.equal(probe.reason, reason);
      await assert.rejects(async () => adapter.listSessions(), isAdapterError(reason));
    },
  }));

  const scenarios = harness.launch;
  const outcomes = (['started', 'pending_discovery', 'unknown'] as const).filter(
    (outcome) => scenarios?.[outcome],
  );
  const launch = outcomes.map((outcome) => ({
    name: `launch: ${outcome} is reported as such and happens at most once`,
    async run() {
      const create = scenarios?.[outcome];
      assert.ok(create);
      const { adapter, input, launches } = await create();
      assert.ok(adapter.launch);
      const result = await adapter.launch(input);
      assert.equal(result.outcome, outcome);
      assert.ok(launches() <= 1, 'the adapter retried a launch on its own');
      if (result.outcome === 'started') {
        const { sessions } = await inventoryOf(adapter);
        assert.ok(
          sessions.some((session) => session.externalId === result.externalSessionId),
          'a started session must appear in the inventory with the same id',
        );
      }
    },
  }));

  return [
    {
      name: 'has a valid id and says whether it is simulated',
      async run() {
        const adapter = await harness.ready();
        AdapterTypeSchema.parse(adapter.id);
        assert.equal(typeof adapter.simulated, 'boolean');
      },
    },
    {
      name: 'lists sessions with only the allowed fields',
      async run() {
        const adapter = await harness.ready();
        assert.equal((await capabilitiesOf(adapter)).listSessions, true);
        const { sessions, omissions } = await inventoryOf(adapter);
        assert.ok(sessions.length > 0, 'the ready scenario needs at least one session');
        assert.deepEqual(omissions, []);
      },
    },
    {
      name: 'keeps the same session ids between readings',
      async run() {
        const adapter = await harness.ready();
        const ids = async () =>
          (await inventoryOf(adapter)).sessions.map((session) => session.externalId).sort();
        assert.deepEqual(await ids(), await ids());
      },
    },
    {
      name: 'returns a complete empty inventory when there are no sessions',
      async run() {
        const { sessions, omissions } = await inventoryOf(await harness.empty());
        assert.deepEqual({ sessions, omissions }, { sessions: [], omissions: [] });
      },
    },
    {
      name: 'declares what a partial inventory leaves out',
      async run() {
        const { omissions } = await inventoryOf(await harness.partial());
        assert.ok(omissions.length > 0, 'a partial inventory must say why');
      },
    },
    {
      name: 'keeps a session in an unrecognized state as unknown',
      async run() {
        const { sessions } = await inventoryOf(await harness.unrecognizedState());
        assert.deepEqual(
          sessions.map((session) => session.state),
          ['unknown'],
        );
      },
    },
    {
      name: 'implements what it announces and refuses the rest without effects',
      async run() {
        const adapter = await harness.ready();
        const capabilities = await capabilitiesOf(adapter);
        assert.ok(!capabilities.launch || scenarios, 'announcing launch requires launch scenarios');
        const target = { externalSessionId: 'contract-session', operationId: 'contract-operation' };
        const attempts = {
          launch: adapter.launch?.bind(adapter, {
            runId: 'contract-run',
            repositoryRef: 'contract-repo',
            agentType: 'contract-agent',
            taskTitle: 'Contract',
            taskInstructions: '',
            operationId: 'contract-operation',
          }),
          sendMessage: adapter.sendMessage?.bind(adapter, { ...target, message: 'Contract' }),
          cancel: adapter.cancel?.bind(adapter, target),
        };
        for (const name of ['launch', 'sendMessage', 'cancel'] as const) {
          const attempt = attempts[name];
          if (capabilities[name]) {
            assert.ok(attempt, `${name} is announced but missing`);
          } else if (attempt) {
            await assert.rejects(async () => attempt(), isAdapterError('unsupported', 'none'));
          }
        }
      },
    },
    ...unavailable,
    ...launch,
  ];
}
