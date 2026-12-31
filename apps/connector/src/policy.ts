import { AdapterError, type AgentAdapter, type RuntimeSession } from '@crewboard/adapter-core';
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

/**
 * What both allow. A change made while the connector runs can only take something away: to add,
 * it has to be started again.
 */
export function narrow(started: Config, current: Config): Config {
  return {
    ...started,
    maxActiveAgents: Math.min(
      started.maxActiveAgents ?? DEFAULT_MAX_ACTIVE_AGENTS,
      current.maxActiveAgents ?? DEFAULT_MAX_ACTIVE_AGENTS,
    ),
    repositories: started.repositories.map(({ control, ...repository }) => {
      const now = current.repositories.find(
        ({ localRef, path }) => localRef === repository.localRef && path === repository.path,
      )?.control;
      if (!control || !now) return repository;
      return {
        ...repository,
        control: {
          allowed: control.allowed.filter((kind) => now.allowed.includes(kind)),
          agentTypes: control.agentTypes.filter((type) => now.agentTypes.includes(type)),
        },
      };
    }),
  };
}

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
  /** Recent launches of this connector that may be at work and are not among these sessions. */
  unlistedLaunches: (
    adapterType: string,
    sessions: readonly Pick<RuntimeSession, 'externalId'>[],
  ) => number;
}

/** One whose state is not known may be at work. */
const mayBeAtWork = ({ state }: RuntimeSession): boolean =>
  state === 'working' || state === 'waiting_input' || state === 'unknown';

export type Decision =
  | { accepted: true; command: LeasedCommand; adapter: AgentAdapter; repositoryRef: string }
  | { accepted: false; envelope: CommandEnvelope; reason: CommandRejectionReason };

/**
 * Decides with the configuration of this machine and the state of the runtime, never with what the
 * server says about them. It has no effects. Null if it is not even possible to answer the order.
 */
export async function decide(
  received: unknown,
  { mode, config, adapters, launchedIn, unlistedLaunches }: PolicyInput,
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
  }
  // A message puts an agent to work as much as a launch, unless it already was.
  if (command.kind !== 'cancel_agent') {
    try {
      const { sessions, omissions } = await readInventory(adapter);
      const target = command.kind === 'send_message' ? command.payload.externalSessionId : null;
      if (sessions.some((session) => session.externalId === target && mayBeAtWork(session))) {
        return { accepted: true, command, adapter, repositoryRef };
      }
      // Some are missing, so they cannot be counted.
      if (omissions.length > 0) return reject('adapter_unavailable');
      // The one that gets the message does not count against itself.
      const known = target === null ? sessions : [...sessions, { externalId: target }];
      const active = sessions.filter(mayBeAtWork).length + unlistedLaunches(adapter.id, known);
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
