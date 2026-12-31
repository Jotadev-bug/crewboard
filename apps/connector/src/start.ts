import { AdapterError, type AgentAdapter } from '@crewboard/adapter-core';
import {
  CAPABILITY_OF,
  COMMAND_TIMEOUT_SECONDS,
  HEARTBEAT_INTERVAL_SECONDS,
  PROTOCOL_VERSION,
  type AdapterStatus,
  type CommandKind,
  type HeartbeatRequest,
  type HostMode,
  type SessionInventory,
} from '@crewboard/protocol';
import {
  collectInventory,
  contentOf,
  onlyPublished,
  statusOf,
  worktreesFolder,
} from './adapters.js';
import { RequestError, sendHeartbeat, sendInventory } from './client.js';
import { commandLoop } from './commands.js';
import { configFile, describeControl, readConfig } from './config.js';
import { CONNECTOR_VERSION, type Context } from './context.js';
import {
  connectorFolder,
  credentialsFile,
  readCredentials,
  type Credentials,
} from './credentials.js';
import { Device } from './device.js';
import { ConnectorError } from './errors.js';
import { allowedKinds, controlOf } from './policy.js';
import { assertPrivate, preparePrivateFolder } from './private-folder.js';
import { Activity, pause, retryDelay, type Session, type Timing } from './session.js';
import { lockControl, openStore } from './store.js';

const TIMING: Timing = {
  heartbeatMs: HEARTBEAT_INTERVAL_SECONDS * 1_000,
  retryMs: 5_000,
  maxRetryMs: 60_000,
  rotateRetryMs: 10 * 60_000,
  activeMs: 2_500,
  idleMs: 15_000,
  // The contract says 60 s, and it is only looked at after each inventory.
  refreshMs: 40_000,
  ordersMs: 1_000,
  effectMs: COMMAND_TIMEOUT_SECONDS * 1_000,
};

async function loadCredentials(folder: string): Promise<Credentials> {
  const credentials = await readCredentials(folder);
  if (!credentials) {
    throw new ConnectorError(
      `${credentialsFile(folder)} is damaged. Run "crewboard unpair" and then "crewboard pair".`,
    );
  }
  return credentials;
}

/** What the owner allowed and a runtime that can be used does not do. One line for each. */
function describeUnsupported(
  statuses: readonly AdapterStatus[],
  allowed: ReadonlySet<CommandKind>,
): string[] {
  return statuses.flatMap(({ adapterType, availability }) => {
    if (!availability.available) return [];
    const missing = [...allowed].filter((kind) => !availability.capabilities[CAPABILITY_OF[kind]]);
    if (missing.length === 0) return [];
    const reason = availability.versionTested
      ? ''
      : ` in version ${availability.version}, not tested`;
    return [`${adapterType} does not support${reason}: ${missing.join(', ')}.`];
  });
}

/** Also registers the adapters: the server refuses their inventories before that. */
async function beat({ device, adapters, mode, config }: Session): Promise<AdapterStatus[]> {
  const allowed = allowedKinds(mode, config);
  const heartbeat: HeartbeatRequest = {
    schemaVersion: PROTOCOL_VERSION,
    connectorVersion: CONNECTOR_VERSION,
    mode,
    adapters: await Promise.all(adapters.map((adapter) => statusOf(adapter, allowed))),
    ...(mode === 'control' && { control: controlOf(config) }),
  };
  await device.call((address) => sendHeartbeat(address, heartbeat));
  return heartbeat.adapters;
}

const canAct = ({ availability }: AdapterStatus): boolean =>
  availability.available &&
  Object.values(CAPABILITY_OF).some((name) => availability.capabilities[name]);

async function heartbeatLoop(session: Session, onConnected: () => void): Promise<void> {
  const { device, mode, config, timing, signal, out, err } = session;
  let failures = 0;
  let connected = false;
  while (!signal.aborted) {
    const startedAt = performance.now();
    let wait: number;
    try {
      const problem = await device.rotateIfDue();
      if (signal.aborted) return;
      if (problem !== null) err(`The credential was not renewed yet: ${problem}`);
      const statuses = await beat(session);
      if (!connected) {
        out(
          mode === 'control'
            ? `Connected in control mode.${statuses.some(canAct) ? '' : ' No runtime can carry out orders now.'}`
            : 'Connected in monitor mode: this machine accepts no remote actions.',
        );
        describeUnsupported(statuses, allowedKinds(mode, config)).forEach(out);
      }
      connected = true;
      failures = 0;
      onConnected();
      wait = Math.max(0, timing.heartbeatMs - (performance.now() - startedAt));
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof RequestError)) throw error;
      failures += 1;
      if (connected || failures === 1) err(`Not connected: ${error.reason}. Trying again.`);
      connected = false;
      wait = retryDelay(failures, timing);
    }
    await pause(wait, signal);
  }
}

/** Sends the last snapshot if it is pending. Returns whether there was one. */
async function deliver(session: Session, adapterType: string): Promise<boolean> {
  const { device, store, config } = session;
  const { hostId } = device;
  // Each answer that has a remedy is remedied once.
  const remedied = new Set<string | null>();
  for (;;) {
    const snapshot = store.last(hostId, adapterType);
    if (!snapshot || snapshot.delivered) return false;
    const { epoch, sequence } = snapshot;
    // It may have been saved when the owner still published more repositories.
    const inventory = onlyPublished(snapshot.inventory, config);
    try {
      await device.call((address) =>
        sendInventory(address, {
          schemaVersion: PROTOCOL_VERSION,
          adapterType,
          epoch,
          sequence,
          inventory,
        }),
      );
      // Also when it was not applied: the server had it, and only its answer was lost.
      store.markDelivered(hostId, adapterType, snapshot);
      return true;
    } catch (error) {
      if (!(error instanceof RequestError) || remedied.has(error.code)) throw error;
      if (error.code === 'adapter_not_registered') await beat(session);
      else if (error.code === 'inventory_epoch_mismatch') store.restartEpoch(hostId, adapterType);
      else throw error;
      remedied.add(error.code);
    }
  }
}

const isActive = ({ sessions }: SessionInventory): boolean =>
  sessions.some(({ state }) => state === 'working' || state === 'waiting_input');

async function inventoryLoop(session: Session, adapter: AgentAdapter): Promise<void> {
  const { device, store, config, timing, signal, activity, out, err } = session;
  let readFailures = 0;
  let readProblem: string | null = null;
  let sendFailures = 0;
  let nextDelivery = 0;
  let refreshAt = 0;

  while (!signal.aborted) {
    let wait: number;
    // Taken before reading: an order that ends meanwhile is not missed.
    const next = activity.next;
    try {
      const inventory = await collectInventory(adapter, config);
      if (signal.aborted) return;
      store.noteEnds(adapter.id, inventory.sessions);
      const last = store.last(device.hostId, adapter.id);
      if (
        !last?.delivered ||
        performance.now() >= refreshAt ||
        contentOf(last.inventory) !== contentOf(inventory)
      ) {
        store.save(device.hostId, adapter.id, inventory);
      }
      if (readProblem !== null) out(`${adapter.id} can be read again.`);
      readProblem = null;
      readFailures = 0;
      wait = isActive(inventory) || activity.isRecent ? timing.activeMs : timing.idleMs;
    } catch (error) {
      if (!(error instanceof AdapterError)) throw error;
      // Nothing is saved or sent in its place: the server keeps what was last seen.
      if (readProblem !== error.code) err(`${adapter.id} could not be read: ${error.code}.`);
      readProblem = error.code;
      readFailures += 1;
      wait = retryDelay(readFailures, timing);
    }

    if (performance.now() >= nextDelivery) {
      try {
        if (await deliver(session, adapter.id)) refreshAt = performance.now() + timing.refreshMs;
        sendFailures = 0;
      } catch (error) {
        if (signal.aborted) return;
        if (!(error instanceof RequestError)) throw error;
        sendFailures += 1;
        // Without an answer, the heartbeat already says that there is no connection.
        if (sendFailures === 1 && error.status !== null) {
          err(`The agents of ${adapter.id} could not be published: ${error.reason}. Trying again.`);
        }
        nextDelivery = performance.now() + retryDelay(sendFailures, timing);
      }
    }
    await pause(wait, AbortSignal.any([signal, next]));
  }
}

function describePolicy({ config, mode, adapters, out }: Session): void {
  const { repositories } = config;
  if (mode === 'control') {
    out('This machine accepts orders. To only read, run "crewboard start" without --control.');
    for (const { repositoryRef, ...control } of controlOf(config)) {
      out(`  ${repositoryRef}: ${describeControl(control)}`);
    }
  }
  if (adapters.length === 0 || repositories.length === 0) {
    out('Nothing about your agents is published. See "crewboard repositories".');
    return;
  }
  for (const { id, simulated } of adapters) {
    const refs = repositories.map(({ localRef }) => localRef).join(', ');
    out(`Publishing the agents of ${id}${simulated ? ' (SIMULATED)' : ''} in: ${refs}`);
  }
}

/**
 * Runs until `signal` is aborted. Throws if the server no longer accepts the credential. The mode is
 * only what was typed now: neither the configuration nor the server can turn `monitor` into
 * `control`.
 */
export async function start(
  context: Context,
  mode: HostMode,
  timing: Timing = TIMING,
): Promise<void> {
  const { env, out, err } = context;
  const folder = connectorFolder(env);
  const credentials = await loadCredentials(folder);
  await assertPrivate(folder, credentialsFile(folder), configFile(folder));
  const config = await readConfig(folder);
  if (mode === 'control' && controlOf(config).length === 0) {
    throw new ConnectorError(
      'No repository accepts orders. Choose what to allow with "crewboard control", or run "crewboard start" to only read.',
    );
  }
  const adapters = context.createAdapters(config, folder);
  // It has the instructions of the tasks and what the agents write.
  if (mode === 'control' && config.herdr) await preparePrivateFolder(worktreesFolder(folder));
  // Two connectors would take the orders of the other for interrupted ones.
  const unlock = mode === 'control' ? lockControl(folder) : null;

  // If one loop fails, the others must stop too.
  const failure = new AbortController();
  const signal = AbortSignal.any([context.signal, failure.signal]);
  const device = new Device(folder, credentials, signal, timing.rotateRetryMs);
  const store = openStore(folder);
  const session: Session = {
    device,
    store,
    config,
    mode,
    adapters,
    timing,
    signal,
    out,
    err,
    activity: new Activity(),
  };
  try {
    out(`Connecting to ${credentials.server}. Press Ctrl+C to stop.`);
    describePolicy(session);
    let onConnected = () => {};
    const connected = new Promise<void>((resolve) => {
      onConnected = resolve;
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    const loops = [
      heartbeatLoop(session, onConnected),
      ...adapters.map(async (adapter) => {
        await connected;
        await inventoryLoop(session, adapter);
      }),
      ...(mode === 'control' ? [connected.then(() => commandLoop(session))] : []),
    ];
    await Promise.all(
      loops.map((loop) =>
        loop.catch((error: unknown) => {
          failure.abort();
          throw error;
        }),
      ),
    ).finally(() => Promise.allSettled(loops));
  } finally {
    store.close();
    unlock?.();
  }
  out('Stopped. Agents that were running are still running.');
}
