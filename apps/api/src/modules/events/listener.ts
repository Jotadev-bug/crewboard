import { Client } from 'pg';
import { EVENTS_CHANNEL } from './record.js';

/** Undefined when it starts to listen: anything may have happened before. */
export type OnNotice = (orgId: string | undefined) => void;

export type Listener = ReturnType<typeof createListener>;

/**
 * A connection of its own that hears which organizations have new events. It only makes them arrive
 * sooner: whoever uses it also has to look from time to time, because a notice can be lost.
 */
export function createListener(databaseUrl: string, onError: (error: unknown) => void) {
  const subscribers = new Set<OnNotice>();
  const notify: OnNotice = (orgId) => {
    for (const onNotice of subscribers) onNotice(orgId);
  };
  let client: Client | undefined;
  let closed = false;

  return {
    /** Returns how to stop hearing them. */
    subscribe(onNotice: OnNotice): () => void {
      subscribers.add(onNotice);
      return () => void subscribers.delete(onNotice);
    },

    /** Connects unless it already is, or is trying. Call it again to recover a lost connection. */
    ensure(): void {
      if (client || closed) return;
      const current = new Client({
        connectionString: databaseUrl,
        connectionTimeoutMillis: 5_000,
        keepAlive: true,
      });
      client = current;
      const discard = (error?: unknown) => {
        if (client !== current) return;
        client = undefined;
        if (closed) return;
        onError(error);
        current.end().catch(() => {});
      };
      current.on('error', discard);
      current.on('end', () => discard());
      current.on('notification', ({ payload }) => {
        if (payload) notify(payload);
      });
      current
        .connect()
        .then(() => current.query(`listen ${EVENTS_CHANNEL}`))
        .then(() => notify(undefined))
        .catch(discard);
    },

    async close(): Promise<void> {
      closed = true;
      await client?.end().catch(() => {});
    },
  };
}
