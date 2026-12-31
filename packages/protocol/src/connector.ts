import { z } from 'zod';
import { CAPABILITY_OF, CommandKindSchema } from './commands.js';
import {
  AdapterTypeSchema,
  AgentTypeSchema,
  IdSchema,
  LIMITS,
  LocalRefSchema,
  nameText,
} from './primitives.js';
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

/** At least one, without repeating. */
export const CommandKindListSchema = z
  .array(CommandKindSchema)
  .min(1)
  .max(CommandKindSchema.options.length)
  .refine((kinds) => new Set(kinds).size === kinds.length, { message: 'kinds must be unique' });

const agentTypesOnlyToLaunch = ({
  allowed,
  agentTypes,
}: {
  allowed: string[];
  agentTypes: string[];
}) => allowed.includes('launch_agent') === agentTypes.length > 0;

const repositoryControl = {
  repositoryRef: LocalRefSchema,
  /** What the owner of the machine allows there. A copy to show: the connector decides. */
  allowed: CommandKindListSchema,
  /** Which agents can be launched. Empty if and only if launching is not allowed. */
  agentTypes: z.array(AgentTypeSchema).max(LIMITS.agentTypesPerRepository),
};

/** The local policy of one repository (ADR-006). One that is not listed accepts no orders. */
export const RepositoryControlSchema = z
  .object(repositoryControl)
  .refine(agentTypesOnlyToLaunch, { path: ['agentTypes'], message: 'must match allowed' });

/** The same for the web, with what the person who asks can request there. */
export const HostRepositoryControlSchema = z
  .object({
    ...repositoryControl,
    /** `allowed` for the owner. For others, only what the owner also granted them. */
    allowedToMe: z.array(CommandKindSchema).max(CommandKindSchema.options.length),
  })
  .refine(agentTypesOnlyToLaunch, { path: ['agentTypes'], message: 'must match allowed' });

export const uniqueRepositories = (list: readonly { repositoryRef: string }[]): boolean =>
  new Set(list.map(({ repositoryRef }) => repositoryRef)).size === list.length;

export const HeartbeatRequestSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    connectorVersion: ConnectorVersionSchema,
    mode: HostModeSchema,
    adapters: z
      .array(AdapterStatusSchema)
      .max(LIMITS.adaptersPerHost)
      .refine((list) => new Set(list.map((a) => a.adapterType)).size === list.length, {
        message: 'adapterType must be unique within a heartbeat',
      }),
    /** Absent is the same as empty: nothing is allowed. */
    control: z
      .array(RepositoryControlSchema)
      .max(LIMITS.controlledRepositoriesPerHost)
      .refine(uniqueRepositories, { message: 'repositoryRef must be unique' })
      .optional(),
  })
  // A host in monitor mode cannot announce that it does more than read.
  .refine(({ mode, control }) => mode === 'control' || !control?.length, {
    path: ['control'],
    message: 'must be empty in monitor mode',
  })
  .refine(
    ({ mode, adapters }) =>
      mode === 'control' ||
      adapters.every(
        ({ availability }) =>
          !availability.available ||
          Object.values(CAPABILITY_OF).every((name) => !availability.capabilities[name]),
      ),
    { path: ['adapters'], message: 'capabilities must be read-only in monitor mode' },
  );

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
export type RepositoryControl = z.infer<typeof RepositoryControlSchema>;
export type HostRepositoryControl = z.infer<typeof HostRepositoryControlSchema>;
export type HeartbeatRequest = z.infer<typeof HeartbeatRequestSchema>;
export type InventoryRequest = z.infer<typeof InventoryRequestSchema>;
export type InventoryResponse = z.infer<typeof InventoryResponseSchema>;
