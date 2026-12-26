import type { CommandState, RunState } from '@crewboard/protocol';

// Task, run, command and runtime states come from @crewboard/protocol. Every list used in
// schema.ts ends up in a CHECK or a partial index, so changing one needs a new migration.

/**
 * A task has at most one run in these states.
 * UNKNOWN belongs here: the agent may still be running, so another run must wait until a person
 * or new evidence resolves it.
 */
export const ACTIVE_RUN_STATES = [
  'QUEUED',
  'DISPATCHED',
  'STARTING',
  'RUNNING',
  'WAITING_INPUT',
  'UNKNOWN',
] as const satisfies readonly RunState[];

/** Waiting for a connector, or held by one under a lease that may end. */
export const PENDING_COMMAND_STATES = [
  'queued',
  'leased',
  'acknowledged',
  'executing',
] as const satisfies readonly CommandState[];

/** PROJECT.md §13.2. */
export const MEMBER_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;

// PROJECT.md names these two fields but not their values. They are DEV-004 choices.
export const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

export const ACTOR_KINDS = ['user', 'host', 'system'] as const;
