import {
  AdapterError,
  type AdapterAvailability,
  type AdapterCapabilities,
  type AdapterUnavailableReason,
  type AgentAdapter,
  type CancelInput,
  type InventoryOmission,
  type LaunchInput,
  type LaunchResult,
  type RequestResult,
  type RuntimeSession,
  type SendMessageInput,
  type SessionInventory,
} from '@crewboard/adapter-core';

export type MockSession = Omit<RuntimeSession, 'observedAt'>;

export interface MockScenario {
  sessions: MockSession[];
  omissions: InventoryOmission[];
  /** When set, the runtime cannot be used and every operation fails with this code. */
  unavailable: AdapterUnavailableReason | undefined;
  capabilities: AdapterCapabilities;
  /** How `launch` answers. With `unknown` the session is created but the caller is not told. */
  launchOutcome: LaunchResult['outcome'];
  now: () => Date;
}

const READ_ONLY: AdapterCapabilities = {
  listSessions: true,
  launch: false,
  sendMessage: false,
  cancel: false,
};

/**
 * In-memory runtime for development and tests. It is not an integration: `simulated` is true and it
 * refuses to start in production.
 */
export class MockAdapter implements AgentAdapter {
  readonly id = 'mock';
  readonly simulated = true;

  /** Launches that took effect, by operation id. */
  readonly launched = new Map<string, LaunchResult>();
  #scenario: MockScenario;

  constructor(scenario: Partial<MockScenario> = {}) {
    if (process.env['NODE_ENV'] === 'production') {
      throw new Error('MockAdapter is only for development and tests');
    }
    this.#scenario = {
      sessions: [],
      omissions: [],
      unavailable: undefined,
      capabilities: READ_ONLY,
      launchOutcome: 'started',
      now: () => new Date(),
      ...scenario,
    };
  }

  /** Changes the simulated runtime from now on, for example to make it disappear and come back. */
  update(changes: Partial<MockScenario>): void {
    this.#scenario = { ...this.#scenario, ...changes };
  }

  async probe(): Promise<AdapterAvailability> {
    const { unavailable, capabilities } = this.#scenario;
    return unavailable
      ? { available: false, reason: unavailable }
      : { available: true, version: 'mock-1', versionTested: true, capabilities };
  }

  async listSessions(): Promise<SessionInventory> {
    this.#assertCan('listSessions');
    const { sessions, omissions, now } = this.#scenario;
    const observedAt = now().toISOString();
    return {
      observedAt,
      sessions: sessions.map((session) => ({ ...session, observedAt })),
      omissions: [...omissions],
    };
  }

  async launch(input: LaunchInput): Promise<LaunchResult> {
    this.#assertCan('launch');
    const previous = this.launched.get(input.operationId);
    if (previous) return previous;

    const { sessions, launchOutcome } = this.#scenario;
    // Not a counter: it would repeat the ids of a previous process, and the server remembers them.
    const externalId = `mock-launch-${input.operationId}`;
    const session: MockSession = {
      externalId,
      kind: 'chat',
      agentType: input.agentType,
      state: 'working',
      repositoryRef: input.repositoryRef,
    };
    this.update({ sessions: [...sessions, session] });

    const result: LaunchResult =
      launchOutcome === 'started'
        ? { outcome: 'started', externalSessionId: externalId }
        : { outcome: launchOutcome };
    this.launched.set(input.operationId, result);
    return result;
  }

  async sendMessage(input: SendMessageInput): Promise<RequestResult> {
    this.#assertCan('sendMessage');
    this.#change(input.externalSessionId, { state: 'working' });
    return { outcome: 'accepted' };
  }

  async cancel(input: CancelInput): Promise<RequestResult> {
    this.#assertCan('cancel');
    this.#change(input.externalSessionId, { state: 'done', lastTurnOutcome: 'cancelled' });
    return { outcome: 'accepted' };
  }

  #assertCan(capability: keyof AdapterCapabilities): void {
    const { unavailable, capabilities } = this.#scenario;
    if (unavailable) throw new AdapterError(unavailable, 'none');
    if (!capabilities[capability]) throw new AdapterError('unsupported', 'none');
  }

  #change(externalId: string, changes: Partial<MockSession>): void {
    const { sessions } = this.#scenario;
    if (!sessions.some((session) => session.externalId === externalId)) {
      throw new AdapterError('session_not_found', 'none');
    }
    this.update({
      sessions: sessions.map((session) =>
        session.externalId === externalId ? { ...session, ...changes } : session,
      ),
    });
  }
}
