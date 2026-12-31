import { setTimeout as sleep } from 'node:timers/promises';
import {
  HEARTBEAT_INTERVAL_SECONDS,
  PROTOCOL_VERSION,
  type HeartbeatRequest,
} from '@crewboard/protocol';
import { RequestError, rotateToken, sendHeartbeat } from './client.js';
import { CONNECTOR_VERSION, type Context } from './context.js';
import {
  connectorFolder,
  credentialsFile,
  isRotationDue,
  readCredentials,
  rotateAtFrom,
  writeCredentials,
  type Credentials,
} from './credentials.js';
import { ConnectorError } from './errors.js';
import { assertPrivate } from './private-folder.js';

export interface Timing {
  heartbeatMs: number;
  /** After the first failure. It doubles up to the maximum. */
  retryMs: number;
  maxRetryMs: number;
  /** Between attempts to rotate. The server allows 10 per hour. */
  rotateRetryMs: number;
}

const TIMING: Timing = {
  heartbeatMs: HEARTBEAT_INTERVAL_SECONDS * 1_000,
  retryMs: 5_000,
  maxRetryMs: 60_000,
  rotateRetryMs: 10 * 60_000,
};

/** DEV-009 only monitors, and has no adapters until DEV-010. */
const HEARTBEAT: HeartbeatRequest = {
  schemaVersion: PROTOCOL_VERSION,
  connectorVersion: CONNECTOR_VERSION,
  mode: 'monitor',
  adapters: [],
};

/** Half of the wait is random, so that many connectors do not come back at once. */
export const retryDelay = (failures: number, { retryMs, maxRetryMs }: Timing): number =>
  Math.min(retryMs * 2 ** (failures - 1), maxRetryMs) * (0.5 + Math.random() / 2);

async function loadCredentials(folder: string): Promise<Credentials> {
  const credentials = await readCredentials(folder);
  if (!credentials) {
    throw new ConnectorError(
      `${credentialsFile(folder)} is damaged. Run "crewboard unpair" and then "crewboard pair".`,
    );
  }
  return credentials;
}

/** Runs until `signal` is aborted. Throws if the server no longer accepts the credential. */
export async function start(
  { env, out, err, signal }: Context,
  timing: Timing = TIMING,
): Promise<void> {
  const folder = connectorFolder(env);
  let credentials = await loadCredentials(folder);
  await assertPrivate(folder, credentialsFile(folder));

  let nextRotation = 0;
  let failures = 0;
  let connected = false;

  /** The current token works until the first heartbeat with the new one: any failure can wait. */
  async function rotateIfDue(): Promise<void> {
    if (!isRotationDue(credentials.rotateAt) || performance.now() < nextRotation) return;
    nextRotation = performance.now() + timing.rotateRetryMs;
    try {
      const rotated = await rotateToken({ ...credentials, signal });
      const renewed = {
        ...credentials,
        deviceToken: rotated.deviceToken,
        rotateAt: rotateAtFrom(rotated.rotateAfterSeconds),
      };
      // Saved before it is used. Otherwise a crash would leave only the old one, already revoked.
      await writeCredentials(folder, renewed);
      credentials = renewed;
    } catch (error) {
      if (signal.aborted || (error instanceof RequestError && error.unauthenticated)) throw error;
      const reason = error instanceof RequestError ? error.reason : (error as Error).message;
      err(`The credential was not renewed yet: ${reason}`);
    }
  }

  /** Another `start` with the same folder may have rotated the token. */
  async function reloadIfChanged(): Promise<boolean> {
    const saved = await readCredentials(folder).catch(() => null);
    if (!saved || saved.deviceToken === credentials.deviceToken) return false;
    credentials = saved;
    return true;
  }

  out(`Connecting to ${credentials.server}. Press Ctrl+C to stop.`);
  while (!signal.aborted) {
    const startedAt = performance.now();
    let wait: number;
    try {
      await rotateIfDue();
      await sendHeartbeat({ ...credentials, signal }, HEARTBEAT);
      if (!connected) out('Connected in monitor mode: this machine accepts no remote actions.');
      connected = true;
      failures = 0;
      wait = Math.max(0, timing.heartbeatMs - (performance.now() - startedAt));
    } catch (error) {
      if (signal.aborted) break;
      if (!(error instanceof RequestError)) throw error;
      if (error.unauthenticated && !(await reloadIfChanged())) {
        throw new ConnectorError(
          'The server no longer accepts this machine: its host was revoked or its credential expired or was replaced. ' +
            'Run "crewboard unpair" and then "crewboard pair". ' +
            'If nobody revoked the old host, revoke it in the web: someone else may have its credential.',
        );
      }
      failures += 1;
      if (connected || failures === 1) err(`Not connected: ${error.reason}. Trying again.`);
      connected = false;
      wait = retryDelay(failures, timing);
    }
    await sleep(wait, undefined, { signal }).catch(() => undefined);
  }
  out('Stopped. Agents that were running are still running.');
}
