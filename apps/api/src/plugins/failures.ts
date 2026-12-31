interface Recent {
  failures: number;
  until: number;
}

/**
 * Counts the attempts that fail, per client and in fixed windows. Each one counts from the moment it
 * starts, so that a burst does not get in before the first of them has failed.
 */
export function createFailureLimit(max: number, windowMs: number, remembered: number) {
  const clients = new Map<string, Recent>();
  return {
    /** `retryAfter` in seconds if there is no room; otherwise, how to say that it did not fail. */
    begin(client: string): { retryAfter: number } | { forgive: () => void } {
      const now = performance.now();
      let recent = clients.get(client);
      if (!recent || recent.until <= now) {
        recent = { failures: 0, until: now + windowMs };
        // Deleted first: the order of the map is that of arrival.
        clients.delete(client);
        clients.set(client, recent);
        const [oldest] = clients.keys();
        if (clients.size > remembered && oldest !== undefined) clients.delete(oldest);
      }
      if (recent.failures >= max) return { retryAfter: Math.ceil((recent.until - now) / 1_000) };
      const mine = recent;
      mine.failures += 1;
      return {
        forgive() {
          mine.failures -= 1;
          if (mine.failures === 0 && clients.get(client) === mine) clients.delete(client);
        },
      };
    },
  };
}
