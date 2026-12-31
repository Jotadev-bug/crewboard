import { AdapterError, type AgentAdapter } from '@crewboard/adapter-core';
import {
  CommandEnvelopeSchema,
  LeasedCommandSchema,
  type CommandEnvelope,
  type CommandKind,
  type CommandRejectionReason,
  type HostMode,
  type LeasedCommand,
  type RepositoryControl,
} from '@crewboard/protocol';
import { announces, availabilityOf, readInventory } from './adapters.js';
import type { Config } from './config.js';

const DEFAULT_MAX_ACTIVE_AGENTS = 1;

/** What a heartbeat declares. A copy for the web: the connector decides with its own file. */
export const controlOf = ({ repositories }: Config): RepositoryControl[] =>
  repositories.flatMap(({ localRef, control }) =>
    control ? [{ repositoryRef: localRef, ...control }] : [],
  );

/** The actions that some repository accepts. In monitor mode, none. */
export const allowedKinds = (mode: HostMode, config: Config): ReadonlySet<CommandKind> =>
  new Set(mode === 'control' ? controlOf(config).flatMap(({ allowed }) => allowed) : []);

export interface PolicyInput {
  mode: HostMode;
  config: Config;
  adapters: readonly AgentAdapter[];
  /** Repository of the launch of that session by this connector, for that run. Null if it was not. */
  launchedIn: (launch: {
    runId: string;
    adapterType: string;
    externalSessionId: string;
  }) => string | null;
}

export type Decision =
  | { accepted: true; command: LeasedCommand; adapter: AgentAdapter; repositoryRef: string }
  | { accepted: false; envelope: CommandEnvelope; reason: CommandRejectionReason };

/**
 * Decides with the configuration of this machine and the state of the runtime, never with what the
 * server says about them. It has no effects. Null if it is not even possible to answer the order.
 */
export async function decide(
  received: unknown,
  { mode, config, adapters, launchedIn }: PolicyInput,
): Promise<Decision | null> {
  const envelope = CommandEnvelopeSchema.safeParse(received);
  if (!envelope.success) return null;
  const reject = (reason: CommandRejectionReason): Decision => ({
    accepted: false,
    envelope: envelope.data,
    reason,
  });

  const parsed = LeasedCommandSchema.safeParse(received);
  if (!parsed.success) return reject('unsupported_command');
  const command = parsed.data;
  if (mode !== 'control') return reject('policy_denied');

  const adapter = adapters.find(({ id }) => id === command.payload.adapterType);
  if (!adapter) return reject('adapter_unavailable');
  const availability = await availabilityOf(adapter);
  if (!availability.available) return reject('adapter_unavailable');
  if (!announces(adapter, availability, command.kind)) return reject('unsupported_capability');

  const repositoryRef =
    command.kind === 'launch_agent' ? command.payload.repositoryRef : launchedIn(command.payload);
  if (repositoryRef === null) return reject('session_not_launched_here');
  const control = config.repositories.find(({ localRef }) => localRef === repositoryRef)?.control;
  if (!control) return reject('repository_not_allowed');
  if (!control.allowed.includes(command.kind)) return reject('policy_denied');

  if (command.kind === 'launch_agent') {
    if (!control.agentTypes.includes(command.payload.agentType)) {
      return reject('agent_type_not_allowed');
    }
    try {
      const { sessions } = await readInventory(adapter);
      const active = sessions.filter(
        ({ state }) => state === 'working' || state === 'waiting_input',
      ).length;
      if (active >= (config.maxActiveAgents ?? DEFAULT_MAX_ACTIVE_AGENTS)) {
        return reject('concurrency_limit');
      }
    } catch (error) {
      if (!(error instanceof AdapterError)) throw error;
      return reject('adapter_unavailable');
    }
  }
  return { accepted: true, command, adapter, repositoryRef };
}
