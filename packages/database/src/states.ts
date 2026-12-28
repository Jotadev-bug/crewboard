import type { CommandState, RunState } from '@crewboard/protocol';

// States, roles and priorities come from @crewboard/protocol. Every list used in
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

// PROJECT.md names this field but not its values. They are a DEV-004 choice.
export const ACTOR_KINDS = ['user', 'host', 'system'] as const;
