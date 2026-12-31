import { hostAdapters, hostControlGrants, hosts, pairingCodes } from '@crewboard/database';
import type { AdapterStatus, AgentSession, Host, MemberRole } from '@crewboard/protocol';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { type Db, inTransaction } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type Actor, recordEvents } from '../events/record.js';
import { lockActor } from '../organizations/locks.js';
import { isAtLeast } from '../organizations/roles.js';
import { revokeHostsAndCommands } from './revocation.js';
import { createPairingCode, hashOf } from './secrets.js';

const CODE_MINUTES = 10;

/** With the clock of PostgreSQL. False before the first heartbeat. */
export const isOnline = (offlineAfterSeconds: number) =>
  sql<boolean>`coalesce(${hosts.lastSeenAt} > now() - make_interval(secs => ${offlineAfterSeconds}), false)`;

/** What sessions and runs say about their host, which may be revoked. */
export const hostRef = {
  id: hosts.id,
  label: hosts.label,
  ownerUserId: hosts.ownerUserId,
  lastSeenAt: hosts.lastSeenAt,
  revokedAt: hosts.revokedAt,
};
export type HostRef = Pick<typeof hosts.$inferSelect, keyof typeof hostRef>;

export const toHostRef = (host: HostRef, online: boolean): AgentSession['host'] => ({
  id: host.id,
  label: host.label,
  ownerUserId: host.ownerUserId,
  status: host.revokedAt ? 'revoked' : online ? 'online' : 'offline',
  lastSeenAt: host.lastSeenAt?.toISOString() ?? null,
});

function toAdapterStatus(row: typeof hostAdapters.$inferSelect): AdapterStatus {
  const { adapterType, simulated, runtimeVersion, versionTested, capabilities } = row;
  if (row.available) {
    if (runtimeVersion === null || versionTested === null || capabilities === null) {
      throw new Error('An available adapter lacks its details');
    }
    return {
      adapterType,
      simulated,
      availability: { available: true, version: runtimeVersion, versionTested, capabilities },
    };
  }
  if (row.unavailableReason === null) throw new Error('An unavailable adapter lacks its reason');
  return {
    adapterType,
    simulated,
    availability: {
      available: false,
      reason: row.unavailableReason,
      ...(runtimeVersion !== null && { version: runtimeVersion }),
    },
  };
}

export type HostService = ReturnType<typeof createHostService>;

/** What people do with hosts. What a connector does is in `devices.ts`. */
export function createHostService(db: Db, offlineAfterSeconds: number) {
  return {
    async list(orgId: string, reader: { id: string; role: MemberRole }): Promise<Host[]> {
      const grants = await db
        .select()
        .from(hostControlGrants)
        .where(and(eq(hostControlGrants.orgId, orgId), eq(hostControlGrants.userId, reader.id)));
      const granted = (hostId: string, repositoryRef: string) =>
        grants.find((g) => g.hostId === hostId && g.repositoryRef === repositoryRef)?.allowed ?? [];
      const rows = await db
        .select({ host: hosts, adapter: hostAdapters, online: isOnline(offlineAfterSeconds) })
        .from(hosts)
        .leftJoin(
          hostAdapters,
          and(eq(hostAdapters.orgId, hosts.orgId), eq(hostAdapters.hostId, hosts.id)),
        )
        .where(and(eq(hosts.orgId, orgId), isNull(hosts.revokedAt)))
        .orderBy(asc(sql`lower(${hosts.label})`), asc(hosts.id), asc(hostAdapters.adapterType));
      const byId = new Map<string, Host>();
      for (const { host, adapter, online } of rows) {
        const listed = byId.get(host.id) ?? {
          id: host.id,
          label: host.label,
          os: host.os,
          ownerUserId: host.ownerUserId,
          status: online ? ('online' as const) : ('offline' as const),
          lastSeenAt: host.lastSeenAt?.toISOString() ?? null,
          mode: host.mode,
          connectorVersion: host.connectorVersion,
          pairedAt: host.createdAt.toISOString(),
          adapters: [],
          control: host.control.map((repository) => ({
            ...repository,
            // Only to show it: whoever asks for something is checked again then.
            allowedToMe: repository.allowed.filter(
              (kind) =>
                isAtLeast(reader.role, 'member') &&
                (host.ownerUserId === reader.id ||
                  granted(host.id, repository.repositoryRef).includes(kind)),
            ),
          })),
        };
        if (adapter) listed.adapters.push(toAdapterStatus(adapter));
        byId.set(host.id, listed);
      }
      return [...byId.values()];
    },

    /** Replaces the previous code of this person. The code exists only in what this returns. */
    async createCode(orgId: string, userId: string): Promise<{ code: string; expiresAt: string }> {
      const code = createPairingCode();
      const fresh = {
        codeHash: hashOf(code),
        createdAt: sql`now()`,
        expiresAt: sql`now() + make_interval(mins => ${CODE_MINUTES})`,
      };
      return inTransaction(db, async (tx) => {
        await lockActor(tx, orgId, userId, 'member');
        const [row] = await tx
          .insert(pairingCodes)
          .values({ orgId, userId, ...fresh })
          .onConflictDoUpdate({ target: [pairingCodes.orgId, pairingCodes.userId], set: fresh })
          .returning({ expiresAt: pairingCodes.expiresAt });
        if (!row) throw new Error('The pairing code was not inserted');
        return { code, expiresAt: row.expiresAt.toISOString() };
      });
    },

    /** Also when it was already revoked: then nothing changes. */
    async revoke(orgId: string, actorId: string, hostId: string): Promise<void> {
      const actor: Actor = { kind: 'user', id: actorId };
      await inTransaction(db, async (tx) => {
        const role = (await lockActor(tx, orgId, actorId, 'member')).get(actorId);
        // The owner of a host never changes, so it can be read before locking.
        const [host] = await tx
          .select({ ownerUserId: hosts.ownerUserId })
          .from(hosts)
          .where(and(eq(hosts.orgId, orgId), eq(hosts.id, hostId)));
        if (!host) throw new ApiError('not_found');
        if (host.ownerUserId !== actorId && !(role && isAtLeast(role, 'admin'))) {
          throw new ApiError('forbidden');
        }
        await recordEvents(
          tx,
          orgId,
          actor,
          await revokeHostsAndCommands(tx, orgId, actor, { hostId }),
        );
      });
    },
  };
}
