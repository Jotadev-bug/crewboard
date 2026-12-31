import { z } from 'zod';
import { AdapterTypeSchema, IdSchema, LIMITS, nameText } from './primitives.js';
import { AdapterAvailabilitySchema, SessionInventorySchema } from './runtime.js';
import { SchemaVersionSchema } from './version.js';

// The organization and the host come from the device token. No request carries orgId or hostId.
// Pairing, tokens and their rotation: ADR-010.

/** How often a connector sends its heartbeat. The server decides when a host is offline. */
export const HEARTBEAT_INTERVAL_SECONDS = 15;

/** Same characters as a semantic version. */
export const ConnectorVersionSchema = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/);

/**
 * 12 random characters of Crockford's base32 (60 bits), such as `7K3M-Q9TX-2BHD`. People type it, so
 * case, spaces and hyphens do not matter, and O, I and L are read as 0, 1 and 1. The parsed value
 * is always the form shown here, and the server hashes that one. Never log it.
 */
export const PairingCodeSchema = z
  .string()
  .max(64)
  .overwrite((typed) =>
    typed
      .replace(/[\s-]/g, '')
      .toUpperCase()
      .replace(/O/g, '0')
      .replace(/[IL]/g, '1')
      .replace(/(.{4})(?=.)/g, '$1-'),
  )
  .regex(/^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){2}$/);

/**
 * `cbd_` and 32 random bytes in base64url. Travels only in `Authorization: Bearer`, and here when it
 * is issued. The server stores the SHA-256 of the whole text. Never log it.
 */
export const DeviceTokenSchema = z.string().regex(/^cbd_[A-Za-z0-9_-]{43}$/);

/** `control` also needs what the local policy allows. A connector always starts in `monitor`. */
export const HostModeSchema = z.enum(['monitor', 'control']);

export const HostOsSchema = z.enum(['windows', 'macos', 'linux']);

export const PairRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  code: PairingCodeSchema,
  label: nameText(LIMITS.hostLabel),
  os: HostOsSchema,
  connectorVersion: ConnectorVersionSchema,
});

export const PairResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  hostId: IdSchema,
  orgId: IdSchema,
  /** Both names are shown to whoever pairs, to notice a code that came from someone else. */
  organizationName: nameText(LIMITS.organizationName),
  ownerDisplayName: nameText(LIMITS.displayName),
  /** Shown once. */
  deviceToken: DeviceTokenSchema,
  /** A duration, not a time: the clock of the host may be wrong. */
  rotateAfterSeconds: z.int().positive(),
});

/** The previous token works until the first heartbeat sent with this one. */
export const RotateTokenResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  deviceToken: DeviceTokenSchema,
  rotateAfterSeconds: z.int().positive(),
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
  mode: HostModeSchema,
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
export type HostMode = z.infer<typeof HostModeSchema>;
export type PairRequest = z.infer<typeof PairRequestSchema>;
export type PairResponse = z.infer<typeof PairResponseSchema>;
export type RotateTokenResponse = z.infer<typeof RotateTokenResponseSchema>;
export type AdapterStatus = z.infer<typeof AdapterStatusSchema>;
export type HeartbeatRequest = z.infer<typeof HeartbeatRequestSchema>;
export type InventoryRequest = z.infer<typeof InventoryRequestSchema>;
export type InventoryResponse = z.infer<typeof InventoryResponseSchema>;
