import {
  AdapterError,
  type AdapterAvailability,
  type AgentAdapter,
  type SessionInventory,
} from '@crewboard/adapter-core';
import { OrcaAdapter } from '@crewboard/adapter-orca';
import {
  AdapterAvailabilitySchema,
  SessionInventorySchema,
  type AdapterStatus,
} from '@crewboard/protocol';
import type { Config } from './config.js';
import { ConnectorError } from './errors.js';

export function createAdapters({ orca, repositories }: Config): AgentAdapter[] {
  if (!orca) return [];
  try {
    return [new OrcaAdapter({ executable: orca.executable, repositories })];
  } catch (error) {
    // Its messages do not include paths.
    throw new ConnectorError(`${(error as Error).message}.`);
  }
}

/** What a heartbeat says about an adapter. The mode is always `monitor`, so it can only read. */
export async function statusOf(adapter: AgentAdapter): Promise<AdapterStatus> {
  const probed = AdapterAvailabilitySchema.safeParse(await adapter.probe().catch(() => null));
  const availability: AdapterAvailability = probed.success
    ? probed.data
    : { available: false, reason: 'unexpected_response' };
  return {
    adapterType: adapter.id,
    simulated: adapter.simulated,
    availability: availability.available
      ? {
          ...availability,
          capabilities: {
            listSessions: availability.capabilities.listSessions,
            launch: false,
            sendMessage: false,
            cancel: false,
          },
        }
      : availability,
  };
}

/** Local policy: a session of any other repository, or of none, does not leave the machine. */
export const onlyPublished = (
  inventory: SessionInventory,
  { repositories }: Config,
): SessionInventory => {
  const refs = new Set(repositories.map(({ localRef }) => localRef));
  return {
    ...inventory,
    sessions: inventory.sessions.filter(
      ({ repositoryRef }) => repositoryRef !== undefined && refs.has(repositoryRef),
    ),
  };
};

/** Throws `AdapterError` if the runtime could not be read. Never an empty list instead. */
export async function collectInventory(
  adapter: AgentAdapter,
  config: Config,
): Promise<SessionInventory> {
  let listed: SessionInventory;
  try {
    listed = await adapter.listSessions();
  } catch (error) {
    throw error instanceof AdapterError ? error : new AdapterError('unexpected_response', 'none');
  }
  // It also drops any field that is not in the contract.
  const parsed = SessionInventorySchema.safeParse(listed);
  if (!parsed.success) throw new AdapterError('unexpected_response', 'none');
  return onlyPublished(parsed.data, config);
}

/** Equal for two inventories that only differ in when they were observed, or in the order. */
export function contentOf({ sessions, omissions }: SessionInventory): string {
  const content = sessions
    .map((session) =>
      JSON.stringify(
        Object.entries({ ...session, observedAt: null }).sort(([a], [b]) => (a < b ? -1 : 1)),
      ),
    )
    .sort();
  return JSON.stringify([content, [...new Set(omissions)].sort()]);
}
