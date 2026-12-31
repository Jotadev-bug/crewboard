import { authSessions, authVerifications } from '@crewboard/database';
import { and, eq, lt, ne, or, sql } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Db } from '../../database.js';

/** However much it is used (ADR-002, point 2). The library has no such maximum. */
const MAX_SESSION_DAYS = 30;

export const isTooOld = (createdAt: Date) =>
  Date.now() - createdAt.getTime() > MAX_SESSION_DAYS * 24 * 60 * 60 * 1000;

/** The same maximum, for a query. */
export const oldestSession = sql`now() - make_interval(days => ${MAX_SESSION_DAYS})`;

const SWEEP_RETRIES_MS = [100, 300, 900];

/**
 * Second deletion, once a new password is committed. The library deletes the sessions *before* it
 * saves the hash, so someone signing in at that moment with the old password would keep theirs.
 * Reset links are deleted too: the library leaves the older ones alive.
 */
export async function sweepSessions(db: Db, userId: string, keepToken?: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await db.transaction(async (tx) => {
        await tx
          .delete(authSessions)
          .where(
            and(
              eq(authSessions.userId, userId),
              keepToken === undefined ? undefined : ne(authSessions.token, keepToken),
            ),
          );
        await tx.delete(authVerifications).where(eq(authVerifications.value, userId));
      });
      return;
    } catch (error) {
      const delay = SWEEP_RETRIES_MS[attempt];
      if (delay === undefined) throw error;
      await sleep(delay);
    }
  }
}

/** Daily cleanup. Nothing depends on it: expired rows are already refused when used. */
export async function deleteExpired(db: Db): Promise<void> {
  await db
    .delete(authSessions)
    .where(or(lt(authSessions.expiresAt, sql`now()`), lt(authSessions.createdAt, oldestSession)));
  await db
    .delete(authVerifications)
    .where(
      or(
        lt(authVerifications.expiresAt, sql`now()`),
        lt(authVerifications.createdAt, oldestSession),
      ),
    );
}
