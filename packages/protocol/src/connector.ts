import { z } from 'zod';
import { AdapterTypeSchema, IdSchema, LIMITS } from './primitives.js';
import { AdapterAvailabilitySchema, SessionInventorySchema } from './runtime.js';
import { SchemaVersionSchema } from './version.js';

// The organization and the host come from the device token. No body carries orgId or hostId.

const ConnectorVersionSchema = z.string().min(1).max(64);

export const HostOsSchema = z.enum(['windows', 'macos', 'linux']);

export const PairRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  code: z.string().min(8).max(128),
  label: z.string().trim().min(1).max(LIMITS.hostLabel),
  os: HostOsSchema,
  connectorVersion: ConnectorVersionSchema,
});

export const PairResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  hostId: IdSchema,
  orgId: IdSchema,
  /** Shown once. Never log it. */
  deviceToken: z.string().min(32).max(512),
});

export const AdapterStatusSchema = z.object({
  adapterType: AdapterTypeSchema,
  /** True for the mock adapter. The UI must label it. */
  simulated: z.boolean(),
  /** `capabilities` is already reduced to what the local policy allows. */
  availability: AdapterAvailabilitySchema,
});

export const HeartbeatRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  connectorVersion: ConnectorVersionSchema,
  mode: z.enum(['monitor', 'control']),
  adapters: z
    .array(AdapterStatusSchema)
    .max(LIMITS.adaptersPerHost)
    .refine((list) => new Set(list.map((a) => a.adapterType)).size === list.length, {
      message: 'adapterType must be unique within a heartbeat',
    }),
});

/**
 * Always a full snapshot of one adapter. `epoch` changes when the connector loses its counter, and
 * then `sequence` starts again at 1.
 */
export const InventoryRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  adapterType: AdapterTypeSchema,
  epoch: IdSchema,
  sequence: z.int().positive(),
  inventory: SessionInventorySchema,
});

export const InventoryResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** False when an equal or newer sequence had already been applied. Not an error. */
  applied: z.boolean(),
});

export type HostOs = z.infer<typeof HostOsSchema>;
export type PairRequest = z.infer<typeof PairRequestSchema>;
export type PairResponse = z.infer<typeof PairResponseSchema>;
export type AdapterStatus = z.infer<typeof AdapterStatusSchema>;
export type HeartbeatRequest = z.infer<typeof HeartbeatRequestSchema>;
export type InventoryRequest = z.infer<typeof InventoryRequestSchema>;
export type InventoryResponse = z.infer<typeof InventoryResponseSchema>;
