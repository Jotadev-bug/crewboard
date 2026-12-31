import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentAdapter } from '@crewboard/adapter-core';
import type { HostMode } from '@crewboard/protocol';
import type { Config } from './config.js';
import type { Context } from './context.js';
import type { Device } from './device.js';
import type { Store } from './store.js';

export interface Timing {
  heartbeatMs: number;
  /** After the first failure. It doubles up to the maximum. */
  retryMs: number;
  maxRetryMs: number;
  /** Between attempts to rotate. The server allows 10 per hour. */
  rotateRetryMs: number;
  /** Between the end of one inventory and the next, with an agent at work and without any. */
  activeMs: number;
  idleMs: number;
  /** An inventory is sent after this long even if nothing changed. */
  refreshMs: number;
  /** At least this long between two requests for orders, if the server does not make them wait. */
  ordersMs: number;
  /** The connector stops waiting for the runtime after this long. */
  effectMs: number;
}

/** Half of the wait is random, so that many connectors do not come back at once. */
export const retryDelay = (
  failures: number,
  { retryMs, maxRetryMs }: Pick<Timing, 'retryMs' | 'maxRetryMs'>,
): number => Math.min(retryMs * 2 ** (failures - 1), maxRetryMs) * (0.5 + Math.random() / 2);

/** Tells the inventory loops that an order may have just changed something. */
export class Activity {
  #until = 0;
  #wake = new AbortController();

  /** Reads now, and often for a while: an agent takes a moment to start working. */
  note(forMs: number): void {
    this.#until = performance.now() + forMs;
    this.#wake.abort();
    this.#wake = new AbortController();
  }

  get isRecent(): boolean {
    return performance.now() < this.#until;
  }

  /** Aborted by the next `note`. */
  get next(): AbortSignal {
    return this.#wake.signal;
  }
}

export interface Session extends Pick<Context, 'out' | 'err'> {
  device: Device;
  store: Store;
  config: Config;
  mode: HostMode;
  adapters: readonly AgentAdapter[];
  timing: Timing;
  signal: AbortSignal;
  activity: Activity;
}

export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => undefined);
