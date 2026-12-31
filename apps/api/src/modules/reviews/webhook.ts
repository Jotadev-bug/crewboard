import { repositories, reviewRefs } from '@crewboard/database';
import { type GithubPullRequestDelivery, PULL_REQUEST_STATES } from '@crewboard/protocol';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { type Db, inTransaction } from '../../database.js';
import { ApiError } from '../../errors.js';
import { recordAudit, recordEvents } from '../events/record.js';
import { lockActor } from '../organizations/locks.js';

/** How far ahead the clock of GitHub may be. */
const MAX_AHEAD_MS = 5 * 60_000;

/** `ignored`: nothing here follows that pull request. `unchanged`: it was already known. */
export type DeliveryOutcome = 'ignored' | 'unchanged' | 'updated';

export type WebhookService = ReturnType<typeof createWebhookService>;

/** Webhook of a repository in GitHub (ADR-012, points 5 to 7). Without a key it does not exist. */
export function createWebhookService(db: Db, publicOrigin: string, key: string | null) {
  /** One per repository, so that an organization cannot sign for another. `repositoryId` in lower case. */
  const secretOf = (signingKey: string, repositoryId: string) =>
    createHmac('sha256', signingKey)
      .update(`crewboard:github-webhook:v1:${repositoryId}`)
      .digest('hex');

  return {
    isEnabled: key !== null,

    /**
     * What an admin copies into GitHub. Never log it. Who saw it stays in the audit: it keeps
     * working after they stop being one.
     */
    async readSettings(
      orgId: string,
      actorId: string,
      repositoryId: string,
    ): Promise<{ url: string; secret: string } | null> {
      if (key === null) return null;
      await inTransaction(db, async (tx) => {
        await lockActor(tx, orgId, actorId, 'admin');
        await recordAudit(tx, orgId, { kind: 'user', id: actorId }, [
          { action: 'repository.webhook_secret_read', subjectId: repositoryId },
        ]);
      });
      return {
        url: `${publicOrigin}/api/v1/webhooks/github/${repositoryId}`,
        secret: secretOf(key, repositoryId),
      };
    },

    /** `body` as it arrived. `signature` must have passed GithubSignatureSchema. */
    isSignedBy(repositoryId: string, body: Buffer, signature: string): boolean {
      if (key === null) return false;
      const expected = createHmac('sha256', secretOf(key, repositoryId)).update(body).digest();
      const received = Buffer.from(signature.slice('sha256='.length), 'hex');
      return received.length === expected.length && timingSafeEqual(received, expected);
    },

    /**
     * Only after checking the signature: it is what gives access to the repository, and through it
     * to its organization. The state only goes forward, so a repeated or late delivery changes
     * nothing. For the same reason, one from the future would stop all those that come after it.
     */
    async receive(
      repositoryId: string,
      { fullName, number, state, updatedAt }: GithubPullRequestDelivery,
    ): Promise<DeliveryOutcome> {
      const prUpdatedAt = new Date(updatedAt);
      if (prUpdatedAt.getTime() > Date.now() + MAX_AHEAD_MS) {
        throw new ApiError('validation_failed');
      }
      return inTransaction(db, async (tx) => {
        const [repository] = await tx
          .select({ orgId: repositories.orgId, canonicalRemote: repositories.canonicalRemote })
          .from(repositories)
          .where(eq(repositories.id, repositoryId))
          .for('share');
        if (!repository) return 'ignored';
        const { orgId, canonicalRemote } = repository;
        if (canonicalRemote.slice(canonicalRemote.indexOf('/') + 1) !== fullName) return 'ignored';
        const references = await tx
          .select({
            id: reviewRefs.id,
            taskId: reviewRefs.taskId,
            prState: reviewRefs.prState,
            prUpdatedAt: reviewRefs.prUpdatedAt,
          })
          .from(reviewRefs)
          .where(
            and(
              eq(reviewRefs.orgId, orgId),
              eq(reviewRefs.repositoryId, repositoryId),
              eq(reviewRefs.kind, 'pull_request'),
              eq(reviewRefs.value, String(number)),
            ),
          )
          .orderBy(asc(reviewRefs.id))
          .for('no key update');
        if (references.length === 0) return 'ignored';

        // PULL_REQUEST_STATES goes from open to merged: it breaks the tie within the same second.
        const rank = PULL_REQUEST_STATES.indexOf(state);
        const older = references.filter((reference) => {
          if (!reference.prState || !reference.prUpdatedAt) return true;
          const elapsed = prUpdatedAt.getTime() - reference.prUpdatedAt.getTime();
          if (elapsed !== 0) return elapsed > 0;
          return rank > PULL_REQUEST_STATES.indexOf(reference.prState);
        });
        if (older.length === 0) return 'unchanged';
        const ids = older.map(({ id }) => id);
        await tx
          .update(reviewRefs)
          .set({ prState: state, prUpdatedAt })
          .where(and(eq(reviewRefs.orgId, orgId), inArray(reviewRefs.id, ids)));
        const changed = older.filter(({ prState }) => prState !== state);
        await recordEvents(
          tx,
          orgId,
          { kind: 'system' },
          changed.map(({ id: resourceId, taskId }) => ({
            type: 'review.updated',
            resourceId,
            payload: { taskId },
          })),
        );
        return changed.length > 0 ? 'updated' : 'unchanged';
      });
    },
  };
}
