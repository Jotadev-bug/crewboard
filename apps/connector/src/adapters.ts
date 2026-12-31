import { join } from 'node:path';
import {
  AdapterError,
  type AdapterAvailability,
  type AgentAdapter,
  type SessionInventory,
} from '@crewboard/adapter-core';
import { HerdrAdapter } from '@crewboard/adapter-herdr';
import { OrcaAdapter } from '@crewboard/adapter-orca';
import {
  AdapterAvailabilitySchema,
  SessionInventorySchema,
  CAPABILITY_OF,
  type AdapterStatus,
  type CommandKind,
} from '@crewboard/protocol';
import type { Config } from './config.js';
import { ConnectorError } from './errors.js';

/** Where the agents work. Not inside the folder of the connector: the credential is there. */
export const worktreesFolder = (folder: string): string => `${folder}-worktrees`;

/** `folder` is the private one of the connector. */
export function createAdapters(
  { orca, herdr, repositories }: Config,
  folder: string,
): AgentAdapter[] {
  try {
    return [
      ...(orca ? [new OrcaAdapter({ executable: orca.executable, repositories })] : []),
      ...(herdr
        ? [
            new HerdrAdapter({
              ...herdr,
              repositories,
              registry: join(folder, 'herdr.json'),
              worktrees: worktreesFolder(folder),
            }),
          ]
        : []),
    ];
  } catch (error) {
    // Its messages do not include paths.
    throw new ConnectorError(`${(error as Error).message}.`);
  }
}

export async function availabilityOf(adapter: AgentAdapter): Promise<AdapterAvailability> {
  const probed = AdapterAvailabilitySchema.safeParse(await adapter.probe().catch(() => null));
  return probed.success ? probed.data : { available: false, reason: 'unexpected_response' };
}

/** An untested version of the runtime can only be read. */
export const announces = (
  adapter: AgentAdapter,
  availability: AdapterAvailability,
  kind: CommandKind,
): boolean =>
  availability.available &&
  availability.versionTested &&
  availability.capabilities[CAPABILITY_OF[kind]] &&
  adapter[CAPABILITY_OF[kind]] !== undefined;

/** What a heartbeat says about an adapter: besides reading, only what the local policy allows. */
export async function statusOf(
  adapter: AgentAdapter,
  allowed: ReadonlySet<CommandKind> = new Set(),
): Promise<AdapterStatus> {
  const availability = await availabilityOf(adapter);
  const can = (kind: CommandKind) => allowed.has(kind) && announces(adapter, availability, kind);
  return {
    adapterType: adapter.id,
    simulated: adapter.simulated,
    availability: availability.available
      ? {
          ...availability,
          capabilities: {
            listSessions: availability.capabilities.listSessions,
            [CAPABILITY_OF.launch_agent]: can('launch_agent'),
            [CAPABILITY_OF.send_message]: can('send_message'),
            [CAPABILITY_OF.cancel_agent]: can('cancel_agent'),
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
export async function readInventory(adapter: AgentAdapter): Promise<SessionInventory> {
  let listed: SessionInventory;
  try {
    listed = await adapter.listSessions();
  } catch (error) {
    throw error instanceof AdapterError ? error : new AdapterError('unexpected_response', 'none');
  }
  // It also drops any field that is not in the contract.
  const parsed = SessionInventorySchema.safeParse(listed);
  if (!parsed.success) throw new AdapterError('unexpected_response', 'none');
  return parsed.data;
}

export const collectInventory = async (
  adapter: AgentAdapter,
  config: Config,
): Promise<SessionInventory> => onlyPublished(await readInventory(adapter), config);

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
