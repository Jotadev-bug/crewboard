import { z } from 'zod';
import {
  AdapterTypeSchema,
  AgentTypeSchema,
  BranchNameSchema,
  IdSchema,
  LIMITS,
  LocalRefSchema,
  nameText,
  singleLineText,
  TimestampSchema,
} from './primitives.js';
import { SessionKindSchema, TurnOutcomeSchema } from './runtime.js';
import { HostStatusSchema, RuntimeStateSchema } from './states.js';
import { SchemaVersionSchema } from './version.js';

// Agent sessions as the web sees them, and their link to a task (ADR-011). Routes and permissions:
// docs/protocol/rest.md.

/**
 * What a runtime last reported about a session, next to how reachable its machine is now. The two
 * are never merged: an agent on an offline host has not stopped.
 */
export const AgentSessionSchema = z.object({
  /** Ours. The id of the runtime is not sent. */
  id: IdSchema,
  host: z.object({
    id: IdSchema,
    label: nameText(LIMITS.hostLabel),
    /** The only one who can link its sessions. */
    ownerUserId: IdSchema,
    /** Decided by the server. `revoked` only appears in the sessions of a board. */
    status: HostStatusSchema,
    lastSeenAt: TimestampSchema.nullable(),
  }),
  adapter: z.object({
    type: AdapterTypeSchema,
    /** True for the mock adapter. The UI must label it. */
    simulated: z.boolean(),
    /** Whether its last heartbeat could reach the runtime. */
    available: z.boolean(),
  }),
  kind: SessionKindSchema,
  agentType: AgentTypeSchema,
  /** The last known one. Check `isSessionCurrent` before showing it as the present. */
  state: RuntimeStateSchema,
  lastTurnOutcome: TurnOutcomeSchema.optional(),
  /** When `state` was read, by the clock of the host. */
  observedAt: TimestampSchema,
  /** False when a complete inventory no longer includes it. It does not mean it ended. */
  listed: z.boolean(),
  /** Name of the repository in the configuration of that machine. */
  repositoryRef: LocalRefSchema.optional(),
  branch: BranchNameSchema.optional(),
  /** The task it is linked to. */
  task: z
    .object({ id: IdSchema, projectId: IdSchema, title: singleLineText(LIMITS.taskTitle) })
    .nullable(),
});

/** Query string. One filter at most. */
export const SessionListQuerySchema = z
  .object({
    /** The sessions linked to the tasks on its board. */
    projectId: IdSchema.optional(),
    hostId: IdSchema.optional(),
  })
  .refine(({ projectId, hostId }) => projectId === undefined || hostId === undefined, {
    message: 'projectId and hostId cannot be combined',
  });

export const SessionListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  sessions: z.array(AgentSessionSchema).max(LIMITS.sessionsPerList),
  /** There are more than fit. Never with `projectId`. */
  truncated: z.boolean(),
});

export type AgentSession = z.infer<typeof AgentSessionSchema>;
export type SessionListQuery = z.infer<typeof SessionListQuerySchema>;
export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;

/** Whether `state` can be shown as what the agent does now, and not only as the last thing known. */
export const isSessionCurrent = ({
  host,
  adapter,
  listed,
}: Pick<AgentSession, 'host' | 'adapter' | 'listed'>): boolean =>
  host.status === 'online' && adapter.available && listed;
