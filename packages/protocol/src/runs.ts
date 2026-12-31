import { z } from 'zod';
import { CommandKindSchema, CommandRejectionReasonSchema } from './commands.js';
import {
  AdapterTypeSchema,
  AgentTypeSchema,
  IdSchema,
  LIMITS,
  LocalRefSchema,
  multiLineText,
  nameText,
  TimestampSchema,
  VersionSchema,
} from './primitives.js';
import { AdapterErrorCodeSchema } from './runtime.js';
import { AgentSessionSchema } from './sessions.js';
import { CommandStateSchema, RunStateSchema } from './states.js';
import { SchemaVersionSchema } from './version.js';

// Runs as the web sees them (ADR-008). A run is an attempt that someone asked for. Routes and
// permissions: docs/protocol/rest.md.

/** With the name, because the person may no longer be a member. */
const PersonSchema = z.object({ userId: IdSchema, displayName: nameText(LIMITS.displayName) });

export const RunSchema = z.object({
  id: IdSchema,
  taskId: IdSchema,
  /** 1 for the first run of the task. */
  attempt: z.int().positive(),
  state: RunStateSchema,
  host: AgentSessionSchema.shape.host,
  adapter: AgentSessionSchema.shape.adapter.pick({ type: true, simulated: true }),
  repositoryRef: LocalRefSchema,
  agentType: AgentTypeSchema,
  requestedBy: PersonSchema,
  /** Null until it is known which one was launched. */
  sessionId: IdSchema.nullable(),
  createdAt: TimestampSchema,
  /** When it reached `RUNNING`. */
  startedAt: TimestampSchema.nullable(),
  finishedAt: TimestampSchema.nullable(),
});

/** Without its content: the text of a message is not sent back. */
export const RunCommandSchema = z.object({
  id: IdSchema,
  kind: CommandKindSchema,
  /** `succeeded` in a message means that the runtime took it, not that the agent answered. */
  state: CommandStateSchema,
  /** Why it was rejected, failed or is uncertain, if the connector said so. */
  reason: z.union([CommandRejectionReasonSchema, AdapterErrorCodeSchema]).optional(),
  requestedBy: PersonSchema,
  createdAt: TimestampSchema,
  /** If nobody has taken it by then, it will not start. */
  expiresAt: TimestampSchema,
});

export const RunDetailSchema = RunSchema.extend({
  /** Newest first. The launch is always included. */
  commands: z.array(RunCommandSchema).max(LIMITS.commandsPerRun),
});

/** Needs an `Idempotency-Key`, like the other two requests that create a command. */
export const CreateRunRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** Version of the task the person saw: its title and description are what the agent receives. */
  expectedVersion: VersionSchema,
  hostId: IdSchema,
  adapterType: AdapterTypeSchema,
  repositoryRef: LocalRefSchema,
  agentType: AgentTypeSchema,
});

export const SendRunMessageRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  message: multiLineText(LIMITS.message).trim().min(1),
});

/** A person states which session belongs to a run that lost track of its own. */
export const AttachRunSessionRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  sessionId: IdSchema,
});

/** A person states how a run ended. It does not stop the agent. */
export const CloseRunRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  outcome: RunStateSchema.extract(['SUCCEEDED', 'FAILED', 'CANCELLED']),
});

/** Query string. Exactly one filter. */
export const RunListQuerySchema = z
  .object({
    /** The runs without a final state of the tasks on its board. */
    projectId: IdSchema.optional(),
    /** The latest runs of the task, in any state. */
    taskId: IdSchema.optional(),
  })
  .refine(({ projectId, taskId }) => (projectId === undefined) !== (taskId === undefined), {
    message: 'exactly one of projectId and taskId is required',
  });

export const RunListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** A task has at most one run without a final state, so a board always fits. */
  runs: z.array(RunSchema).max(LIMITS.tasksPerBoard),
});

export const RunResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  run: RunDetailSchema,
});

export type Run = z.infer<typeof RunSchema>;
export type RunCommand = z.infer<typeof RunCommandSchema>;
export type RunDetail = z.infer<typeof RunDetailSchema>;
export type CreateRunRequest = z.infer<typeof CreateRunRequestSchema>;
export type SendRunMessageRequest = z.infer<typeof SendRunMessageRequestSchema>;
export type AttachRunSessionRequest = z.infer<typeof AttachRunSessionRequestSchema>;
export type CloseRunRequest = z.infer<typeof CloseRunRequestSchema>;
export type RunListQuery = z.infer<typeof RunListQuerySchema>;
export type RunListResponse = z.infer<typeof RunListResponseSchema>;
export type RunResponse = z.infer<typeof RunResponseSchema>;
