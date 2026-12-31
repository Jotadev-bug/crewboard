import {
  AdapterError,
  type AdapterAvailability,
  type AgentAdapter,
  type SessionInventory,
} from '@crewboard/adapter-core';
import { AdapterUnavailableReasonSchema, LocalRefSchema } from '@crewboard/protocol';
import { toSessionInventory, type ConfiguredRepositories } from './inventory.js';
import { isLocalPath, pathKey } from './paths.js';
import { runCommand, type RunCommand } from './process.js';
import { InventorySchema, parseResponse, StatusSchema } from './response.js';

export interface OrcaRepository {
  /** Name published instead of the path. */
  localRef: string;
  path: string;
}

/** Comes from the owner's local configuration, never from the server. */
export interface OrcaAdapterOptions {
  /** Absolute path chosen by the owner, on a local drive. On Windows, `orca.exe`: `orca.cmd` would need a shell. */
  executable: string;
  /**
   * Only their sessions are returned. Without any, the inventory is always empty and complete. While
   * the main worktree of one of them is not in Orca's list, sessions that might be its own are
   * declared as an omission.
   */
  repositories?: readonly OrcaRepository[];
}

/** What the adapter takes from the machine. Tests replace it. */
export interface OrcaAdapterEnvironment {
  platform: NodeJS.Platform;
  now: () => Date;
  run: RunCommand;
}

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const STATUS = {
  args: ['status', '--json'],
  // It takes about 1 s, but more than 5 s has been seen on a busy machine.
  limits: { timeoutMs: 10_000, maxOutputBytes: MAX_OUTPUT_BYTES },
};
const INVENTORY = {
  args: ['worktree', 'ps', '--limit', '10000', '--json'],
  limits: { timeoutMs: 15_000, maxOutputBytes: MAX_OUTPUT_BYTES },
};

/** One entry per directory in `fixtures/`. */
const TESTED = new Set(['1.4.313/win32']);

const NOT_READY_STATES = ['starting', 'graph_not_ready'];

/** Errors do not include the path: they may end up in a log. */
function configuredRepositories(
  repositories: readonly OrcaRepository[],
  platform: NodeJS.Platform,
): ConfiguredRepositories {
  const refs = new Map<string, string>();
  for (const { localRef, path } of repositories) {
    if (!LocalRefSchema.safeParse(localRef).success) {
      throw new Error('Invalid local reference in the repository configuration');
    }
    const key = pathKey(path, platform);
    if (key === undefined) throw new Error(`Repository "${localRef}" needs an absolute path`);
    if (refs.has(key)) throw new Error(`Repository "${localRef}" repeats the path of another`);
    if ([...refs.values()].includes(localRef)) {
      throw new Error(`Repository "${localRef}" is configured twice`);
    }
    refs.set(key, localRef);
  }
  return {
    refs: [...refs.values()],
    at: (path) => refs.get(pathKey(path, platform) ?? ''),
  };
}

/**
 * Orca through its CLI, read-only (ADR-005). `launch`, `sendMessage` and `cancel` are absent, not
 * just disabled:
 *
 * - `agent launch` has no option for the permissions of the agent, which are full by default.
 * - `agent send` can write to a chat that is already open, but only sessions launched by the
 *   connector accept messages (ADR-006), and there are none without `launch`. When there are: it
 *   refuses terminals, "accepted" is not an answer, and the message goes in the command line, which
 *   other processes can read and Windows limits to 32,767 characters.
 * - There is no command to cancel a session.
 */
export class OrcaAdapter implements AgentAdapter {
  readonly id = 'orca';
  readonly simulated = false;

  readonly #executable: string;
  readonly #repositories: ConfiguredRepositories;
  readonly #environment: OrcaAdapterEnvironment;
  #probing: Promise<AdapterAvailability> | undefined;
  #listing: Promise<SessionInventory> | undefined;

  constructor(
    { executable, repositories = [] }: OrcaAdapterOptions,
    environment: Partial<OrcaAdapterEnvironment> = {},
  ) {
    this.#environment = {
      platform: process.platform,
      now: () => new Date(),
      run: runCommand,
      ...environment,
    };
    const { platform } = this.#environment;
    if (!isLocalPath(executable, platform)) {
      throw new Error('The Orca executable must be an absolute path on this machine');
    }
    if (platform === 'win32' && !/\.exe$/i.test(executable)) {
      throw new Error('On Windows the Orca executable must be orca.exe');
    }
    this.#executable = executable;
    this.#repositories = configuredRepositories(repositories, platform);
  }

  // Calls that overlap share one process, so a slow Orca does not accumulate them.

  probe(): Promise<AdapterAvailability> {
    this.#probing ??= this.#probe().finally(() => {
      this.#probing = undefined;
    });
    return this.#probing;
  }

  listSessions(): Promise<SessionInventory> {
    this.#listing ??= this.#list().finally(() => {
      this.#listing = undefined;
    });
    return this.#listing;
  }

  async #probe(): Promise<AdapterAvailability> {
    try {
      return await this.#readStatus();
    } catch (error) {
      if (!(error instanceof AdapterError)) throw error;
      if (error.code === 'timeout') return { available: false, reason: 'runtime_unreachable' };
      const reason = AdapterUnavailableReasonSchema.safeParse(error.code);
      return { available: false, reason: reason.success ? reason.data : 'unexpected_response' };
    }
  }

  async #readStatus(): Promise<AdapterAvailability> {
    const { run, platform } = this.#environment;
    const output = await run(this.#executable, STATUS.args, STATUS.limits);
    const { state, reachable, appVersion } = parseResponse(StatusSchema, output).runtime;
    // Orca answers `ok: true` when it is not running.
    if (!reachable || NOT_READY_STATES.includes(state)) {
      return { available: false, reason: 'runtime_unreachable' };
    }
    if (state !== 'ready' || appVersion === undefined) {
      return { available: false, reason: 'unexpected_response' };
    }
    return {
      available: true,
      version: appVersion,
      versionTested: TESTED.has(`${appVersion}/${platform}`),
      capabilities: { listSessions: true, launch: false, sendMessage: false, cancel: false },
    };
  }

  async #list(): Promise<SessionInventory> {
    const { run, now } = this.#environment;
    // Taken before the call, which can last seconds: the data is at least this fresh.
    const observedAt = now().toISOString();
    const output = await run(this.#executable, INVENTORY.args, INVENTORY.limits);
    return toSessionInventory(
      parseResponse(InventorySchema, output),
      observedAt,
      this.#repositories,
    );
  }
}
