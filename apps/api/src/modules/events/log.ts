import { authSessions, events, organizationMembers, orgEventCursors } from '@crewboard/database';
import { sql } from 'drizzle-orm';
import type { Db } from '../../database.js';
import { oldestSession } from '../auth/sessions.js';

/** Whose permission a stream depends on: the session must live and the person still be a member. */
export interface Subscriber {
  sessionId: string;
  userId: string;
  orgId: string;
}

export interface StoredEvent {
  cursor: bigint;
  /** As it was stored. It is validated before it leaves the API. */
  event: unknown;
}

export interface Batch {
  /** Positions, in the list that was asked for, of those who still have permission. */
  allowed: Set<number>;
  first: bigint;
  last: bigint;
  events: StoredEvent[];
}

/** Without renewing it: a forgotten tab would keep the session alive (ADR-002, point 9). */
const sessionIsAlive = sql`${authSessions.expiresAt} > now() and ${authSessions.createdAt} > ${oldestSession}`;

const uuids = (values: string[]) => sql`${sql.param(values)}::uuid[]`;

/** Every query about the stream. All of them look at the permission and the events at once. */
export function createEventLog(db: Db) {
  return {
    /** For opening one: says which part of the permission is missing. */
    async stateFor({ sessionId, userId, orgId }: Subscriber) {
      const { rows } = await db.execute<{
        last: string;
        first: string;
        has_session: boolean;
        is_member: boolean;
      }>(sql`
        select ${orgEventCursors.lastCursor}::text as last,
               ${orgEventCursors.minCursor}::text as first,
               exists (select 1 from ${authSessions}
                        where ${authSessions.id} = ${sessionId}
                          and ${authSessions.userId} = ${userId}
                          and ${sessionIsAlive}) as has_session,
               exists (select 1 from ${organizationMembers}
                        where ${organizationMembers.orgId} = ${orgId}
                          and ${organizationMembers.userId} = ${userId}) as is_member
          from ${orgEventCursors} where ${orgEventCursors.orgId} = ${orgId}`);
      const [row] = rows;
      if (!row) throw new Error('The organization has no event cursor');
      return {
        last: BigInt(row.last),
        first: BigInt(row.first),
        hasSession: row.has_session,
        isMember: row.is_member,
      };
    },

    /** Last cursor of the organization of each one who still has permission, by position. */
    async check(subscribers: readonly Subscriber[]): Promise<Map<number, bigint>> {
      const { rows } = await db.execute<{ n: number; last: string }>(sql`
        select asked.n::int as n, ${orgEventCursors.lastCursor}::text as last
          from unnest(${uuids(subscribers.map((s) => s.sessionId))},
                      ${uuids(subscribers.map((s) => s.userId))},
                      ${uuids(subscribers.map((s) => s.orgId))})
               with ordinality as asked (session_id, user_id, org_id, n)
          join ${authSessions} on ${authSessions.id} = asked.session_id
           and ${authSessions.userId} = asked.user_id and ${sessionIsAlive}
          join ${organizationMembers} on ${organizationMembers.orgId} = asked.org_id
           and ${organizationMembers.userId} = asked.user_id
          join ${orgEventCursors} on ${orgEventCursors.orgId} = asked.org_id`);
      return new Map(rows.map(({ n, last }) => [n - 1, BigInt(last)]));
    },

    /**
     * Events after a cursor, for several people of the same organization. It is one statement, so
     * nothing that happened after someone lost their permission is ever read for them.
     */
    async read(
      orgId: string,
      after: bigint,
      limit: number,
      subscribers: readonly Subscriber[],
    ): Promise<Batch> {
      const { rows } = await db.execute<{
        first: string;
        last: string;
        allowed: number[];
        events: { cursor: string; event: unknown }[];
      }>(sql`
        select ${orgEventCursors.minCursor}::text as first,
               ${orgEventCursors.lastCursor}::text as last,
               (select coalesce(array_agg(asked.n::int), '{}')
                  from unnest(${uuids(subscribers.map((s) => s.sessionId))},
                              ${uuids(subscribers.map((s) => s.userId))})
                       with ordinality as asked (session_id, user_id, n)
                  join ${authSessions} on ${authSessions.id} = asked.session_id
                   and ${authSessions.userId} = asked.user_id and ${sessionIsAlive}
                  join ${organizationMembers} on ${organizationMembers.orgId} = ${orgId}
                   and ${organizationMembers.userId} = asked.user_id) as allowed,
               (select coalesce(json_agg(json_build_object(
                         'cursor', next.cursor::text,
                         'event', json_build_object(
                           'schemaVersion', next.schema_version,
                           'eventId', next.id,
                           'orgId', next.org_id,
                           'type', next.type,
                           'resourceId', next.resource_id,
                           'occurredAt', to_char(next.created_at at time zone 'utc',
                                                 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                           'payload', next.payload)) order by next.cursor), '[]')
                  from (select * from ${events}
                         where ${events.orgId} = ${orgId} and ${events.cursor} > ${after}
                         order by ${events.cursor} limit ${limit}) as next) as events
          from ${orgEventCursors} where ${orgEventCursors.orgId} = ${orgId}`);
      const [row] = rows;
      if (!row) throw new Error('The organization has no event cursor');
      return {
        allowed: new Set(row.allowed.map((n) => n - 1)),
        first: BigInt(row.first),
        last: BigInt(row.last),
        events: row.events.map(({ cursor, event }) => ({ cursor: BigInt(cursor), event })),
      };
    },
  };
}
