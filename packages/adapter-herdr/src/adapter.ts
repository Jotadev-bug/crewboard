import { createHash, randomUUID } from 'node:crypto';
import { join, posix } from 'node:path';
import {
  AdapterError,
  type AdapterAvailability,
  type AgentAdapter,
  type CancelInput,
  type LaunchInput,
  type LaunchResult,
  type RequestResult,
  type RuntimeSession,
  type RuntimeState,
  type SendMessageInput,
  type SessionInventory,
} from '@crewboard/adapter-core';
import { AdapterUnavailableReasonSchema } from '@crewboard/protocol';
import { herdrCli, READ_MS, refusedWith, withoutEffect, type HerdrAgent } from './herdr.js';
import { runCommand, type RunCommand } from './process.js';
import { openRegistry, type Launch } from './registry.js';
import { createWorktree, hasClaude, isInside, isRepositoryRoot, leaveMessage } from './worktree.js';

export interface HerdrRepository {
  localRef: string;
  path: string;
}

/** Comes from the owner's local configuration, never from the server. */
export interface HerdrAdapterOptions {
  /** Absolute paths. On Windows, `.exe`: anything else would need a shell. */
  executable: string;
  git: string;
  /** Model of the agents. Without it, the one Claude Code uses by default. */
  model?: string | undefined;
  /** No agent is launched while this many of ours are open, at work or not. */
  maxOpen?: number | undefined;
  repositories: readonly HerdrRepository[];
  /** Private folder for the worktrees of the agents. Not one that holds secrets. */
  worktrees: string;
  /** File, in a private folder, that remembers which agents are ours. */
  registry: string;
}

/** What the adapter takes from the machine. Tests replace it. */
export interface HerdrAdapterEnvironment {
  platform: NodeJS.Platform;
  now: () => Date;
  run: RunCommand;
}

/** One entry per directory in `fixtures/`. */
const TESTED = new Set(['0.9.5/win32']);

const DEFAULT_MAX_OPEN = 10;

/** How long an agent that was cancelled is still listed, so that its end is seen. */
const CLOSED_LISTED_MS = 24 * 60 * 60_000;

/**
 * The only permissions an agent of ours can have: read and edit files inside its worktree. No
 * shell, no network, no MCP servers, and no settings or hooks from the user or the repository. No
 * order can change them (ADR-013).
 */
const PERMISSIONS = [
  '--permission-mode',
  'acceptEdits',
  '--restricted',
  '--setting-sources',
  '',
  '--strict-mcp-config',
  '--tools',
  'Read,Write,Edit',
];

/**
 * All that ever reaches the terminal. Without the second part, agents take the folder of the message
 * for the one of the task, and what they write there is ignored by Git.
 */
const sentenceFor = (file: string): string =>
  `Read the file ${file} and do what it says. Work in the root of the repository, which is the current directory. The folder of that file is only for the message: do not write in it.`;

const STATES = new Map<string, RuntimeState>([
  ['working', 'working'],
  ['blocked', 'waiting_input'],
  ['done', 'done'],
  ['idle', 'idle'],
]);
const stateOf = ({ agent_status }: HerdrAgent): RuntimeState =>
  STATES.get(agent_status) ?? 'unknown';

const equal = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** Herdr gives a new terminal to an agent that it restores, maybe with other permissions. */
const isIn = (launch: Launch, agent: HerdrAgent): boolean =>
  agent.name === launch.name &&
  agent.pane_id === launch.paneId &&
  agent.terminal_id === launch.terminalId;

/**
 * Launches Claude Code in Herdr (ADR-013). It only sees and touches the agents that it launched:
 * the other panes belong to the owner. It never answers a dialog and never reads a terminal.
 */
export class HerdrAdapter implements AgentAdapter {
  readonly id = 'herdr';
  readonly simulated = false;

  readonly #options: HerdrAdapterOptions;
  readonly #environment: HerdrAdapterEnvironment;
  readonly #herdr: ReturnType<typeof herdrCli>;
  readonly #registry: ReturnType<typeof openRegistry>;

  constructor(options: HerdrAdapterOptions, environment: Partial<HerdrAdapterEnvironment> = {}) {
    this.#environment = {
      platform: process.platform,
      now: () => new Date(),
      run: runCommand,
      ...environment,
    };
    const windows = this.#environment.platform === 'win32';
    for (const [name, file] of [
      ['Herdr', options.executable],
      ['Git', options.git],
    ] as const) {
      // Not a share either: its program could be changed from another machine.
      if (windows ? !/^[a-z]:[\\/].*\.exe$/i.test(file) : !posix.isAbsolute(file)) {
        throw new Error(
          `The ${name} executable must be an absolute path on this machine${windows ? ' to an .exe' : ''}`,
        );
      }
    }
    this.#options = options;
    this.#herdr = herdrCli(this.#environment.run, options.executable);
    this.#registry = openRegistry(options.registry);
  }

  async probe(): Promise<AdapterAvailability> {
    try {
      const { running, version, compatible } = await this.#herdr.status();
      if (!running) return { available: false, reason: 'runtime_unreachable' };
      if (compatible === false) return { available: false, reason: 'incompatible_version' };
      if (version === null) return { available: false, reason: 'unexpected_response' };
      return {
        available: true,
        version,
        versionTested: TESTED.has(`${version}/${this.#environment.platform}`),
        capabilities: { listSessions: true, launch: true, sendMessage: true, cancel: true },
      };
    } catch (error) {
      const { code } = withoutEffect(error);
      if (code === 'timeout') return { available: false, reason: 'runtime_unreachable' };
      const reason = AdapterUnavailableReasonSchema.safeParse(code);
      return { available: false, reason: reason.success ? reason.data : 'unexpected_response' };
    }
  }

  async listSessions(): Promise<SessionInventory> {
    const now = this.#environment.now();
    const observedAt = now.toISOString();
    const { agents, invalid } = await this.#herdr.agents().catch((error: unknown) => {
      const failure = withoutEffect(error);
      throw failure.code === 'operation_failed'
        ? new AdapterError('unexpected_response', 'none')
        : failure;
    });
    const sessions = this.#registry.all().flatMap((launch): RuntimeSession[] => {
      if (!this.#isConfigured(launch)) return [];
      const session = {
        externalId: launch.name,
        kind: 'terminal' as const,
        agentType: 'claude',
        repositoryRef: launch.repositoryRef,
        workspaceRef: launch.name,
        branch: launch.branch,
        observedAt,
      };
      if (launch.closedAt !== undefined) {
        if (now.getTime() - launch.closedAt > CLOSED_LISTED_MS) return [];
        return [
          {
            ...session,
            state: 'done',
            ...(launch.interrupted && { lastTurnOutcome: 'cancelled' as const }),
          },
        ];
      }
      const agent = agents.find((candidate) => isIn(launch, candidate));
      // Not listed is not ended: Herdr may have been restarted.
      return agent ? [{ ...session, state: stateOf(agent) }] : [];
    });
    return { observedAt, sessions, omissions: invalid > 0 ? ['invalid_sessions'] : [] };
  }

  /** At most 60 s in all, which is what the connector waits. */
  async launch(input: LaunchInput): Promise<LaunchResult> {
    if (input.agentType !== 'claude') throw new AdapterError('unsupported', 'none');
    const { repositories, worktrees, git, model } = this.#options;
    const repository = repositories.find(({ localRef }) => localRef === input.repositoryRef);
    if (!repository) throw new AdapterError('operation_failed', 'none');

    const digest = createHash('sha256').update(input.operationId).digest('hex');
    const name = `cb-${digest.slice(0, 24)}`;
    const previous = this.#registry.find(name);
    if (previous) return resultOf(previous);

    const launch = await this.#prepare(async () => {
      await this.#assertRoom();
      if (!(await isRepositoryRoot(git, repository.path, this.#environment.run))) {
        throw new AdapterError('operation_failed', 'none');
      }
      const worktree = join(worktrees, name);
      const branch = `crewboard/${name}`;
      await createWorktree(this.#environment.run, git, {
        repository: repository.path,
        folder: worktree,
        branch,
      });
      if (await hasClaude(worktree)) throw new AdapterError('operation_failed', 'none');
      const file = await leaveMessage(
        worktree,
        `# ${input.taskTitle}\n\n${input.taskInstructions}\n`,
      );
      const { pane_id: paneId, terminal_id: terminalId } = await this.#herdr.createWorkspace(
        worktree,
        `${input.repositoryRef} ${name}`,
      );
      const launch: Launch = {
        name,
        repositoryRef: input.repositoryRef,
        repositoryPath: repository.path,
        worktree,
        branch,
        paneId,
        terminalId,
        args: [
          ...(model === undefined ? [] : ['--model', model]),
          ...PERMISSIONS,
          '--session-id',
          randomUUID(),
          // The first message of the agent. If it has to ask for trust, it waits behind the dialog.
          sentenceFor(file),
        ],
        createdAt: this.#environment.now().getTime(),
        started: false,
      };
      this.#registry.save(launch);
      return launch;
    });

    try {
      await this.#herdr.startClaude(name, launch.paneId, launch.args);
    } catch (error) {
      if (refusedWith(error, 'agent_name_taken', 'agent_pane_not_found'))
        throw withoutEffect(error);
      if (error instanceof AdapterError && error.effect === 'none') throw error;
      // It may be waiting for the owner, or take longer than expected. What there is, is looked at.
    }
    const found = await this.#look(launch).catch(() => null);
    if (found === null) return { outcome: 'unknown' };
    if (found === 'other') {
      // Whatever is there does not have our permissions, and the pane was created for this.
      await this.#herdr.closePane(launch.paneId).catch(() => undefined);
      throw new AdapterError('permission_denied', 'unknown');
    }
    const started = { ...launch, started: true };
    try {
      this.#registry.save(started);
    } catch {
      return { outcome: 'unknown' };
    }
    return resultOf(started);
  }

  async sendMessage({ externalSessionId, message }: SendMessageInput): Promise<RequestResult> {
    const { launch, agent } = await this.#ours(externalSessionId);
    // One in an unknown state may be asking something that Herdr does not recognize, and the end of
    // a message is the key that accepts.
    if (!['working', 'done', 'idle'].includes(stateOf(agent))) {
      throw new AdapterError('operation_failed', 'none');
    }
    const file = await this.#prepare(() => leaveMessage(launch.worktree, message));
    try {
      await this.#herdr.prompt(launch.name, sentenceFor(file));
      return { outcome: 'accepted' };
    } catch (error) {
      if (refusedWith(error, 'agent_blocked', 'agent_not_found')) throw withoutEffect(error);
      if (error instanceof AdapterError && error.effect === 'none') throw error;
      return { outcome: 'unknown' };
    }
  }

  /**
   * Closes the pane, which ends the agent. Not the Escape key: it would answer a dialog, and leaves
   * the agent running. The worktree stays, with what the agent did.
   */
  async cancel({ externalSessionId }: CancelInput): Promise<RequestResult> {
    if (this.#registry.find(externalSessionId)?.closedAt !== undefined) {
      return { outcome: 'accepted' };
    }
    const { launch, agent } = await this.#ours(externalSessionId);
    try {
      await this.#herdr.closePane(launch.paneId);
    } catch (error) {
      if (error instanceof AdapterError && error.effect === 'none') throw error;
      // Whether it is still there is what counts.
    }
    const exists = await this.#herdr.paneExists(launch.paneId).catch(() => true);
    if (exists) return { outcome: 'unknown' };
    try {
      this.#registry.save({
        ...launch,
        closedAt: this.#environment.now().getTime(),
        interrupted: ['working', 'waiting_input'].includes(stateOf(agent)),
      });
    } catch {
      return { outcome: 'unknown' };
    }
    return { outcome: 'accepted' };
  }

  #isConfigured({ repositoryRef, repositoryPath }: Launch): boolean {
    return this.#options.repositories.some(
      ({ localRef, path }) => localRef === repositoryRef && path === repositoryPath,
    );
  }

  /** Counts by name: one that Herdr restored is no longer ours to use, but it is still open. */
  async #assertRoom(): Promise<void> {
    const { agents, invalid } = await this.#herdr.agents(READ_MS);
    const names = new Set(
      this.#registry
        .all()
        .filter(({ closedAt }) => closedAt === undefined)
        .map(({ name }) => name),
    );
    const open = agents.filter(({ name }) => name !== undefined && names.has(name)).length;
    if (open + invalid >= (this.#options.maxOpen ?? DEFAULT_MAX_OPEN)) {
      throw new AdapterError('operation_failed', 'none');
    }
  }

  /** What comes before the effect. Files and a branch may be left behind, but no agent. */
  async #prepare<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AdapterError || refusedWith(error, 'server_not_running')) {
        throw withoutEffect(error);
      }
      // Not the original: the errors of the file system have paths.
      throw new AdapterError('operation_failed', 'none');
    }
  }

  /**
   * The agent of a launch, null if there is none, or `other` if what runs there was not started
   * exactly as we ask. Its arguments include the id of the session, which only we know.
   */
  async #look(launch: Launch): Promise<HerdrAgent | 'other' | null> {
    let agent: HerdrAgent;
    try {
      agent = await this.#herdr.agent(launch.name);
    } catch (error) {
      if (refusedWith(error, 'agent_not_found')) return null;
      throw error;
    }
    if (!isIn(launch, agent)) return 'other';
    const running = await this.#herdr.commandsIn(launch.paneId);
    const isOurs = ([program = '', ...args]: string[]) =>
      equal(args, launch.args) && !isInside(launch.worktree, program);
    return running.some(isOurs) ? agent : 'other';
  }

  async #ours(name: string): Promise<{ launch: Launch; agent: HerdrAgent }> {
    const launch = this.#registry.find(name);
    if (!launch || launch.closedAt !== undefined || !this.#isConfigured(launch)) {
      throw new AdapterError('session_not_found', 'none');
    }
    const agent = await this.#look(launch).catch((error: unknown) => {
      throw withoutEffect(error);
    });
    if (agent === null || agent === 'other') throw new AdapterError('session_not_found', 'none');
    return { launch, agent };
  }
}

const resultOf = ({ started, name }: Launch): LaunchResult =>
  started
    ? { outcome: 'started', externalSessionId: name, workspaceRef: name }
    : { outcome: 'unknown' };
