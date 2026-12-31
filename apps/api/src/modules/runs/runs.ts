import {
  ACTIVE_RUN_STATES,
  agentSessions,
  commands,
  hostAdapters,
  hostControlGrants,
  hosts,
  PENDING_COMMAND_STATES,
  runs,
  tasks,
  users,
} from '@crewboard/database';
import {
  type AttachRunSessionRequest,
  CAPABILITY_OF,
  type CloseRunRequest,
  COMMAND_TTL_SECONDS,
  type CommandKind,
  type CreateRunRequest,
  isTerminalRunState,
  LIMITS,
  type Run,
  type RunCommand,
  type RunDetail,
  type RunListQuery,
} from '@crewboard/protocol';
import { and, count, desc, eq, inArray, isNull, max, type SQL, sql } from 'drizzle-orm';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, type AuditAction, recordAudit, recordEvents } from '../events/record.js';
import { hostRef, isOnline, toHostRef } from '../hosts/hosts.js';
import { lockActor } from '../organizations/locks.js';
import { isAtLeast } from '../organizations/roles.js';
import { assertProjectExists } from '../sessions/sessions.js';
import { findTask, lockTask } from '../tasks/tasks.js';
import { findPlace, isInUse, linkToTask } from './following.js';
import { changeRun, commandEvent, expireNotStarted } from './states.js';

type RunRow = typeof runs.$inferSelect;
type CommandRow = typeof commands.$inferSelect;

/** Who asks, and for which resource. */
export interface Ask {
  orgId: string;
  actorId: string;
}

const isRun = (orgId: string, runId: string) => and(eq(runs.orgId, orgId), eq(runs.id, runId));

/** Newest first. */
async function readRuns(
  db: Queryable,
  offlineAfterSeconds: number,
  which: SQL | undefined,
  limit: number,
): Promise<Run[]> {
  const rows = await db
    .select({
      run: runs,
      host: hostRef,
      online: isOnline(offlineAfterSeconds),
      simulated: hostAdapters.simulated,
      displayName: users.displayName,
    })
    .from(runs)
    .innerJoin(tasks, and(eq(tasks.orgId, runs.orgId), eq(tasks.id, runs.taskId)))
    .innerJoin(hosts, and(eq(hosts.orgId, runs.orgId), eq(hosts.id, runs.hostId)))
    .innerJoin(
      hostAdapters,
      and(
        eq(hostAdapters.orgId, runs.orgId),
        eq(hostAdapters.hostId, runs.hostId),
        eq(hostAdapters.adapterType, runs.adapterType),
      ),
    )
    .innerJoin(users, eq(users.id, runs.requestedBy))
    .where(which)
    .orderBy(desc(runs.createdAt), desc(runs.attempt), desc(runs.id))
    .limit(limit);
  return rows.map(({ run, host, online, simulated, displayName }) => ({
    id: run.id,
    taskId: run.taskId,
    attempt: run.attempt,
    state: run.state,
    host: toHostRef(host, online),
    adapter: { type: run.adapterType, simulated },
    repositoryRef: run.repositoryRef,
    agentType: run.agentType,
    requestedBy: { userId: run.requestedBy, displayName },
    sessionId: run.agentSessionId,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
  }));
}

/** Without what was written to the agent. */
async function readCommands(db: Queryable, orgId: string, runId: string): Promise<RunCommand[]> {
  const read = (which?: SQL) =>
    db
      .select({
        id: commands.id,
        kind: commands.kind,
        state: commands.state,
        reason: sql<string | null>`${commands.result} ->> 'reason'`,
        userId: users.id,
        displayName: users.displayName,
        createdAt: commands.createdAt,
        expiresAt: commands.expiresAt,
      })
      .from(commands)
      .innerJoin(users, eq(users.id, commands.requestedBy))
      .where(and(eq(commands.orgId, orgId), eq(commands.runId, runId), which))
      .orderBy(desc(commands.createdAt), desc(commands.id))
      .limit(LIMITS.commandsPerRun);
  let rows = await read();
  if (!rows.some(({ kind }) => kind === 'launch_agent')) {
    const launch = await read(eq(commands.kind, 'launch_agent'));
    rows = [...rows.slice(0, LIMITS.commandsPerRun - launch.length), ...launch];
  }
  return rows.map(({ id, kind, state, reason, userId, displayName, createdAt, expiresAt }) => ({
    id,
    kind,
    state,
    ...(reason !== null && { reason: reason as NonNullable<RunCommand['reason']> }),
    requestedBy: { userId, displayName },
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  }));
}

export type RunService = ReturnType<typeof createRunService>;

/** What people do with runs (ADR-008). What a connector does is in `queue.ts`. */
export function createRunService(db: Db, offlineAfterSeconds: number) {
  /** Also a revoked one, except for asking it for something. */
  async function lockHost(tx: Tx, orgId: string, hostId: string) {
    const [host] = await tx
      .select({ host: hosts, online: isOnline(offlineAfterSeconds) })
      .from(hosts)
      .where(and(eq(hosts.orgId, orgId), eq(hosts.id, hostId)))
      .for('no key update');
    if (!host) throw new ApiError('not_found');
    return { ...host.host, online: host.online };
  }
  type Host = Awaited<ReturnType<typeof lockHost>>;

  /** The run with everything that comes before it in the lock order. */
  async function lockRun(tx: Tx, { orgId, actorId }: Ask, runId: string) {
    const roles = await lockActor(tx, orgId, actorId, 'member');
    // Neither its task nor its host ever change.
    const [found] = await tx
      .select({ taskId: runs.taskId, hostId: runs.hostId })
      .from(runs)
      .where(isRun(orgId, runId));
    if (!found) throw new ApiError('not_found');
    await lockTask(tx, orgId, actorId, found.taskId);
    const host = await lockHost(tx, orgId, found.hostId);
    const [run] = await tx.select().from(runs).where(isRun(orgId, runId)).for('no key update');
    const [launch] = await tx
      .select()
      .from(commands)
      .where(
        and(
          eq(commands.orgId, orgId),
          eq(commands.runId, runId),
          eq(commands.kind, 'launch_agent'),
        ),
      );
    if (!run || !launch) throw new Error('A run lacks its launch');
    return { role: roles.get(actorId), host, run, launch };
  }

  /** Only the owner of the host, or whoever they allowed. An admin is nobody special here. */
  async function assertAllowed(
    tx: Tx,
    { orgId, actorId }: Ask,
    host: Host,
    kind: CommandKind,
    repositoryRef: string,
  ): Promise<void> {
    if (host.revokedAt) throw new ApiError('not_found');
    if (host.ownerUserId === actorId) return;
    const [grant] = await tx
      .select({ allowed: hostControlGrants.allowed })
      .from(hostControlGrants)
      .where(
        and(
          eq(hostControlGrants.orgId, orgId),
          eq(hostControlGrants.hostId, host.id),
          eq(hostControlGrants.userId, actorId),
          eq(hostControlGrants.repositoryRef, repositoryRef),
        ),
      );
    if (!grant?.allowed.includes(kind)) throw new ApiError('forbidden');
  }

  /** The command that already has this key, if it was the same request of the same person. */
  async function findRepeated(
    tx: Tx,
    { orgId, actorId }: Ask,
    host: Host,
    key: string,
    isSame: (command: CommandRow, run: RunRow) => boolean,
  ): Promise<string | undefined> {
    const [used] = await tx
      .select({ command: commands, run: runs })
      .from(commands)
      .innerJoin(runs, and(eq(runs.orgId, commands.orgId), eq(runs.id, commands.runId)))
      .where(
        and(
          eq(commands.orgId, orgId),
          eq(commands.hostId, host.id),
          eq(commands.idempotencyKey, key),
        ),
      );
    if (!used) return undefined;
    if (used.command.requestedBy !== actorId || !isSame(used.command, used.run)) {
      throw new ApiError('idempotency_key_reused');
    }
    return used.run.id;
  }

  /** What the host said that it accepts. It is not the last word: the connector checks it again. */
  async function assertHostAccepts(
    tx: Tx,
    host: Host,
    kind: CommandKind,
    target: Pick<RunRow, 'adapterType' | 'repositoryRef' | 'agentType'>,
  ): Promise<void> {
    if (!host.online) throw new ApiError('host_offline');
    const [adapter] = await tx
      .select({ available: hostAdapters.available, capabilities: hostAdapters.capabilities })
      .from(hostAdapters)
      .where(
        and(
          eq(hostAdapters.orgId, host.orgId),
          eq(hostAdapters.hostId, host.id),
          eq(hostAdapters.adapterType, target.adapterType),
        ),
      );
    const policy = host.control.find((c) => c.repositoryRef === target.repositoryRef);
    const accepts =
      host.mode === 'control' &&
      adapter?.available &&
      adapter.capabilities?.[CAPABILITY_OF[kind]] &&
      policy?.allowed.includes(kind) &&
      (kind !== 'launch_agent' || policy.agentTypes.includes(target.agentType));
    if (!accepts) throw new ApiError('unsupported_capability');

    const [pending] = await tx
      .select({ total: count() })
      .from(commands)
      .where(
        and(
          eq(commands.orgId, host.orgId),
          eq(commands.hostId, host.id),
          inArray(commands.state, [...PENDING_COMMAND_STATES]),
        ),
      );
    if ((pending?.total ?? 0) >= LIMITS.pendingCommandsPerHost) {
      throw new ApiError('limit_reached');
    }
  }

  async function addCommand(
    tx: Tx,
    { orgId, actorId }: Ask,
    run: RunRow,
    key: string,
    kind: CommandKind,
    payload: Record<string, unknown>,
  ) {
    const [command] = await tx
      .insert(commands)
      .values({
        orgId,
        hostId: run.hostId,
        runId: run.id,
        requestedBy: actorId,
        kind,
        payload: { runId: run.id, adapterType: run.adapterType, ...payload },
        idempotencyKey: key,
        expiresAt: sql`now() + make_interval(secs => ${COMMAND_TTL_SECONDS})`,
      })
      .returning({ id: commands.id });
    if (!command) throw new Error('The command was not inserted');
    return commandEvent(command.id, run.id, 'queued');
  }

  const detailOf = async (orgId: string, runId: string): Promise<RunDetail> =>
    db.transaction(
      async (tx) => {
        const [run] = await readRuns(tx, offlineAfterSeconds, isRun(orgId, runId), 1);
        if (!run) throw new ApiError('not_found');
        return { ...run, commands: await readCommands(tx, orgId, runId) };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

  /** A message or a cancellation. The host has to know which session it is for. */
  async function order(
    ask: Ask,
    runId: string,
    key: string,
    kind: 'send_message' | 'cancel_agent',
    action: AuditAction,
    content: { message?: string },
  ): Promise<RunDetail> {
    const { orgId, actorId } = ask;
    await inTransaction(db, async (tx) => {
      const { host, run } = await lockRun(tx, ask, runId);
      await assertAllowed(tx, ask, host, kind, run.repositoryRef);
      const repeated = await findRepeated(
        tx,
        ask,
        host,
        key,
        (command, its) =>
          its.id === run.id &&
          command.kind === kind &&
          command.payload['message'] === content.message,
      );
      if (repeated) return;
      if (run.state !== 'RUNNING' && run.state !== 'WAITING_INPUT') {
        throw new ApiError('invalid_transition');
      }
      await assertHostAccepts(tx, host, kind, run);
      const [session] =
        run.agentSessionId === null
          ? []
          : await tx
              .select({ externalSessionId: agentSessions.externalSessionId })
              .from(agentSessions)
              .where(and(eq(agentSessions.orgId, orgId), eq(agentSessions.id, run.agentSessionId)));
      if (!session) throw new Error('A run in progress lacks its session');
      const queued = await addCommand(tx, ask, run, key, kind, { ...session, ...content });
      const actor: Actor = { kind: 'user', id: actorId };
      await recordAudit(tx, orgId, actor, [{ action, subjectId: run.id }]);
      await recordEvents(tx, orgId, actor, [queued]);
    });
    return detailOf(orgId, runId);
  }

  return {
    async list(orgId: string, { projectId, taskId }: RunListQuery): Promise<Run[]> {
      return db.transaction(
        async (tx) => {
          if (projectId !== undefined) await assertProjectExists(tx, orgId, projectId);
          if (taskId !== undefined) await findTask(tx, orgId, taskId);
          const isAsked =
            projectId !== undefined
              ? and(
                  eq(tasks.projectId, projectId),
                  isNull(tasks.archivedAt),
                  inArray(runs.state, [...ACTIVE_RUN_STATES]),
                )
              : eq(runs.taskId, taskId ?? '');
          return readRuns(
            tx,
            offlineAfterSeconds,
            and(eq(runs.orgId, orgId), isAsked),
            projectId !== undefined ? LIMITS.tasksPerBoard : LIMITS.runsPerTask,
          );
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },

    get: detailOf,

    /** Asks for an agent. Trying again is another run, never another launch of the same one. */
    async create(
      ask: Ask,
      taskId: string,
      key: string,
      { hostId, expectedVersion, adapterType, repositoryRef, agentType }: CreateRunRequest,
    ): Promise<RunDetail> {
      const { orgId, actorId } = ask;
      const target = { adapterType, repositoryRef, agentType };
      const runId = await inTransaction(db, async (tx) => {
        const task = await lockTask(tx, orgId, actorId, taskId);
        const host = await lockHost(tx, orgId, hostId.toLowerCase());
        await assertAllowed(tx, ask, host, 'launch_agent', repositoryRef);
        const repeated = await findRepeated(
          tx,
          ask,
          host,
          key,
          (command, run) =>
            command.kind === 'launch_agent' &&
            run.taskId === task.id &&
            run.adapterType === adapterType &&
            run.repositoryRef === repositoryRef &&
            run.agentType === agentType,
        );
        if (repeated) return repeated;
        if (task.isArchived) throw new ApiError('resource_archived');
        if (task.version !== expectedVersion) throw new ApiError('version_conflict');
        const isOfTask = and(eq(runs.orgId, orgId), eq(runs.taskId, task.id));
        const [active] = await tx
          .select({ id: runs.id })
          .from(runs)
          .where(and(isOfTask, inArray(runs.state, [...ACTIVE_RUN_STATES])));
        if (active) throw new ApiError('active_run_exists');
        await assertHostAccepts(tx, host, 'launch_agent', target);

        const [last] = await tx
          .select({ attempt: max(runs.attempt) })
          .from(runs)
          .where(isOfTask);
        const [run] = await tx
          .insert(runs)
          .values({
            orgId,
            taskId: task.id,
            hostId: host.id,
            ...target,
            requestedBy: actorId,
            attempt: (last?.attempt ?? 0) + 1,
          })
          .returning();
        if (!run) throw new Error('The run was not inserted');
        const queued = await addCommand(tx, ask, run, key, 'launch_agent', {
          repositoryRef,
          agentType,
          taskTitle: task.title,
          taskInstructions: task.description,
        });
        const actor: Actor = { kind: 'user', id: actorId };
        await recordAudit(tx, orgId, actor, [{ action: 'run.requested', subjectId: run.id }]);
        await recordEvents(tx, orgId, actor, [
          {
            type: 'run.state.changed',
            resourceId: run.id,
            payload: { taskId: task.id, state: run.state },
          },
          queued,
        ]);
        return run.id;
      });
      return detailOf(orgId, runId);
    },

    sendMessage: (ask: Ask, runId: string, key: string, message: string) =>
      order(ask, runId, key, 'send_message', 'run.message_requested', { message }),

    /** It asks. What stops the agent is the runtime, and an inventory shows it. */
    cancel: (ask: Ask, runId: string, key: string) =>
      order(ask, runId, key, 'cancel_agent', 'run.cancel_requested', {}),

    /** The owner of the host says which session is the one of a run that lost track of it. */
    async attach(
      ask: Ask,
      runId: string,
      { sessionId }: Pick<AttachRunSessionRequest, 'sessionId'>,
    ): Promise<RunDetail> {
      const { orgId, actorId } = ask;
      await inTransaction(db, async (tx) => {
        const { host, run, launch } = await lockRun(tx, ask, runId);
        if (host.ownerUserId !== actorId) throw new ApiError('forbidden');
        const [session] = await tx
          .select({ id: agentSessions.id, taskId: agentSessions.taskId })
          .from(agentSessions)
          .where(
            and(
              eq(agentSessions.orgId, orgId),
              eq(agentSessions.hostId, run.hostId),
              eq(agentSessions.adapterType, run.adapterType),
              eq(agentSessions.id, sessionId.toLowerCase()),
              eq(agentSessions.listed, true),
            ),
          )
          .for('no key update');
        if (!session || host.revokedAt) throw new ApiError('not_found');
        const isFree =
          !(await isInUse(tx, run, session.id)) &&
          (await findPlace(tx, run, session)) !== undefined;
        if (!isFree) throw new ApiError('already_linked');
        if (run.agentSessionId === session.id) return;
        const isLost =
          (run.state === 'STARTING' || run.state === 'UNKNOWN') &&
          (launch.state === 'succeeded' || launch.state === 'unknown') &&
          run.agentSessionId === null;
        if (!isLost) throw new ApiError('invalid_transition');
        const changed = await changeRun(tx, run, 'RUNNING', session.id);
        const linked = await linkToTask(tx, run, session);
        if (!linked) throw new ApiError('already_linked');
        const actor: Actor = { kind: 'user', id: actorId };
        await recordAudit(tx, orgId, actor, [{ action: 'run.attached', subjectId: run.id }]);
        await recordEvents(tx, orgId, actor, [changed, ...linked]);
      });
      return detailOf(orgId, runId);
    },

    /** A person says how a run ended. The agent, if there is one, goes on. */
    async close(
      ask: Ask,
      runId: string,
      { outcome }: Pick<CloseRunRequest, 'outcome'>,
    ): Promise<RunDetail> {
      const { orgId, actorId } = ask;
      await inTransaction(db, async (tx) => {
        const { role, host, run, launch } = await lockRun(tx, ask, runId);
        const isTheirs = run.requestedBy === actorId || host.ownerUserId === actorId;
        if (!isTheirs && !(role && isAtLeast(role, 'admin'))) throw new ApiError('forbidden');
        if (isTerminalRunState(run.state)) {
          const isSame =
            run.state === outcome || (run.state === 'EXPIRED' && outcome === 'CANCELLED');
          if (!isSame) throw new ApiError('invalid_transition');
          return;
        }
        const hasStarted = run.state !== 'QUEUED' && run.state !== 'DISPATCHED';
        // In two minutes at most there will be a result, or it will be unknown.
        if (hasStarted ? launch.state === 'executing' : outcome !== 'CANCELLED') {
          throw new ApiError('invalid_transition');
        }
        // Before it starts, cancelling the launch is what ends the run.
        const events = await expireNotStarted(tx, orgId, eq(commands.runId, run.id));
        if (hasStarted) events.push(await changeRun(tx, run, outcome));
        const actor: Actor = { kind: 'user', id: actorId };
        await recordAudit(tx, orgId, actor, [{ action: 'run.closed', subjectId: run.id }]);
        await recordEvents(tx, orgId, actor, events);
      });
      return detailOf(orgId, runId);
    },
  };
}
