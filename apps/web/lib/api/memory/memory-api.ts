import {
  type AgentSession,
  type BoardColumn,
  BoardSnapshotSchema,
  canTransitionTask,
  CreatePairingCodeResponseSchema,
  CreateTaskRequestSchema,
  type Host,
  HostListResponseSchema,
  InvitationListResponseSchema,
  LIMITS,
  MemberListResponseSchema,
  type MemberRole,
  MeResponseSchema,
  MoveTaskRequestSchema,
  OrganizationListResponseSchema,
  PROTOCOL_VERSION,
  ProjectListResponseSchema,
  SessionListQuerySchema,
  SessionListResponseSchema,
  type Task,
  TaskCardSchema,
  TaskResponseSchema,
  UpdateTaskRequestSchema,
} from '@crewboard/protocol';
import type { CrewboardApi } from '../client';
import { ApiError, NoResponseError } from '../errors';
import { createDemoData, type DemoData, type DemoProject, type DemoSession } from './demo-data';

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
  /** Their sessions keep showing on the tasks they are linked to. */
  readonly #revokedHosts: (Omit<Host, 'status'> & Pick<AgentSession['host'], 'status'>)[] = [];

  constructor({ data = createDemoData(), latencyMs = 120 } = {}) {
    this.#data = structuredClone(data);
    this.#latencyMs = latencyMs;
  }

  /** The first person of the demo. */
  getMe(signal?: AbortSignal) {
    return this.#read(signal, MeResponseSchema, () => {
      const { userId, displayName, email } = this.#data.members[0]!;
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
    });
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
