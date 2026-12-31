import {
  hostAdapters,
  hostCredentials,
  hosts,
  organizations,
  pairingCodes,
  users,
} from '@crewboard/database';
import {
  type AdapterStatus,
  DeviceTokenSchema,
  type HeartbeatRequest,
  type InventoryRequest,
  LIMITS,
  type PairRequest,
  type PairResponse,
  type RepositoryControl,
  type RotateTokenResponse,
} from '@crewboard/protocol';
import { and, count, eq, gt, isNull, lt, ne, sql } from 'drizzle-orm';
import { type Db, inTransaction, type Queryable, type Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, type NewEvent, recordAudit, recordEvents } from '../events/record.js';
import { lockMemberships, lockOrganization } from '../organizations/locks.js';
import { isAtLeast } from '../organizations/roles.js';
import { isOnline } from './hosts.js';
import { applyInventory } from './inventory.js';
import { revokeHostsAndCommands } from './revocation.js';
import { createDeviceToken, hashOf } from './secrets.js';

/** In hours: in PostgreSQL, a day with a change of clocks does not have 24. */
const TOKEN_HOURS = 90 * 24;
const ROTATE_AFTER_SECONDS = 30 * 24 * 60 * 60;

/** Who a device token belongs to. It comes from the token, never from the request. */
export interface Device {
  orgId: string;
  hostId: string;
  credentialId: string;
}

const isUsable = and(
  isNull(hostCredentials.revokedAt),
  gt(hostCredentials.expiresAt, sql`now()`),
  isNull(hosts.revokedAt),
);

const credentialsOf = ({ orgId, hostId }: Device) =>
  and(
    eq(hostCredentials.orgId, orgId),
    eq(hostCredentials.hostId, hostId),
    isNull(hostCredentials.revokedAt),
  );

const usableCredentials = (db: Queryable) =>
  db
    .select({
      orgId: hostCredentials.orgId,
      hostId: hostCredentials.hostId,
      credentialId: hostCredentials.id,
    })
    .from(hostCredentials)
    .innerJoin(
      hosts,
      and(eq(hosts.orgId, hostCredentials.orgId), eq(hosts.id, hostCredentials.hostId)),
    )
    .$dynamic();

/** For a request that lasts: the token may have been revoked since the guard saw it. */
export async function checkDevice(db: Queryable, device: Device): Promise<void> {
  const [usable] = await usableCredentials(db).where(
    and(
      eq(hostCredentials.orgId, device.orgId),
      eq(hostCredentials.id, device.credentialId),
      isUsable,
    ),
  );
  if (!usable) throw new ApiError('unauthenticated');
}

/**
 * Every write of a device starts here. A revocation locks the same row, so nothing is saved after
 * one has been confirmed (ADR-010, point 3). The credential is read once the lock is obtained: a
 * single statement would see it as it was before waiting.
 */
export async function lockDevice(tx: Tx, device: Device): Promise<void> {
  await tx
    .select({ id: hosts.id })
    .from(hosts)
    .where(and(eq(hosts.orgId, device.orgId), eq(hosts.id, device.hostId)))
    .for('no key update');
  await checkDevice(tx, device);
}

async function issueToken(tx: Tx, orgId: string, hostId: string): Promise<string> {
  const token = createDeviceToken();
  await tx.insert(hostCredentials).values({
    orgId,
    hostId,
    tokenHash: hashOf(token),
    expiresAt: sql`now() + make_interval(hours => ${TOKEN_HOURS})`,
  });
  return token;
}

/** Without the inventory columns: a heartbeat does not touch them. */
function adapterColumns({ simulated, availability }: AdapterStatus) {
  return {
    simulated,
    available: availability.available,
    unavailableReason: availability.available ? null : availability.reason,
    runtimeVersion: availability.version ?? null,
    versionTested: availability.available ? availability.versionTested : null,
    capabilities: availability.available ? availability.capabilities : null,
  };
}

/** The same text for two policies that allow the same, whatever their order. */
const policyOf = (control: readonly RepositoryControl[]) =>
  JSON.stringify(
    control
      .map(({ repositoryRef, allowed, agentTypes }) => [
        repositoryRef,
        [...allowed].sort(),
        [...new Set(agentTypes)].sort(),
      ])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
  );

type Issued<T> = Omit<T, 'schemaVersion'>;

export type DeviceService = ReturnType<typeof createDeviceService>;

/** What a connector does, with its token or with a pairing code (ADR-010). */
export function createDeviceService(db: Db, offlineAfterSeconds: number) {
  return {
    /** Undefined if the token is not valid, without saying why. Fails if it could not be checked. */
    async authenticate(token: string): Promise<Device | undefined> {
      if (!DeviceTokenSchema.safeParse(token).success) return undefined;
      const [device] = await usableCredentials(db).where(
        and(eq(hostCredentials.tokenHash, hashOf(token)), isUsable),
      );
      return device;
    },

    async pair({ code, label, os, connectorVersion }: PairRequest): Promise<Issued<PairResponse>> {
      const isThis = eq(pairingCodes.codeHash, hashOf(code));
      return inTransaction(db, async (tx) => {
        // Without locking: it only tells which organization and membership to lock.
        const [found] = await tx
          .select({ orgId: pairingCodes.orgId, userId: pairingCodes.userId })
          .from(pairingCodes)
          .where(isThis);
        if (!found) throw new ApiError('pairing_code_invalid');
        const { orgId, userId } = found;
        await lockOrganization(tx, orgId);
        const role = (await lockMemberships(tx, orgId, [userId], 'share')).get(userId);
        if (!role || !isAtLeast(role, 'member')) throw new ApiError('pairing_code_invalid');

        // Of two attempts at once, only one gets the row.
        const redeemed = await tx
          .delete(pairingCodes)
          .where(and(isThis, eq(pairingCodes.orgId, orgId), gt(pairingCodes.expiresAt, sql`now()`)))
          .returning({ userId: pairingCodes.userId });
        if (redeemed.length === 0) throw new ApiError('pairing_code_invalid');

        // From here on, any failure undoes the deletion and the code still works.
        const [paired] = await tx
          .select({ total: count() })
          .from(hosts)
          .where(and(eq(hosts.orgId, orgId), isNull(hosts.revokedAt)));
        if ((paired?.total ?? 0) >= LIMITS.hostsPerOrganization) {
          throw new ApiError('limit_reached');
        }
        const [names] = await tx
          .select({ organizationName: organizations.name, ownerDisplayName: users.displayName })
          .from(organizations)
          .innerJoin(users, eq(users.id, userId))
          .where(eq(organizations.id, orgId));
        const [host] = await tx
          .insert(hosts)
          .values({ orgId, ownerUserId: userId, label, os, connectorVersion })
          .returning({ id: hosts.id });
        if (!host || !names) throw new Error('The host was not inserted');
        const deviceToken = await issueToken(tx, orgId, host.id);
        const actor: Actor = { kind: 'user', id: userId };
        await recordAudit(tx, orgId, actor, [{ action: 'host.paired', subjectId: host.id }]);
        await recordEvents(tx, orgId, actor, [
          {
            type: 'host.status.changed',
            resourceId: host.id,
            payload: { status: 'offline', lastSeenAt: null },
          },
        ]);
        return {
          hostId: host.id,
          orgId,
          ...names,
          deviceToken,
          rotateAfterSeconds: ROTATE_AFTER_SECONDS,
        };
      });
    },

    /** The credential that calls still works until the first heartbeat with the new one. */
    async rotate(device: Device): Promise<Issued<RotateTokenResponse>> {
      const { orgId, hostId, credentialId } = device;
      return inTransaction(db, async (tx) => {
        await lockDevice(tx, device);
        await tx
          .update(hostCredentials)
          .set({ revokedAt: sql`now()` })
          .where(and(credentialsOf(device), ne(hostCredentials.id, credentialId)));
        const deviceToken = await issueToken(tx, orgId, hostId);
        await recordAudit(tx, orgId, { kind: 'host', id: hostId }, [
          { action: 'host.token_rotated', subjectId: hostId },
        ]);
        return { deviceToken, rotateAfterSeconds: ROTATE_AFTER_SECONDS };
      });
    },

    async unpair(device: Device): Promise<void> {
      const { orgId, hostId } = device;
      const actor: Actor = { kind: 'host', id: hostId };
      await inTransaction(db, async (tx) => {
        await lockDevice(tx, device);
        await recordEvents(
          tx,
          orgId,
          actor,
          await revokeHostsAndCommands(tx, orgId, actor, { hostId }),
        );
      });
    },

    async heartbeat(
      device: Device,
      { connectorVersion, mode, adapters, control = [] }: HeartbeatRequest,
    ): Promise<void> {
      const { orgId, hostId, credentialId } = device;
      const isThisHost = and(eq(hosts.orgId, orgId), eq(hosts.id, hostId));
      await inTransaction(db, async (tx) => {
        await lockDevice(tx, device);
        const [before] = await tx
          .select({
            online: isOnline(offlineAfterSeconds),
            mode: hosts.mode,
            control: hosts.control,
          })
          .from(hosts)
          .where(isThisHost);

        if (adapters.length > 0) {
          const registered = await tx
            .select({ adapterType: hostAdapters.adapterType })
            .from(hostAdapters)
            .where(and(eq(hostAdapters.orgId, orgId), eq(hostAdapters.hostId, hostId)));
          const types = new Set([...registered, ...adapters].map((a) => a.adapterType));
          if (types.size > LIMITS.adaptersPerHost) throw new ApiError('limit_reached');
          for (const adapter of adapters) {
            const reported = adapterColumns(adapter);
            await tx
              .insert(hostAdapters)
              .values({ orgId, hostId, adapterType: adapter.adapterType, ...reported })
              .onConflictDoUpdate({
                target: [hostAdapters.orgId, hostAdapters.hostId, hostAdapters.adapterType],
                set: reported,
              });
          }
        }

        const [after] = await tx
          .update(hosts)
          .set({ lastSeenAt: sql`now()`, connectorVersion, mode, control })
          .where(isThisHost)
          .returning({ lastSeenAt: hosts.lastSeenAt });
        // In SQL: a JavaScript date loses the microseconds.
        const ownCreation = tx
          .select({ createdAt: hostCredentials.createdAt })
          .from(hostCredentials)
          .where(and(eq(hostCredentials.orgId, orgId), eq(hostCredentials.id, credentialId)));
        await tx
          .update(hostCredentials)
          .set({ revokedAt: sql`now()` })
          .where(and(credentialsOf(device), lt(hostCredentials.createdAt, sql`(${ownCreation})`)));

        const events: NewEvent[] = [];
        if (!before?.online) {
          const lastSeenAt = after?.lastSeenAt?.toISOString() ?? null;
          events.push({
            type: 'host.status.changed',
            resourceId: hostId,
            payload: { status: 'online', lastSeenAt },
          });
        }
        // Without a mode, it is the first heartbeat.
        const isNews =
          before?.mode && (before.mode !== mode || policyOf(before.control) !== policyOf(control));
        if (isNews) events.push({ type: 'host.control.changed', resourceId: hostId, payload: {} });
        await recordEvents(tx, orgId, { kind: 'host', id: hostId }, events);
      });
    },

    /** Returns whether it was applied. False if an equal or newer one already was. */
    async inventory(device: Device, request: InventoryRequest): Promise<boolean> {
      return inTransaction(db, async (tx) => {
        await lockDevice(tx, device);
        return applyInventory(tx, device, request);
      });
    },
  };
}
