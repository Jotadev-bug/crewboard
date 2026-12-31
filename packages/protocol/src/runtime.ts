import { z } from 'zod';
import {
  AgentTypeSchema,
  BranchNameSchema,
  ExternalSessionIdSchema,
  LIMITS,
  LocalRefSchema,
  TimestampSchema,
} from './primitives.js';
import { RuntimeStateSchema } from './states.js';

/** How the last finished turn ended. Absent means the runtime did not say: never assume success. */
export const TurnOutcomeSchema = z.enum(['succeeded', 'failed', 'cancelled']);

export const SessionKindSchema = z.enum(['chat', 'terminal', 'unknown']);

/**
 * One session as seen by an adapter. It has no title, prompt, message or path on purpose: runtimes
 * derive titles from the conversation (ADR-005).
 */
export const RuntimeSessionSchema = z
  .object({
    externalId: ExternalSessionIdSchema,
    kind: SessionKindSchema,
    agentType: AgentTypeSchema,
    state: RuntimeStateSchema,
    lastTurnOutcome: TurnOutcomeSchema.optional(),
    repositoryRef: LocalRefSchema.optional(),
    workspaceRef: LocalRefSchema.optional(),
    branch: BranchNameSchema.optional(),
    /** When the adapter read the state, by the host clock. Not when the runtime changed it. */
    observedAt: TimestampSchema,
  })
  // `failed` has a single representation, so consumers do not have to check two fields for it.
  .refine(
    ({ state, lastTurnOutcome }) =>
      state === 'failed'
        ? lastTurnOutcome === undefined || lastTurnOutcome === 'failed'
        : state !== 'done' || lastTurnOutcome !== 'failed',
    { path: ['lastTurnOutcome'], message: 'state and lastTurnOutcome contradict each other' },
  );

/** Why an inventory may lack sessions that do exist. */
export const InventoryOmissionSchema = z.enum([
  'hosts_omitted',
  'truncated',
  'unidentified_sessions',
  'invalid_sessions',
]);

/**
 * Everything one adapter sees at a given moment. `omissions: []` means it is complete. Failing to
 * read the runtime is an error, never an empty inventory.
 */
export const SessionInventorySchema = z.object({
  observedAt: TimestampSchema,
  sessions: z
    .array(RuntimeSessionSchema)
    .max(LIMITS.sessionsPerInventory)
    .refine((sessions) => new Set(sessions.map((s) => s.externalId)).size === sessions.length, {
      message: 'externalId must be unique within an inventory',
    }),
  omissions: z.array(InventoryOmissionSchema).max(InventoryOmissionSchema.options.length),
});

export const AdapterCapabilitiesSchema = z.object({
  listSessions: z.boolean(),
  launch: z.boolean(),
  sendMessage: z.boolean(),
  cancel: z.boolean(),
});

export const AdapterUnavailableReasonSchema = z.enum([
  'not_installed',
  /** Not running, still starting, or not answering in time. */
  'runtime_unreachable',
  'incompatible_version',
  'permission_denied',
  /** It answered something the adapter does not understand. */
  'unexpected_response',
]);

/** Without control characters: PostgreSQL cannot store NUL. */
const RuntimeVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^\P{Cc}*$/u);

export const AdapterAvailabilitySchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    version: RuntimeVersionSchema,
    /** Whether this exact version has fixtures. Without them only reads are allowed. */
    versionTested: z.boolean(),
    capabilities: AdapterCapabilitiesSchema,
  }),
  z.object({
    available: z.literal(false),
    reason: AdapterUnavailableReasonSchema,
    version: RuntimeVersionSchema.optional(),
  }),
]);

/** Stable codes for a failed adapter operation. Raw runtime messages never leave the host. */
export const AdapterErrorCodeSchema = z.enum([
  ...AdapterUnavailableReasonSchema.options,
  'timeout',
  'unsupported',
  'session_not_found',
  'operation_failed',
]);

export type TurnOutcome = z.infer<typeof TurnOutcomeSchema>;
export type SessionKind = z.infer<typeof SessionKindSchema>;
export type RuntimeSession = z.infer<typeof RuntimeSessionSchema>;
export type InventoryOmission = z.infer<typeof InventoryOmissionSchema>;
export type SessionInventory = z.infer<typeof SessionInventorySchema>;
export type AdapterCapabilities = z.infer<typeof AdapterCapabilitiesSchema>;
export type AdapterUnavailableReason = z.infer<typeof AdapterUnavailableReasonSchema>;
export type AdapterAvailability = z.infer<typeof AdapterAvailabilitySchema>;
export type AdapterErrorCode = z.infer<typeof AdapterErrorCodeSchema>;
