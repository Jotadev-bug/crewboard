import { auditEntries, events, orgEventCursors } from '@crewboard/database';
import { type DomainEvent, PROTOCOL_VERSION } from '@crewboard/protocol';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../../database.js';

/** `NOTIFY` channel. Its payload is the organization that has new events. */
export const EVENTS_CHANNEL = 'crewboard_events';

/** `system` is the instance operator, who has no account (ADR-002, point 5). */
export type Actor = { kind: 'user' | 'host'; id: string } | { kind: 'system' };

type Unsent<E> = E extends DomainEvent ? Pick<E, 'type' | 'resourceId' | 'payload'> : never;
export type NewEvent = Unsent<DomainEvent>;

export type AuditAction =
  | 'organization.created'
  | 'invitation.created'
  | 'invitation.revoked'
  | 'invitation.accepted'
  | 'member.role_changed'
  | 'member.removed'
  | 'member.left'
  | 'host.paired'
  | 'host.token_rotated'
  | 'host.revoked'
  | 'host.grants_changed'
  | 'run.requested'
  | 'run.message_requested'
  | 'run.cancel_requested'
  | 'run.attached'
  | 'run.closed'
  | 'repository.webhook_secret_read';

export interface NewAuditEntry {
  action: AuditAction;
  subjectId: string;
}

const actorColumns = (actor: Actor) => ({
  actorKind: actor.kind,
  actorId: actor.kind === 'system' ? null : actor.id,
});

// PostgreSQL admits 65 535 parameters per statement.
const ROWS_PER_INSERT = 1_000;

/** Without emails or tokens: only ids. */
export async function recordAudit(
  tx: Tx,
  orgId: string,
  actor: Actor,
  entries: readonly NewAuditEntry[],
): Promise<void> {
  for (let i = 0; i < entries.length; i += ROWS_PER_INSERT) {
    await tx.insert(auditEntries).values(
      entries.slice(i, i + ROWS_PER_INSERT).map((entry) => ({
        orgId,
        ...actorColumns(actor),
        action: entry.action,
        subjectId: entry.subjectId,
        outcome: 'succeeded',
      })),
    );
  }
}

/**
 * Call it last: it locks the cursor of the organization until the commit, so that events become
 * visible in the order of their cursors (ADR-003).
 */
export async function recordEvents(
  tx: Tx,
  orgId: string,
  actor: Actor,
  newEvents: readonly NewEvent[],
): Promise<void> {
  if (newEvents.length === 0) return;
  const [row] = await tx
    .update(orgEventCursors)
    .set({ lastCursor: sql`${orgEventCursors.lastCursor} + ${newEvents.length}` })
    .where(eq(orgEventCursors.orgId, orgId))
    .returning({ lastCursor: orgEventCursors.lastCursor });
  if (!row) throw new Error('The organization has no event cursor');
  const first = row.lastCursor - BigInt(newEvents.length) + 1n;
  for (let i = 0; i < newEvents.length; i += ROWS_PER_INSERT) {
    await tx.insert(events).values(
      newEvents.slice(i, i + ROWS_PER_INSERT).map((event, j) => ({
        orgId,
        cursor: first + BigInt(i + j),
        schemaVersion: PROTOCOL_VERSION,
        type: event.type,
        resourceId: event.resourceId,
        ...actorColumns(actor),
        payload: event.payload,
      })),
    );
  }
  // PostgreSQL sends it when the transaction commits, and never if it does not.
  await tx.execute(sql`select pg_notify(${EVENTS_CHANNEL}, ${orgId})`);
}
