import { z } from 'zod';
import { CursorSchema, IdSchema, TimestampSchema, VersionSchema } from './primitives.js';
import { TurnOutcomeSchema } from './runtime.js';
import {
  CommandStateSchema,
  HostStatusSchema,
  MemberRoleSchema,
  RunStateSchema,
  RuntimeStateSchema,
} from './states.js';
import { SchemaVersionSchema } from './version.js';

// Events only say what to reload. They carry ids and states, never text written by people or agents.

const taskPayload = z.object({ projectId: IdSchema, version: VersionSchema });

const envelope = {
  schemaVersion: SchemaVersionSchema,
  eventId: IdSchema,
  orgId: IdSchema,
  /** Id of what `type` names: task, project, host, session... For `member.changed`, the user. */
  resourceId: IdSchema,
  occurredAt: TimestampSchema,
};

const event = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ ...envelope, type: z.literal(type), payload });

/** For reading a stream: unknown types are skipped, not treated as an error. */
export const EventEnvelopeSchema = z.object({
  ...envelope,
  type: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()),
});

export const DomainEventSchema = z.discriminatedUnion('type', [
  /** `null` means the person is no longer a member. */
  event('member.changed', z.object({ role: MemberRoleSchema.nullable() })),
  event('project.created', z.object({ version: VersionSchema })),
  /** Its name, description, columns or archived state. */
  event('project.updated', z.object({ version: VersionSchema })),
  event('task.created', taskPayload),
  event('task.updated', taskPayload),
  event('task.moved', taskPayload.extend({ columnId: IdSchema })),
  event('task.comment.created', z.object({ taskId: IdSchema })),
  /** `linked: false` means that this session was unlinked from the task. */
  event(
    'task.session.changed',
    z.object({ projectId: IdSchema, sessionId: IdSchema, linked: z.boolean() }),
  ),
  event(
    'host.status.changed',
    z.object({ status: HostStatusSchema, lastSeenAt: TimestampSchema.nullable() }),
  ),
  /** Its mode, its local policy or who has grants on it. */
  event('host.control.changed', z.object({})),
  event(
    'agent.session.updated',
    z.object({
      hostId: IdSchema,
      state: RuntimeStateSchema,
      lastTurnOutcome: TurnOutcomeSchema.optional(),
      /** False when a complete inventory no longer includes it. `state` keeps the last known one. */
      listed: z.boolean(),
      sourceSequence: z.int().positive(),
      observedAt: TimestampSchema,
    }),
  ),
  event('run.state.changed', z.object({ taskId: IdSchema, state: RunStateSchema })),
  event('command.state.changed', z.object({ runId: IdSchema, state: CommandStateSchema })),
  /** A reference of the task was added, removed or reported by GitHub. `resourceId` is the reference. */
  event('review.updated', z.object({ taskId: IdSchema })),
]);

/** `event:` name that tells the client to load a new snapshot (ADR-004). */
export const SSE_RESYNC_EVENT = 'resync';

/** Query string of the stream. Without `after`, it starts at the present. */
export const EventStreamQuerySchema = z.object({ after: CursorSchema.optional() });

export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;
export type EventStreamQuery = z.infer<typeof EventStreamQuerySchema>;
export type DomainEvent = z.infer<typeof DomainEventSchema>;
export type DomainEventType = DomainEvent['type'];
