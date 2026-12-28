import { z } from 'zod';

// Task, run, command, runtime and host state are different things and are stored separately.
// Values come from PROJECT.md §10 and §7.3; the database uses exactly these strings.

export const TASK_STATES = [
  'Todo',
  'Ready',
  'InProgress',
  'NeedsInput',
  'Blocked',
  'InReview',
  'Done',
] as const;

export const RUN_STATES = [
  'QUEUED',
  'DISPATCHED',
  'STARTING',
  'RUNNING',
  'WAITING_INPUT',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
  'UNKNOWN',
] as const;

export const COMMAND_STATES = [
  'queued',
  'leased',
  'acknowledged',
  'executing',
  'succeeded',
  'failed',
  'rejected',
  'unknown',
  'expired',
] as const;

export const RUNTIME_STATES = [
  'working',
  'waiting_input',
  'idle',
  'done',
  'failed',
  'unknown',
] as const;

export const HOST_STATUSES = ['online', 'offline', 'revoked'] as const;

/** PROJECT.md §13.2. */
export const MEMBER_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;

export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

export const TaskStateSchema = z.enum(TASK_STATES);
export const RunStateSchema = z.enum(RUN_STATES);
export const CommandStateSchema = z.enum(COMMAND_STATES);
export const RuntimeStateSchema = z.enum(RUNTIME_STATES);
export const HostStatusSchema = z.enum(HOST_STATUSES);

export const MemberRoleSchema = z.enum(MEMBER_ROLES);
export const TaskPrioritySchema = z.enum(TASK_PRIORITIES);

export type TaskState = z.infer<typeof TaskStateSchema>;
export type RunState = z.infer<typeof RunStateSchema>;
export type CommandState = z.infer<typeof CommandStateSchema>;
export type RuntimeState = z.infer<typeof RuntimeStateSchema>;
export type HostStatus = z.infer<typeof HostStatusSchema>;
export type MemberRole = z.infer<typeof MemberRoleSchema>;
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

/**
 * Roles each role can manage (ADR-002). Inviting, changing or removing requires that both the
 * current and the new role of the other person are in the list. Nobody can raise their own role.
 */
export const MANAGEABLE_ROLES: Readonly<Record<MemberRole, readonly MemberRole[]>> = {
  owner: ['owner', 'admin', 'member', 'viewer'],
  admin: ['admin', 'member', 'viewer'],
  member: [],
  viewer: [],
};

export const canManageRole = (actor: MemberRole, role: MemberRole): boolean =>
  MANAGEABLE_ROLES[actor].includes(role);

type Transitions<S extends string> = Readonly<Record<S, readonly S[]>>;

export const TASK_TRANSITIONS: Transitions<TaskState> = {
  Todo: ['Ready'],
  Ready: ['InProgress'],
  InProgress: ['NeedsInput', 'InReview', 'Blocked'],
  NeedsInput: ['InProgress'],
  Blocked: ['Ready'],
  InReview: ['InProgress', 'Done'],
  Done: ['Todo'],
};

/** §10.2 plus QUEUED -> EXPIRED | CANCELLED and WAITING_INPUT -> UNKNOWN (ADR-009). */
export const RUN_TRANSITIONS: Transitions<RunState> = {
  QUEUED: ['DISPATCHED', 'EXPIRED', 'CANCELLED'],
  DISPATCHED: ['STARTING', 'REJECTED', 'EXPIRED', 'UNKNOWN'],
  STARTING: ['RUNNING', 'FAILED', 'UNKNOWN'],
  RUNNING: ['WAITING_INPUT', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'],
  WAITING_INPUT: ['RUNNING', 'UNKNOWN'],
  // Only with evidence, never by timeout.
  UNKNOWN: ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
  REJECTED: [],
  EXPIRED: [],
};

/** §10.3 plus the return to `queued` when a lease ends before `executing` (ADR-009). */
export const COMMAND_TRANSITIONS: Transitions<CommandState> = {
  queued: ['leased', 'expired'],
  leased: ['acknowledged', 'rejected', 'queued', 'expired'],
  acknowledged: ['executing', 'rejected', 'queued', 'expired'],
  // The effect may have happened from here on: no way back to `queued`, no `expired`.
  executing: ['succeeded', 'failed', 'unknown'],
  // Only through a late receipt for the same lease or a human decision.
  unknown: ['succeeded', 'failed'],
  succeeded: [],
  failed: [],
  rejected: [],
  expired: [],
};

export const canTransitionTask = (from: TaskState, to: TaskState): boolean =>
  TASK_TRANSITIONS[from].includes(to);

export const canTransitionRun = (from: RunState, to: RunState): boolean =>
  RUN_TRANSITIONS[from].includes(to);

export const canTransitionCommand = (from: CommandState, to: CommandState): boolean =>
  COMMAND_TRANSITIONS[from].includes(to);

/** UNKNOWN is not terminal: it keeps blocking a new run until someone resolves it. */
export const TERMINAL_RUN_STATES = [
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
] as const satisfies readonly RunState[];

export const TERMINAL_COMMAND_STATES = [
  'succeeded',
  'failed',
  'rejected',
  'expired',
] as const satisfies readonly CommandState[];

export const isTerminalRunState = (state: RunState): boolean =>
  (TERMINAL_RUN_STATES as readonly RunState[]).includes(state);

export const isTerminalCommandState = (state: CommandState): boolean =>
  (TERMINAL_COMMAND_STATES as readonly CommandState[]).includes(state);
