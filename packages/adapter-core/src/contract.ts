import type { AdapterAvailability, SessionInventory } from '@crewboard/protocol';

/** `operationId` is the command id: the same value always means the same operation. */
export interface LaunchInput {
  runId: string;
  /** Local reference. The adapter resolves it to a path from the owner's configuration. */
  repositoryRef: string;
  agentType: string;
  taskTitle: string;
  taskInstructions: string;
  operationId: string;
}

export type LaunchResult =
  | { outcome: 'started'; externalSessionId: string; workspaceRef?: string }
  /** It started, but the runtime did not identify the session. */
  | { outcome: 'pending_discovery'; workspaceRef?: string }
  /** It may or may not have started. Nobody relaunches it. */
  | { outcome: 'unknown' };

export interface SendMessageInput {
  externalSessionId: string;
  message: string;
  operationId: string;
}

export interface CancelInput {
  externalSessionId: string;
  operationId: string;
}

/** `accepted`: the runtime took the request. It proves neither an answer nor a stop. */
export interface RequestResult {
  outcome: 'accepted' | 'unknown';
}

/**
 * What the connector needs from a runtime. The full rules are in docs/protocol/adapters.md and are
 * checked by `adapterContractCases` from `@crewboard/adapter-core/contract-tests`.
 */
export interface AgentAdapter {
  /** Stable lowercase id, stored as `adapter_type`. */
  readonly id: string;
  /** True when sessions are not real. */
  readonly simulated: boolean;

  /** Resolves with a reason when the runtime cannot be used. It does not throw for that. */
  probe(): Promise<AdapterAvailability>;

  /** Rejects with `AdapterError` if the runtime cannot be read. Never returns an empty list instead. */
  listSessions(): Promise<SessionInventory>;

  // Present when `probe()` announces the capability. Otherwise absent, or rejects with `unsupported`.
  // They throw AdapterError with effect 'none' only when certain, and never retry on their own.
  launch?(input: LaunchInput): Promise<LaunchResult>;
  sendMessage?(input: SendMessageInput): Promise<RequestResult>;
  cancel?(input: CancelInput): Promise<RequestResult>;
}
