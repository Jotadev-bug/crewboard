import {
  type AgentSession,
  AttachRunSessionRequestSchema,
  type BoardColumn,
  BoardSnapshotSchema,
  canTransitionTask,
  CloseRunRequestSchema,
  COMMAND_TTL_SECONDS,
  CreatePairingCodeResponseSchema,
  CreateRepositoryRequestSchema,
  CreateRunRequestSchema,
  CreateTaskReferenceRequestSchema,
  CreateTaskRequestSchema,
  type Host,
  HostGrantListResponseSchema,
  HostListResponseSchema,
  IdempotencyKeySchema,
  InvitationListResponseSchema,
  isTerminalRunState,
  LIMITS,
  MemberListResponseSchema,
  type MemberRole,
  MeResponseSchema,
  MoveTaskRequestSchema,
  OrganizationListResponseSchema,
  PROTOCOL_VERSION,
  ProjectListResponseSchema,
  parsePullRequestUrl,
  RepositoryListResponseSchema,
  RepositoryResponseSchema,
  RepositoryWebhookResponseSchema,
  type RunDetail,
  RunListQuerySchema,
  RunListResponseSchema,
  RunResponseSchema,
  type RunState,
  SendRunMessageRequestSchema,
  SessionListQuerySchema,
  SessionListResponseSchema,
  SetHostGrantsRequestSchema,
  type Task,
  TaskCardSchema,
  TaskResponseSchema,
  taskReferenceUrl,
  TaskReviewResponseSchema,
  UpdateTaskRequestSchema,
} from '@crewboard/protocol';
import { closeOutcomes, launchOf, orderObstacle, type OrderKind, takesOrders } from '../../runs';
import type { CrewboardApi } from '../client';
import { ApiError, NoResponseError } from '../errors';
import {
  createDemoData,
  DEMO_GIT_HOST,
  type DemoData,
  type DemoProject,
  type DemoReference,
  type DemoRun,
  type DemoSession,
} from './demo-data';

/** Situations that are hard to provoke by hand. `collision` and `lost` affect only one change. */
export const SCENARIOS = [
  'normal',
  'slow',
  'offline',
  'failing',
  'collision',
  'lost',
  'signed-out',
  'viewer',
  'no-organizations',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** From the request of a simulated run: long enough to withdraw it, and to see it start. */
const LAUNCH_MS = 20_000;
const DISCOVERY_MS = 40_000;

const notSimulated = (): Promise<never> => Promise.reject(new ApiError('not_simulated'));

/**
 * Development stand-in for the API, in the memory of this tab. It follows the order of
 * checks and the error codes of docs/protocol/rest.md, but it is not the reference: no persistence,
 * no session and no events. Never part of a production build (see app/providers.tsx).
 */
export class MemoryApi implements CrewboardApi {
  scenario: Scenario = 'normal';
  /** Called when a scenario that happens once has happened. */
  onScenarioSpent: () => void = () => undefined;
  #data: DemoData;
  #latencyMs: number;
  #cursor = 1;
  /** What each Idempotency-Key made, and for which request. */
  readonly #requests = new Map<string, { runId: string; same: string }>();
  /** Their sessions keep showing on the tasks they are linked to. */
  readonly #revokedHosts: (Omit<Host, 'status'> & Pick<AgentSession['host'], 'status'>)[] = [];

  constructor({ data = createDemoData(), latencyMs = 120 } = {}) {
    this.#data = structuredClone(data);
    this.#latencyMs = latencyMs;
  }

  /** The first person of the demo. */
  getMe(signal?: AbortSignal) {
    return this.#read(signal, MeResponseSchema, () => {
      const { userId, displayName, email } = this.#me();
      return { user: { id: userId, displayName, email: email ?? 'demo@example.test' } };
    });
  }

  listInvitations(orgId: string, signal?: AbortSignal) {
    return this.#read(signal, InvitationListResponseSchema, () => {
      this.#authorize(orgId, 'member');
      return { invitations: [] };
    });
  }

  listHosts(orgId: string, signal?: AbortSignal) {
    return this.#read(signal, HostListResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      const now = new Date().toISOString();
      return {
        hosts: this.#data.hosts.map((host) =>
          host.status === 'online' ? { ...host, lastSeenAt: now } : host,
        ),
      };
    });
  }

  /** Nothing can use it. It is always the same, and it says so. */
  async createPairingCode(orgId: string) {
    const expiresAt = await this.#change(() => {
      this.#authorize(orgId, 'member');
      return new Date(Date.now() + 10 * 60_000).toISOString();
    });
    return answer(CreatePairingCodeResponseSchema, { code: 'DEM0-DEM0-DEM0', expiresAt });
  }

  revokeHost(orgId: string, hostId: string) {
    return this.#change(() => {
      this.#authorize(orgId, 'member');
      const host = this.#data.hosts.find(({ id }) => id === hostId);
      if (!host) return;
      this.#revokedHosts.push({ ...host, status: 'revoked' });
      this.#data.hosts = this.#data.hosts.filter(({ id }) => id !== hostId);
      this.#data.grants = this.#data.grants.filter((grant) => grant.hostId !== hostId);
      for (const run of this.#data.runs) {
        if (run.hostId === hostId && run.state === 'QUEUED') finish(run, 'EXPIRED');
      }
    });
  }

  listHostGrants(orgId: string, hostId: string, signal?: AbortSignal) {
    return this.#read(signal, HostGrantListResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      this.#host(hostId);
      const grants = this.#data.grants
        .filter((grant) => grant.hostId === hostId)
        .map(({ userId, repositoryRef, allowed }) => {
          const { displayName } = this.#data.members.find((member) => member.userId === userId)!;
          return { userId, displayName, repositoryRef, allowed };
        })
        .sort(
          (a, b) =>
            a.displayName.localeCompare(b.displayName) ||
            a.repositoryRef.localeCompare(b.repositoryRef),
        );
      return { grants };
    });
  }

  setHostGrants(orgId: string, hostId: string, userId: string, input: unknown) {
    return this.#change(() => {
      this.#authorize(orgId, 'member');
      const { grants } = valid(SetHostGrantsRequestSchema, input);
      const { ownerUserId } = this.#host(hostId);
      if (ownerUserId !== this.#me().userId && grants.length > 0) throw new ApiError('forbidden');
      if (ownerUserId === userId) throw new ApiError('validation_failed');
      const member = this.#data.members.find((other) => other.userId === userId);
      if (grants.length > 0 && (!member || member.role === 'viewer')) {
        throw new ApiError('grantee_not_member');
      }
      this.#data.grants = [
        ...this.#data.grants.filter((grant) => grant.hostId !== hostId || grant.userId !== userId),
        ...grants.map((grant) => ({ ...grant, hostId, userId })),
      ];
    });
  }

  listRuns(orgId: string, input: unknown, signal?: AbortSignal) {
    return this.#read(signal, RunListResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      const { projectId, taskId } = valid(RunListQuerySchema, input);
      if (projectId) this.#project(projectId);
      if (taskId) this.#task(taskId);
      return {
        runs: this.#data.runs
          .map((run) => this.#run(run))
          .filter((run) =>
            taskId
              ? run.taskId === taskId
              : !isTerminalRunState(run.state) && this.#task(run.taskId).projectId === projectId,
          ),
      };
    });
  }

  getRun(orgId: string, runId: string, signal?: AbortSignal) {
    return this.#read(signal, RunResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      const run = this.#storedRun(runId);
      this.#carryOut(run);
      return { run: this.#run(run) };
    });
  }

  async createRun(orgId: string, taskId: string, input: unknown, idempotencyKey: string) {
    const run = await this.#change(() => {
      this.#authorize(orgId, 'member');
      const key = valid(IdempotencyKeySchema, idempotencyKey);
      const body = valid(CreateRunRequestSchema, input);
      const { hostId, adapterType, repositoryRef, agentType } = body;
      const task = this.#task(taskId);
      const host = this.#host(hostId);
      const policy = host.control?.find((entry) => entry.repositoryRef === repositoryRef);
      // The demo is one person: without being the owner, there is no grant of hers to look for.
      if (host.ownerUserId !== this.#me().userId) throw new ApiError('forbidden');
      const same = JSON.stringify([taskId, hostId, adapterType, repositoryRef, agentType]);
      const before = this.#requests.get(key);
      if (before) {
        if (before.same !== same) throw new ApiError('idempotency_key_reused');
        return this.#run(this.#storedRun(before.runId));
      }
      this.#writable(taskId, body.expectedVersion);
      const previous = this.#data.runs.filter((other) => other.taskId === taskId);
      if (previous.some(({ state }) => !isTerminalRunState(state))) {
        throw new ApiError('active_run_exists');
      }
      if (host.status !== 'online') throw new ApiError('host_offline');
      const availability = host.adapters.find(
        (adapter) => adapter.adapterType === adapterType,
      )?.availability;
      if (
        host.mode !== 'control' ||
        !availability?.available ||
        !availability.capabilities.launch ||
        !policy?.allowed.includes('launch_agent') ||
        !policy.agentTypes.includes(agentType)
      ) {
        throw new ApiError('unsupported_capability');
      }
      const { userId, displayName } = this.#me();
      const requestedBy = { userId, displayName };
      const createdAt = new Date().toISOString();
      const stored: DemoRun = {
        id: crypto.randomUUID(),
        taskId: task.id,
        attempt: previous.length + 1,
        state: 'QUEUED',
        hostId,
        repositoryRef,
        agentType,
        requestedBy,
        sessionId: null,
        createdAt,
        startedAt: null,
        finishedAt: null,
        commands: [
          {
            id: crypto.randomUUID(),
            kind: 'launch_agent',
            state: 'queued',
            requestedBy,
            createdAt,
            expiresAt: new Date(Date.now() + COMMAND_TTL_SECONDS * 1_000).toISOString(),
          },
        ],
      };
      this.#data.runs.unshift(stored);
      this.#requests.set(key, { runId: stored.id, same });
      return this.#run(stored);
    });
    return answer(RunResponseSchema, { run });
  }

  sendRunMessage(orgId: string, runId: string, input: unknown, idempotencyKey: string) {
    return this.#order(orgId, runId, 'send_message', idempotencyKey, () => [
      valid(SendRunMessageRequestSchema, input).message,
    ]);
  }

  cancelRun(orgId: string, runId: string, idempotencyKey: string) {
    return this.#order(orgId, runId, 'cancel_agent', idempotencyKey, () => []);
  }

  async #order(
    orgId: string,
    runId: string,
    kind: OrderKind,
    idempotencyKey: string,
    content: () => string[],
  ) {
    const run = await this.#change(() => {
      this.#authorize(orgId, 'member');
      const key = valid(IdempotencyKeySchema, idempotencyKey);
      const same = JSON.stringify([runId, kind, ...content()]);
      const stored = this.#storedRun(runId);
      const host = this.#host(stored.hostId);
      if (host.ownerUserId !== this.#me().userId) throw new ApiError('forbidden');
      const before = this.#requests.get(key);
      if (before) {
        if (before.same !== same) throw new ApiError('idempotency_key_reused');
        return this.#run(stored);
      }
      if (!takesOrders(stored)) throw new ApiError('invalid_transition');
      const obstacle = orderObstacle(kind, this.#run(stored), host);
      if (obstacle === 'offline') throw new ApiError('host_offline');
      // The API cannot tell the last one: there, the connector rejects it.
      if (obstacle !== null) throw new ApiError('unsupported_capability');
      const { userId, displayName } = this.#me();
      stored.commands.unshift({
        id: crypto.randomUUID(),
        kind,
        state: 'queued',
        requestedBy: { userId, displayName },
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + COMMAND_TTL_SECONDS * 1_000).toISOString(),
      });
      this.#requests.set(key, { runId, same });
      return this.#run(stored);
    });
    return answer(RunResponseSchema, { run });
  }

  /** What a connector would do meanwhile. There are no events here: it is seen on reading again. */
  #carryOut(run: DemoRun) {
    const launch = launchOf(run)!;
    const age = Date.now() - Date.parse(run.createdAt);
    if (run.state === 'QUEUED' && age > LAUNCH_MS) {
      run.state = 'STARTING';
      launch.state = 'succeeded';
    }
    if (run.state === 'STARTING' && age > DISCOVERY_MS) {
      const { hostId, taskId, agentType, repositoryRef } = run;
      const linked = this.#data.sessions.some((session) => session.taskId === taskId);
      const now = new Date().toISOString();
      const session: DemoSession = {
        id: crypto.randomUUID(),
        hostId,
        taskId: linked ? null : taskId,
        kind: 'chat',
        agentType,
        state: 'working',
        observedAt: now,
        listed: true,
        repositoryRef,
      };
      this.#data.sessions.push(session);
      Object.assign(run, { state: 'RUNNING', sessionId: session.id, startedAt: now });
    }
    const session = this.#data.sessions.find(({ id }) => id === run.sessionId);
    for (const command of [...run.commands].reverse()) {
      if (command.kind === 'launch_agent' || command.state !== 'queued') continue;
      command.state = 'succeeded';
      if (!session) continue;
      session.state = command.kind === 'send_message' ? 'working' : 'done';
      if (command.kind === 'cancel_agent') session.lastTurnOutcome = 'cancelled';
    }
  }

  async attachRunSession(orgId: string, runId: string, input: unknown) {
    const run = await this.#change(() => {
      this.#authorize(orgId, 'member');
      const { sessionId } = valid(AttachRunSessionRequestSchema, input);
      const stored = this.#storedRun(runId);
      const { host } = this.#run(stored);
      if (host.ownerUserId !== this.#me().userId) throw new ApiError('forbidden');
      if (stored.sessionId === sessionId) return this.#run(stored);
      const session = this.#storedSession(sessionId);
      if (!session.listed || session.hostId !== stored.hostId) throw new ApiError('not_found');
      const launch = launchOf(stored)?.state;
      if (
        stored.sessionId !== null ||
        !['STARTING', 'UNKNOWN'].includes(stored.state) ||
        (launch !== 'succeeded' && launch !== 'unknown')
      ) {
        throw new ApiError('invalid_transition');
      }
      const { taskId } = stored;
      if (
        (session.taskId !== null && session.taskId !== taskId) ||
        this.#data.sessions.some((other) => other.taskId === taskId && other.id !== sessionId)
      ) {
        throw new ApiError('already_linked');
      }
      session.taskId = taskId;
      stored.sessionId = sessionId;
      stored.state = 'RUNNING';
      stored.startedAt = new Date().toISOString();
      return this.#run(stored);
    });
    return answer(RunResponseSchema, { run });
  }

  async closeRun(orgId: string, runId: string, input: unknown) {
    const run = await this.#change(() => {
      this.#authorize(orgId, 'member');
      const { outcome } = valid(CloseRunRequestSchema, input);
      const stored = this.#storedRun(runId);
      const { state } = stored;
      const same = state === outcome || (state === 'EXPIRED' && outcome === 'CANCELLED');
      if (same) return this.#run(stored);
      if (!closeOutcomes(stored).includes(outcome)) throw new ApiError('invalid_transition');
      if (state === 'QUEUED') launchOf(stored)!.state = 'expired';
      return this.#run(finish(stored, outcome));
    });
    return answer(RunResponseSchema, { run });
  }

  listSessions(orgId: string, input: unknown, signal?: AbortSignal) {
    return this.#read(signal, SessionListResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      const { projectId, hostId } = valid(SessionListQuerySchema, input);
      if (projectId) this.#project(projectId);
      if (hostId && !this.#data.hosts.some(({ id }) => id === hostId)) {
        throw new ApiError('not_found');
      }
      const first = ({ state }: AgentSession) =>
        state === 'waiting_input' || state === 'working' ? 0 : 1;
      const now = new Date().toISOString();
      const sessions = this.#data.sessions
        .map((session) => this.#session(session, now))
        .filter(({ host, listed, task }) =>
          projectId
            ? task?.projectId === projectId && !this.#task(task.id).archivedAt
            : host.status !== 'revoked' &&
              (listed || task !== null) &&
              (!hostId || host.id === hostId),
        )
        .sort(
          (a, b) =>
            first(a) - first(b) ||
            b.observedAt.localeCompare(a.observedAt) ||
            a.id.localeCompare(b.id),
        );
      return { sessions, truncated: false };
    });
  }

  linkSession(orgId: string, taskId: string, sessionId: string) {
    return this.#change(() => {
      this.#authorize(orgId, 'member');
      const task = this.#task(taskId);
      const session = this.#storedSession(sessionId);
      const { host, listed } = this.#session(session);
      if (host.ownerUserId !== this.#data.members[0]!.userId) throw new ApiError('forbidden');
      if (session.taskId === taskId) return;
      if (host.status === 'revoked' || !listed) throw new ApiError('not_found');
      if (task.archivedAt || this.#project(task.projectId).project.archivedAt) {
        throw new ApiError('resource_archived');
      }
      if (session.taskId || this.#data.sessions.some((other) => other.taskId === taskId)) {
        throw new ApiError('already_linked');
      }
      session.taskId = taskId;
    });
  }

  unlinkSession(orgId: string, taskId: string, sessionId: string) {
    return this.#change(() => {
      this.#authorize(orgId, 'member');
      this.#task(taskId);
      const session = this.#storedSession(sessionId);
      if (session.taskId === taskId) session.taskId = null;
    });
  }

  openEvents = () => null;

  // The demo is about the board. The rest is only in the API, and the page says so.
  register = notSimulated;
  signIn = notSimulated;
  signOut = notSimulated;
  changePassword = notSimulated;
  revokeSessions = notSimulated;
  resetPassword = notSimulated;
  previewInvitation = notSimulated;
  acceptInvitation = notSimulated;
  updateMember = notSimulated;
  removeMember = notSimulated;
  createInvitation = notSimulated;
  revokeInvitation = notSimulated;
  createProject = notSimulated;
  updateProject = notSimulated;
  createColumn = notSimulated;
  renameColumn = notSimulated;
  reorderColumns = notSimulated;
  deleteColumn = notSimulated;

  listOrganizations(signal?: AbortSignal) {
    return this.#read(signal, OrganizationListResponseSchema, () => ({
      organizations:
        this.scenario === 'no-organizations'
          ? []
          : [{ ...this.#data.organization, role: this.#role() }],
    }));
  }

  listProjects(orgId: string, signal?: AbortSignal) {
    return this.#read(signal, ProjectListResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      return { projects: this.#data.projects.map(({ project }) => project) };
    });
  }

  listMembers(orgId: string, signal?: AbortSignal) {
    return this.#read(signal, MemberListResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      return { members: this.#data.members };
    });
  }

  getBoard(orgId: string, projectId: string, signal?: AbortSignal) {
    return this.#read(signal, BoardSnapshotSchema, () => {
      this.#authorize(orgId, 'viewer');
      const { project, columns } = this.#project(projectId);
      const tasks = columns.flatMap(({ id }) => this.#cards(id));
      return {
        cursor: String(this.#cursor),
        project,
        columns,
        tasks: tasks.map((task) => TaskCardSchema.parse(task)),
      };
    });
  }

  getTask(orgId: string, taskId: string, signal?: AbortSignal) {
    return this.#read(signal, TaskResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      return { task: this.#task(taskId) };
    });
  }

  listRepositories(orgId: string, projectId: string, signal?: AbortSignal) {
    return this.#read(signal, RepositoryListResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      this.#project(projectId);
      return {
        repositories: this.#data.repositories
          .filter((one) => one.projectId === projectId)
          .sort((a, b) => a.canonicalRemote.localeCompare(b.canonicalRemote)),
      };
    });
  }

  async createRepository(orgId: string, projectId: string, input: unknown) {
    const repository = await this.#change(() => {
      this.#authorize(orgId, 'member');
      const { canonicalRemote } = valid(CreateRepositoryRequestSchema, input);
      if (!canonicalRemote.startsWith(`${DEMO_GIT_HOST}/`)) throw new ApiError('validation_failed');
      if (this.#project(projectId).project.archivedAt) throw new ApiError('resource_archived');
      const present = this.#data.repositories.filter((one) => one.projectId === projectId);
      const same = present.find((one) => one.canonicalRemote === canonicalRemote);
      if (same) return same;
      if (present.length >= LIMITS.repositoriesPerProject) throw new ApiError('limit_reached');
      const added = { id: crypto.randomUUID(), projectId, canonicalRemote };
      this.#data.repositories.push(added);
      return added;
    });
    return answer(RepositoryResponseSchema, { repository });
  }

  deleteRepository(orgId: string, projectId: string, repositoryId: string) {
    return this.#change(() => {
      this.#authorize(orgId, 'member');
      this.#repository(projectId, repositoryId);
      if (this.#data.references.some((one) => one.repositoryId === repositoryId)) {
        throw new ApiError('repository_in_use');
      }
      this.#data.repositories = this.#data.repositories.filter(({ id }) => id !== repositoryId);
    });
  }

  /** Nothing listens there, and it says so. */
  getRepositoryWebhook(orgId: string, projectId: string, repositoryId: string) {
    return this.#read(undefined, RepositoryWebhookResponseSchema, () => {
      this.#authorize(orgId, 'member');
      const { id } = this.#repository(projectId, repositoryId);
      return {
        webhook: {
          url: `https://crewboard.example/api/v1/webhooks/github/${id}`,
          secret: 'simulado-no-es-un-secreto-de-verdad',
        },
      };
    });
  }

  getTaskReview(orgId: string, taskId: string, signal?: AbortSignal) {
    return this.#read(signal, TaskReviewResponseSchema, () => {
      this.#authorize(orgId, 'viewer');
      return this.#review(this.#task(taskId).id);
    });
  }

  async createTaskReference(orgId: string, taskId: string, input: unknown) {
    const review = await this.#change(() => {
      this.#authorize(orgId, 'member');
      const body = valid(CreateTaskReferenceRequestSchema, input);
      const task = this.#task(taskId);
      if (task.archivedAt || this.#project(task.projectId).project.archivedAt) {
        throw new ApiError('resource_archived');
      }
      const common = { id: crypto.randomUUID(), taskId, createdAt: new Date().toISOString() };
      let added: DemoReference;
      if (body.kind === 'pull_request') {
        const { canonicalRemote, number } = parsePullRequestUrl(body.url)!;
        const repository = this.#data.repositories.find(
          (one) => one.projectId === task.projectId && one.canonicalRemote === canonicalRemote,
        );
        if (!repository) throw new ApiError('repository_not_in_project');
        const { kind } = body;
        added = { ...common, kind, repositoryId: repository.id, number, reported: null };
      } else {
        const { id: repositoryId } = this.#repository(task.projectId, body.repositoryId);
        added =
          body.kind === 'branch'
            ? { ...common, repositoryId, kind: body.kind, branch: body.branch }
            : { ...common, repositoryId, kind: body.kind, commitSha: body.commitSha };
      }
      const present = this.#data.references.filter((one) => one.taskId === taskId);
      const url = this.#reference(added).url;
      if (!present.some((one) => this.#reference(one).url === url)) {
        if (present.length >= LIMITS.referencesPerTask) throw new ApiError('limit_reached');
        this.#data.references.push(added);
      }
      return this.#review(taskId);
    });
    return answer(TaskReviewResponseSchema, review);
  }

  deleteTaskReference(orgId: string, taskId: string, referenceId: string) {
    return this.#change(() => {
      this.#authorize(orgId, 'member');
      const found = this.#data.references.find((one) => one.id === referenceId);
      if (found?.taskId !== taskId) throw new ApiError('not_found');
      this.#data.references = this.#data.references.filter((one) => one !== found);
    });
  }

  #repository(projectId: string, repositoryId: string) {
    const found = this.#data.repositories.find(({ id }) => id === repositoryId);
    if (found?.projectId !== projectId) throw new ApiError('not_found');
    return found;
  }

  #reference({ taskId, ...reference }: DemoReference) {
    void taskId;
    const { canonicalRemote } = this.#data.repositories.find(
      ({ id }) => id === reference.repositoryId,
    )!;
    return { ...reference, canonicalRemote, url: taskReferenceUrl(canonicalRemote, reference) };
  }

  #review(taskId: string) {
    return {
      references: this.#data.references
        .filter((one) => one.taskId === taskId)
        .map((one) => this.#reference(one)),
      lastDecision: this.#data.decisions[taskId] ?? null,
    };
  }

  createTask(orgId: string, projectId: string, input: unknown) {
    return this.#write(null, () => {
      this.#authorize(orgId, 'member');
      const body = valid(CreateTaskRequestSchema, input);
      const { project, columns } = this.#project(projectId);
      const column = body.columnId
        ? this.#column(columns, body.columnId)
        : columns.find(({ kind }) => kind === 'Todo');
      if (project.archivedAt) throw new ApiError('resource_archived');
      const cards = columns.flatMap(({ id }) => this.#cards(id));
      if (cards.length >= LIMITS.tasksPerBoard) throw new ApiError('limit_reached');
      if (column?.kind !== 'Todo') throw new ApiError('invalid_transition');
      this.#checkAssignee(body.assigneeUserId);
      const now = new Date().toISOString();
      const task: Task = {
        id: crypto.randomUUID(),
        projectId,
        columnId: column.id,
        title: body.title,
        description: body.description,
        priority: body.priority,
        assigneeUserId: body.assigneeUserId,
        version: 1,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      };
      this.#data.tasks.push(task);
      return task;
    });
  }

  updateTask(orgId: string, taskId: string, input: unknown) {
    return this.#write(taskId, () => {
      this.#authorize(orgId, 'member');
      const { expectedVersion, schemaVersion, archived, ...body } = valid(
        UpdateTaskRequestSchema,
        input,
      );
      void schemaVersion;
      const task = this.#writable(taskId, expectedVersion);
      // Not offered by the page yet. Failing is better than pretending.
      if (archived !== undefined) throw new ApiError('validation_failed');
      if (body.assigneeUserId !== undefined) this.#checkAssignee(body.assigneeUserId);
      const changes = Object.entries(body).filter(
        ([key, value]) => value !== undefined && value !== task[key as keyof Task],
      );
      if (changes.length > 0) touch(Object.assign(task, Object.fromEntries(changes)));
      return task;
    });
  }

  moveTask(orgId: string, taskId: string, input: unknown) {
    return this.#write(taskId, () => {
      this.#authorize(orgId, 'member');
      const body = valid(MoveTaskRequestSchema, input);
      const { columns } = this.#project(this.#task(taskId).projectId);
      const target = this.#column(columns, body.columnId);
      const task = this.#writable(taskId, body.expectedVersion);
      const source = this.#column(columns, task.columnId);
      if (source.kind !== target.kind && !canTransitionTask(source.kind, target.kind)) {
        throw new ApiError('invalid_transition');
      }
      const others = this.#cards(target.id).filter(({ id }) => id !== taskId);
      const index = body.previousTaskId
        ? others.findIndex(({ id }) => id === body.previousTaskId) + 1
        : 0;
      if (
        (body.previousTaskId !== null && index === 0) ||
        (others[index]?.id ?? null) !== body.nextTaskId
      ) {
        throw new ApiError('stale_neighbors');
      }
      const { tasks } = this.#data;
      tasks.splice(tasks.indexOf(task), 1);
      const next = others[index];
      tasks.splice(next ? tasks.indexOf(next) : tasks.length, 0, task);
      if (source.kind === 'InReview' && (target.kind === 'Done' || target.kind === 'InProgress')) {
        const { userId, displayName } = this.#me();
        this.#data.decisions[taskId] = {
          decision: target.kind === 'Done' ? 'accepted' : 'changes_requested',
          reviewer: { userId, displayName },
          decidedAt: new Date().toISOString(),
        };
      }
      task.columnId = target.id;
      return touch(task);
    });
  }

  /** What another person would do in another browser. */
  changeAsSomeoneElse(taskId: string) {
    const task = this.#task(taskId);
    task.title = `${task.title} (revisado)`.slice(0, LIMITS.taskTitle);
    touch(task);
    this.#cursor++;
  }

  async #read<T>(signal: AbortSignal | undefined, schema: Schema<T>, body: () => object) {
    await this.#travel();
    signal?.throwIfAborted();
    return answer(schema, body());
  }

  async #write(taskId: string | null, change: () => Task) {
    const task = await this.#change(() => {
      if (this.scenario === 'collision' && taskId !== null) {
        this.#spendScenario();
        this.changeAsSomeoneElse(taskId);
      }
      return change();
    });
    return answer(TaskResponseSchema, { task });
  }

  async #change<T>(change: () => T): Promise<T> {
    await this.#travel();
    const result = change();
    this.#cursor++;
    if (this.scenario === 'lost') {
      this.#spendScenario();
      throw new NoResponseError();
    }
    return result;
  }

  async #travel() {
    const ms = this.scenario === 'slow' ? 2_500 : this.#latencyMs;
    await new Promise((resolve) => setTimeout(resolve, ms));
    if (this.scenario === 'offline') throw new NoResponseError();
    if (this.scenario === 'failing') throw new ApiError('unavailable', 'demo-request');
    if (this.scenario === 'signed-out') throw new ApiError('unauthenticated');
  }

  #spendScenario() {
    this.scenario = 'normal';
    this.onScenarioSpent();
  }

  #role(): MemberRole {
    return this.scenario === 'viewer' ? 'viewer' : this.#data.organization.role;
  }

  #authorize(orgId: string, minimum: 'viewer' | 'member') {
    if (this.scenario === 'no-organizations' || orgId !== this.#data.organization.id) {
      throw new ApiError('not_found');
    }
    if (minimum === 'member' && this.#role() === 'viewer') throw new ApiError('forbidden');
  }

  #me() {
    return this.#data.members[0]!;
  }

  #host(hostId: string): Host {
    const host = this.#data.hosts.find(({ id }) => id === hostId);
    if (!host) throw new ApiError('not_found');
    return host;
  }

  #storedRun(runId: string): DemoRun {
    const run = this.#data.runs.find(({ id }) => id === runId);
    if (!run) throw new ApiError('not_found');
    return run;
  }

  #run({ hostId, ...run }: DemoRun): RunDetail {
    const { id, label, ownerUserId, status, lastSeenAt } = [
      ...this.#data.hosts,
      ...this.#revokedHosts,
    ].find((host) => host.id === hostId)!;
    return {
      ...run,
      host: { id, label, ownerUserId, status, lastSeenAt },
      adapter: { type: 'mock', simulated: true },
    };
  }

  #project(projectId: string): DemoProject {
    const found = this.#data.projects.find(({ project }) => project.id === projectId);
    if (!found) throw new ApiError('not_found');
    return found;
  }

  #column(columns: BoardColumn[], columnId: string): BoardColumn {
    const column = columns.find(({ id }) => id === columnId);
    if (!column) throw new ApiError('not_found');
    return column;
  }

  #task(taskId: string): Task {
    const task = this.#data.tasks.find(({ id }) => id === taskId);
    if (!task) throw new ApiError('not_found');
    return task;
  }

  #storedSession(sessionId: string): DemoSession {
    const session = this.#data.sessions.find(({ id }) => id === sessionId);
    if (!session) throw new ApiError('not_found');
    return session;
  }

  /** As the API joins it with its host and its task. A host online has just been read. */
  #session(
    { hostId, taskId, ...session }: DemoSession,
    now = new Date().toISOString(),
  ): AgentSession {
    const host = [...this.#data.hosts, ...this.#revokedHosts].find(({ id }) => id === hostId)!;
    const [adapter] = host.adapters;
    const online = host.status === 'online';
    const task = taskId === null ? null : this.#task(taskId);
    return {
      ...session,
      observedAt: online && session.listed ? now : session.observedAt,
      host: {
        id: host.id,
        label: host.label,
        ownerUserId: host.ownerUserId,
        status: host.status,
        lastSeenAt: online ? now : host.lastSeenAt,
      },
      adapter: {
        type: adapter?.adapterType ?? 'mock',
        simulated: true,
        available: adapter?.availability.available ?? false,
      },
      task: task && { id: task.id, projectId: task.projectId, title: task.title },
    };
  }

  #writable(taskId: string, expectedVersion: number): Task {
    const task = this.#task(taskId);
    if (task.archivedAt || this.#project(task.projectId).project.archivedAt) {
      throw new ApiError('resource_archived');
    }
    if (task.version !== expectedVersion) throw new ApiError('version_conflict');
    return task;
  }

  #checkAssignee(userId: string | null) {
    if (userId !== null && !this.#data.members.some((member) => member.userId === userId)) {
      throw new ApiError('assignee_not_member');
    }
  }

  #cards(columnId: string): Task[] {
    return this.#data.tasks.filter((task) => task.columnId === columnId && !task.archivedAt);
  }
}

function finish(run: DemoRun, state: RunState): DemoRun {
  run.state = state;
  run.finishedAt = new Date().toISOString();
  return run;
}

function touch(task: Task): Task {
  task.version++;
  task.updatedAt = new Date().toISOString();
  return task;
}

function valid<T>(schema: Schema<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError('validation_failed');
  return result.data;
}

/** Copied, so that nobody holds a reference to the stored object. */
function answer<T>(schema: Schema<T>, body: object): T {
  const result = schema.safeParse(structuredClone({ schemaVersion: PROTOCOL_VERSION, ...body }));
  if (!result.success) throw new Error('The simulated API broke the contract');
  return result.data;
}
