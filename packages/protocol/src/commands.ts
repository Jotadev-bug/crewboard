import { z } from 'zod';
import {
  AdapterTypeSchema,
  AgentTypeSchema,
  ExternalSessionIdSchema,
  IdSchema,
  LIMITS,
  LocalRefSchema,
  TimestampSchema,
} from './primitives.js';
import { type AdapterCapabilities, AdapterErrorCodeSchema } from './runtime.js';
import { CommandStateSchema } from './states.js';
import { SchemaVersionSchema } from './version.js';

/** Closed list. There is no shell or generic command, and there must never be one. */
export const CommandKindSchema = z.enum(['launch_agent', 'send_message', 'cancel_agent']);

/** What an adapter must announce for each command. */
export const CAPABILITY_OF = {
  launch_agent: 'launch',
  send_message: 'sendMessage',
  cancel_agent: 'cancel',
} as const satisfies Record<z.infer<typeof CommandKindSchema>, keyof AdapterCapabilities>;

// Times of a command (ADR-008). Only the clock of the server decides.

/** From the request until a connector takes it. Later it is stale and nobody starts it. */
export const COMMAND_TTL_SECONDS = 300;
/** To check the local policy and report `executing`. */
export const COMMAND_LEASE_SECONDS = 60;
/** The connector stops waiting for the runtime after this long and reports `unknown`. */
export const COMMAND_TIMEOUT_SECONDS = 60;
/** The lease from the moment `executing` is accepted. Longer than the timeout, to report it. */
export const EXECUTION_LEASE_SECONDS = 120;

export const LaunchAgentPayloadSchema = z.object({
  runId: IdSchema,
  adapterType: AdapterTypeSchema,
  /** Must match a repository the owner configured on the host. */
  repositoryRef: LocalRefSchema,
  agentType: AgentTypeSchema,
  taskTitle: z.string().min(1).max(LIMITS.taskTitle),
  taskInstructions: z.string().max(LIMITS.taskInstructions),
});

export const SendMessagePayloadSchema = z.object({
  runId: IdSchema,
  adapterType: AdapterTypeSchema,
  externalSessionId: ExternalSessionIdSchema,
  message: z.string().min(1).max(LIMITS.message),
});

export const CancelAgentPayloadSchema = z.object({
  runId: IdSchema,
  adapterType: AdapterTypeSchema,
  externalSessionId: ExternalSessionIdSchema,
});

const envelope = {
  schemaVersion: SchemaVersionSchema,
  /** Also the `operationId` given to the adapter. */
  commandId: IdSchema,
  /** Fencing token: new on every lease, required on every receipt. */
  leaseId: IdSchema,
  /** Counted from reception. The server clock decides; this only tells the host not to bother. */
  leaseExpiresInMs: z.int().positive(),
};

/** Enough to reject a command whose kind or payload this connector does not understand. */
export const CommandEnvelopeSchema = z.object({ ...envelope, kind: z.string().min(1).max(64) });

/** 200 body of `POST /connector/commands/next`. */
export const LeasedCommandSchema = z.discriminatedUnion('kind', [
  z.object({ ...envelope, kind: z.literal('launch_agent'), payload: LaunchAgentPayloadSchema }),
  z.object({ ...envelope, kind: z.literal('send_message'), payload: SendMessagePayloadSchema }),
  z.object({ ...envelope, kind: z.literal('cancel_agent'), payload: CancelAgentPayloadSchema }),
]);

export const CommandRejectionReasonSchema = z.enum([
  /** Monitor mode, or the action is off in the local policy. */
  'policy_denied',
  'repository_not_allowed',
  'agent_type_not_allowed',
  'concurrency_limit',
  'unsupported_capability',
  /** Not configured on this host, or its runtime cannot be used now. */
  'adapter_unavailable',
  /** Messages and cancellations only reach sessions that this connector launched. */
  'session_not_launched_here',
  /** Unknown kind or invalid payload. */
  'unsupported_command',
]);

export const CommandResultSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('launch_agent'),
    /** Absent: the agent started but the session could not be identified yet. */
    externalSessionId: ExternalSessionIdSchema.optional(),
    workspaceRef: LocalRefSchema.optional(),
  }),
  /** The runtime took the message. It does not mean the agent answered. */
  z.object({ kind: z.literal('send_message') }),
  /** The runtime took the request. The stop itself is confirmed by a later inventory. */
  z.object({ kind: z.literal('cancel_agent') }),
]);

const receipt = {
  schemaVersion: SchemaVersionSchema,
  leaseId: IdSchema,
  occurredAt: TimestampSchema,
};

/** Body of `POST /connector/commands/:commandId/result`. Resending the same receipt is safe. */
export const CommandReceiptSchema = z.discriminatedUnion('status', [
  /** Valid and allowed by the local policy. */
  z.object({ ...receipt, status: z.literal('acknowledged') }),
  /** About to call the runtime. The effect must not start until the server accepts this receipt. */
  z.object({ ...receipt, status: z.literal('executing') }),
  z.object({ ...receipt, status: z.literal('succeeded'), result: CommandResultSchema }),
  /** Certain that there was no effect. With any doubt, `unknown`. */
  z.object({ ...receipt, status: z.literal('failed'), code: AdapterErrorCodeSchema }),
  z.object({ ...receipt, status: z.literal('rejected'), reason: CommandRejectionReasonSchema }),
  z.object({ ...receipt, status: z.literal('unknown'), code: AdapterErrorCodeSchema.optional() }),
]);

export const CommandReceiptResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  commandId: IdSchema,
  state: CommandStateSchema,
});

export type CommandKind = z.infer<typeof CommandKindSchema>;
export type LaunchAgentPayload = z.infer<typeof LaunchAgentPayloadSchema>;
export type SendMessagePayload = z.infer<typeof SendMessagePayloadSchema>;
export type CancelAgentPayload = z.infer<typeof CancelAgentPayloadSchema>;
export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;
export type LeasedCommand = z.infer<typeof LeasedCommandSchema>;
export type CommandRejectionReason = z.infer<typeof CommandRejectionReasonSchema>;
export type CommandResult = z.infer<typeof CommandResultSchema>;
export type CommandReceipt = z.infer<typeof CommandReceiptSchema>;
export type CommandReceiptResponse = z.infer<typeof CommandReceiptResponseSchema>;
