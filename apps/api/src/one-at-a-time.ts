/**
 * Runs the work of each key in order of arrival. It only covers this process, and ADR-002 assumes
 * that there is a single one.
 */
export function createQueue() {
  const last = new Map<string, Promise<unknown>>();
  return async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const result = (last.get(key) ?? Promise.resolve()).then(work);
    // The next one runs even if this one fails.
    const finished = result.catch(() => {});
    last.set(key, finished);
    try {
      return await result;
    } finally {
      if (last.get(key) === finished) last.delete(key);
    }
  };
}
