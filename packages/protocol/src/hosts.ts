import { z } from 'zod';
import {
  AdapterStatusSchema,
  CommandKindListSchema,
  ConnectorVersionSchema,
  HostModeSchema,
  HostOsSchema,
  HostRepositoryControlSchema,
  PairingCodeSchema,
  uniqueRepositories,
} from './connector.js';
import { IdSchema, LIMITS, LocalRefSchema, nameText, TimestampSchema } from './primitives.js';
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
  /** Where it accepts orders, as last reported. Absent is the same as empty: nowhere. */
  control: z
    .array(HostRepositoryControlSchema)
    .max(LIMITS.controlledRepositoriesPerHost)
    .optional(),
});

export const HostListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  hosts: z.array(HostSchema).max(LIMITS.hostsPerOrganization),
});

// --- Grants (ADR-006) ---

/**
 * What the owner of a host lets another member request in one of its repositories. Never more than
 * the local policy, which is applied on top.
 */
export const HostGrantSchema = z.object({
  repositoryRef: LocalRefSchema,
  allowed: CommandKindListSchema,
});

export const HostGrantListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  grants: z
    .array(HostGrantSchema.extend({ userId: IdSchema, displayName: nameText(LIMITS.displayName) }))
    .max(LIMITS.grantsPerHost),
});

/** Every grant of one person on one host. It replaces the ones they had; empty takes them away. */
export const SetHostGrantsRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  grants: z
    .array(HostGrantSchema)
    .max(LIMITS.controlledRepositoriesPerHost)
    .refine(uniqueRepositories, { message: 'repositoryRef must be unique' }),
});

export type HostGrant = z.infer<typeof HostGrantSchema>;
export type HostGrantListResponse = z.infer<typeof HostGrantListResponseSchema>;
export type SetHostGrantsRequest = z.infer<typeof SetHostGrantsRequestSchema>;
export type CreatePairingCodeResponse = z.infer<typeof CreatePairingCodeResponseSchema>;
export type Host = z.infer<typeof HostSchema>;
export type HostListResponse = z.infer<typeof HostListResponseSchema>;
