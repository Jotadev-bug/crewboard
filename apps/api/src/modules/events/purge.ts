import { events, orgEventCursors } from '@crewboard/database';
import { gt, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { type Db, inTransaction } from '../../database.js';

export const PURGE_INTERVAL_MS = 10 * 60_000;

/**
 * Of each organization, whatever their age: a host that reports changes without pause would fill the
 * disk long before the first of them is old.
 */
const MAX_EVENTS = 1_000_000;
/** Few enough for the deletion not to delay whoever is recording events. */
const EVENTS_PER_DELETE = 5_000;

export interface Retention {
  days: number;
  maxEvents?: number;
}

/** Returns whether there may be more. */
async function purgeSome(
  db: Db,
  orgId: string,
  { days, maxEvents = MAX_EVENTS }: Retention,
): Promise<boolean> {
  return inTransaction(db, async (tx) => {
    // Up to the first one that stays: what is deleted is always a prefix (ADR-003, point 6).
    const { rows } = await tx.execute<{ last: string | null; total: number }>(sql`
      with oldest as (
        select ${events.cursor} as cursor,
               ${events.createdAt} < now() - make_interval(days => ${days})
                 or ${events.cursor} <= ${orgEventCursors.lastCursor} - ${maxEvents}::bigint as expired
          from ${events}
          join ${orgEventCursors} on ${orgEventCursors.orgId} = ${events.orgId}
         where ${events.orgId} = ${orgId}
         order by ${events.cursor} limit ${EVENTS_PER_DELETE})
      select max(cursor)::text as last, count(*)::int as total from oldest
       where not exists (select 1 from oldest as kept
                          where not kept.expired and kept.cursor <= oldest.cursor)`);
    const [prefix] = rows;
    if (!prefix || prefix.last === null) return false;
    await tx.execute(sql`
      delete from ${events}
       where ${events.orgId} = ${orgId} and ${events.cursor} <= ${prefix.last}::bigint`);
    // Last: it stops those who record events until the commit.
    await tx.execute(sql`
      update ${orgEventCursors} set min_cursor = greatest(min_cursor, ${prefix.last}::bigint)
       where ${orgEventCursors.orgId} = ${orgId}`);
    return prefix.total === EVENTS_PER_DELETE;
  });
}

/** Whoever comes back with a cursor older than what is left gets `resync` (ADR-004). */
export async function purgeEvents(
  db: Db,
  log: Pick<FastifyBaseLogger, 'error'>,
  retention: Retention,
): Promise<void> {
  const withEvents = await db
    .select({ orgId: orgEventCursors.orgId })
    .from(orgEventCursors)
    .where(gt(orgEventCursors.lastCursor, orgEventCursors.minCursor));
  for (const { orgId } of withEvents) {
    try {
      while (await purgeSome(db, orgId, retention));
    } catch (err) {
      // The others do not wait for this one. The next round tries again.
      log.error({ event: 'events.purge_failed', orgId, err }, 'events not purged');
    }
  }
}
