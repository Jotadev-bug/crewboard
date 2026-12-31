import { Client } from 'pg';
import { EVENTS_CHANNEL } from './record.js';

/**
 * A connection of its own that hears which organizations have new events. It only makes them arrive
 * sooner: whoever uses it also has to look from time to time, because a notice can be lost.
 */
export function createListener(
  databaseUrl: string,
  onNotice: (orgId: string) => void,
  onError: (error: unknown) => void,
) {
  let client: Client | undefined;
  let closed = false;

  return {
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
        if (payload) onNotice(payload);
      });
      current
        .connect()
        .then(() => current.query(`listen ${EVENTS_CHANNEL}`))
        .catch(discard);
    },

    async close(): Promise<void> {
      closed = true;
      await client?.end().catch(() => {});
    },
  };
}
