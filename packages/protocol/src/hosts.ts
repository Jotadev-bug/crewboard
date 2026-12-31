import { z } from 'zod';
import {
  AdapterStatusSchema,
  ConnectorVersionSchema,
  HostModeSchema,
  HostOsSchema,
  PairingCodeSchema,
} from './connector.js';
import { IdSchema, LIMITS, nameText, TimestampSchema } from './primitives.js';
import { HostStatusSchema } from './states.js';
import { SchemaVersionSchema } from './version.js';

// Hosts as the web sees them. Routes and permissions: docs/protocol/rest.md.

export const CreatePairingCodeResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** Shown once. Never log it. */
  code: PairingCodeSchema,
  expiresAt: TimestampSchema,
});

export const HostSchema = z.object({
  id: IdSchema,
  label: nameText(LIMITS.hostLabel),
  os: HostOsSchema,
  ownerUserId: IdSchema,
  /** Decided by the server. Revoked hosts are not listed. Says nothing about the agents. */
  status: HostStatusSchema.exclude(['revoked']),
  /** Null until the first heartbeat, like `mode`. */
  lastSeenAt: TimestampSchema.nullable(),
  mode: HostModeSchema.nullable(),
  connectorVersion: ConnectorVersionSchema,
  pairedAt: TimestampSchema,
  /** What each adapter last reported. If the host is offline, it may no longer be true. */
  adapters: z.array(AdapterStatusSchema).max(LIMITS.adaptersPerHost),
});

export const HostListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  hosts: z.array(HostSchema).max(LIMITS.hostsPerOrganization),
});

export type CreatePairingCodeResponse = z.infer<typeof CreatePairingCodeResponseSchema>;
export type Host = z.infer<typeof HostSchema>;
export type HostListResponse = z.infer<typeof HostListResponseSchema>;
