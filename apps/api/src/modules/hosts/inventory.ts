import { agentSessions, hostAdapters, runs } from '@crewboard/database';
import { type InventoryRequest, LIMITS, type RuntimeSession } from '@crewboard/protocol';
import { and, asc, count, eq, inArray, isNull, notExists, notInArray, or, sql } from 'drizzle-orm';
import type { Tx } from '../../database.js';
import { ApiError } from '../../errors.js';
import { type NewEvent, recordEvents } from '../events/record.js';
import { followSessions } from '../runs/following.js';

type Row = typeof agentSessions.$inferSelect;
type Metadata = Row['metadata'];

const METADATA_KEYS = [
  'kind',
  'agentType',
  'lastTurnOutcome',
  'repositoryRef',
  'workspaceRef',
  'branch',
] as const satisfies readonly (keyof Metadata)[];

/** Field by field: nothing else that a connector sends is stored. */
const metadataOf = (session: RuntimeSession): Metadata =>
  Object.fromEntries(
    METADATA_KEYS.flatMap((key) => (session[key] === undefined ? [] : [[key, session[key]]])),
  );

const looksTheSame = (row: Row, state: Row['runtimeState'], metadata: Metadata) =>
  row.listed &&
  row.runtimeState === state &&
  METADATA_KEYS.every((key) => row.metadata[key] === metadata[key]);

function sessionEvent(row: Row): NewEvent {
  const { lastTurnOutcome } = row.metadata;
  return {
    type: 'agent.session.updated',
    resourceId: row.id,
    payload: {
      hostId: row.hostId,
      state: row.runtimeState,
      ...(lastTurnOutcome !== undefined && { lastTurnOutcome }),
      listed: row.listed,
      sourceSequence: row.lastSequence,
      observedAt: row.observedAt.toISOString(),
    },
  };
}

/**
 * Keeps a host within `LIMITS.sessionsPerHost`. Never deletes what the inventory has just seen, nor
 * a session with a task or a run. Returns the ones that were still listed: with omissions, nobody
 * says that they are gone.
 */
async function forgetOldest(
  tx: Tx,
  { orgId, hostId, adapterType }: { orgId: string; hostId: string; adapterType: string },
  seen: string[],
): Promise<Row[]> {
  const ofHost = and(eq(agentSessions.orgId, orgId), eq(agentSessions.hostId, hostId));
  const [saved] = await tx.select({ total: count() }).from(agentSessions).where(ofHost);
  const excess = (saved?.total ?? 0) - LIMITS.sessionsPerHost;
  if (excess <= 0) return [];
  const oldest = tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(
      and(
        ofHost,
        isNull(agentSessions.taskId),
        or(
          eq(agentSessions.listed, false),
          and(
            eq(agentSessions.adapterType, adapterType),
            notInArray(agentSessions.externalSessionId, seen),
          ),
        ),
        notExists(
          tx
            .select({ id: runs.id })
            .from(runs)
            .where(
              and(
                eq(runs.orgId, agentSessions.orgId),
                eq(runs.hostId, agentSessions.hostId),
                eq(runs.agentSessionId, agentSessions.id),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(agentSessions.listed), asc(agentSessions.observedAt), asc(agentSessions.id))
    .limit(excess);
  const forgotten = await tx
    .delete(agentSessions)
    .where(and(ofHost, inArray(agentSessions.id, oldest)))
    .returning();
  return forgotten.filter((row) => row.listed).map((row) => ({ ...row, listed: false }));
}

/**
 * Saves a full snapshot of one adapter, unless an equal or newer one was already saved: then it
 * returns false. The rows of the table in docs/protocol/README.md, in the same order.
 *
 * The host must be locked: it is what puts two inventories of the same adapter one after the other.
 */
export async function applyInventory(
  tx: Tx,
  { orgId, hostId }: { orgId: string; hostId: string },
  { adapterType, epoch, sequence, inventory }: InventoryRequest,
): Promise<boolean> {
  const isThisAdapter = and(
    eq(hostAdapters.orgId, orgId),
    eq(hostAdapters.hostId, hostId),
    eq(hostAdapters.adapterType, adapterType),
  );
  const [adapter] = await tx
    .select({ epoch: hostAdapters.inventoryEpoch, sequence: hostAdapters.inventorySequence })
    .from(hostAdapters)
    .where(isThisAdapter);
  if (!adapter) throw new ApiError('adapter_not_registered');
  if (adapter.epoch === epoch) {
    if (sequence <= (adapter.sequence ?? 0)) return false;
  } else if (sequence !== 1) {
    throw new ApiError('inventory_epoch_mismatch');
  }

  await tx
    .update(hostAdapters)
    .set({
      inventoryEpoch: epoch,
      inventorySequence: sequence,
      inventoryObservedAt: new Date(inventory.observedAt),
      inventoryOmissions: [...new Set(inventory.omissions)],
    })
    .where(isThisAdapter);

  const { sessions } = inventory;
  const externalIds = sessions.map((session) => session.externalId);
  const known = await tx
    .select()
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.orgId, orgId),
        eq(agentSessions.hostId, hostId),
        eq(agentSessions.adapterType, adapterType),
        or(eq(agentSessions.listed, true), inArray(agentSessions.externalSessionId, externalIds)),
      ),
    );
  const before = new Map(known.map((row) => [row.externalSessionId, row]));
  const changed: Row[] = [];

  if (sessions.length > 0) {
    const saved = await tx
      .insert(agentSessions)
      .values(
        sessions.map((session) => ({
          orgId,
          hostId,
          adapterType,
          externalSessionId: session.externalId,
          runtimeState: session.state,
          observedAt: new Date(session.observedAt),
          lastSequence: sequence,
          metadata: metadataOf(session),
        })),
      )
      .onConflictDoUpdate({
        target: [
          agentSessions.orgId,
          agentSessions.hostId,
          agentSessions.adapterType,
          agentSessions.externalSessionId,
        ],
        set: {
          runtimeState: sql`excluded.runtime_state`,
          listed: true,
          observedAt: sql`excluded.observed_at`,
          lastSequence: sql`excluded.last_sequence`,
          metadata: sql`excluded.metadata`,
        },
      })
      .returning();
    for (const row of saved) {
      const previous = before.get(row.externalSessionId);
      if (!previous || !looksTheSame(previous, row.runtimeState, row.metadata)) changed.push(row);
    }
  }

  // With omissions, a session that is missing may simply not have been seen. Even without them it
  // has not ended: it keeps its last state and when that was observed.
  const seen = new Set(externalIds);
  const missing = known.filter((row) => row.listed && !seen.has(row.externalSessionId));
  if (inventory.omissions.length === 0 && missing.length > 0) {
    const unlisted = await tx
      .update(agentSessions)
      .set({ listed: false, lastSequence: sequence })
      .where(
        and(
          eq(agentSessions.orgId, orgId),
          eq(agentSessions.hostId, hostId),
          inArray(
            agentSessions.id,
            missing.map((row) => row.id),
          ),
        ),
      )
      .returning();
    changed.push(...unlisted);
  }

  // Before forgetting any: it gives runs their session.
  const followed = await followSessions(tx, { orgId, hostId, adapterType });
  if (externalIds.some((id) => !before.has(id))) {
    changed.push(...(await forgetOldest(tx, { orgId, hostId, adapterType }, externalIds)));
  }
  await recordEvents(tx, orgId, { kind: 'host', id: hostId }, [
    ...changed.map(sessionEvent),
    ...followed,
  ]);
  return true;
}
