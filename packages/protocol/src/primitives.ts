import { z } from 'zod';

/** Upper bounds shared by both ends. A sender truncates or rejects; it never relies on the receiver. */
export const LIMITS = {
  sessionsPerInventory: 500,
  adaptersPerHost: 10,
  taskTitle: 200,
  taskInstructions: 20_000,
  message: 10_000,
  hostLabel: 100,
  /** HTTP body limit for every /connector route. */
  connectorBodyBytes: 1_048_576,
} as const;

export const IdSchema = z.uuid();

/** UTC only, as produced by Date.prototype.toISOString(). */
export const TimestampSchema = z.iso.datetime();

/** Position in an organization's event log (ADR-003). Clients store it and send it back verbatim. */
export const CursorSchema = z.string().regex(/^\d{1,19}$/);

/** `Idempotency-Key` header. */
export const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

/** Name that only means something inside one machine. Cannot hold a path. */
export const LocalRefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

export const AdapterTypeSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

export const AgentTypeSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

/**
 * Session identifier chosen by the runtime. Opaque: not always a UUID and only unique per host and
 * adapter. Printable ASCII without spaces or slashes, so a path cannot travel in it.
 */
export const ExternalSessionIdSchema = z.string().regex(/^[\x21-\x2e\x30-\x5b\x5d-\x7e]{1,256}$/);

/** Short branch name, without `refs/heads/`. */
export const BranchNameSchema = z.string().regex(/^(?!refs\/)(?!\/)[^\s\\:]{1,255}$/);

export type AdapterType = z.infer<typeof AdapterTypeSchema>;
