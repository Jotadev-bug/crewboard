'use client';

import { useEffect, useState } from 'react';

/**
 * Only in memory: it is a credential. Outside React because signing in forgets the state of the
 * page, and the invitation still has to be accepted afterwards.
 */
const held = new Map<string, string>();

/**
 * The token after `#` in a link of an invitation or a new password. It is taken off the address bar
 * as soon as it is read (ADR-002, points 5 and 6). Undefined until then; null if there is none.
 */
export function useLinkToken(page: '/invite' | '/reset') {
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    const read = () => {
      const fresh = window.location.hash.slice(1);
      if (fresh) {
        held.set(page, fresh);
        // After the router starts to follow the address: it would write the old one back.
        queueMicrotask(() => window.history.replaceState(null, '', window.location.pathname));
      }
      setToken(held.get(page) ?? null);
    };
    read();
    // Another link pasted on this same page does not load it again.
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [page]);
  const forget = () => {
    held.delete(page);
  };
  return { token, forget };
}
