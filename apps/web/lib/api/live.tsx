'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { useApi } from './context';
import { LiveUpdates } from './live-updates';

const LiveContext = createContext<LiveUpdates | null>(null);

/** Above the pages of an organization: they share the stream, and changing page keeps it. */
export function LiveUpdatesProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [live] = useState(() => new LiveUpdates(api, queryClient));
  useEffect(() => () => live.stop(), [live]);
  return <LiveContext value={live}>{children}</LiveContext>;
}

/** Null outside an organization. */
export const useLive = () => use(LiveContext);

/**
 * Follows the changes of the others while the page is open. A page with a board passes its cursor,
 * or null until it loads; a page without one, nothing.
 */
export function useFollow(orgId: string, cursor?: string | null): void {
  const live = useLive();
  const waiting = cursor === null;
  // Only the first cursor counts: from then on, the stream has its own.
  useEffect(() => {
    if (cursor !== null) live?.start(orgId, cursor);
  }, [live, orgId, waiting]);
}

const never = () => () => undefined;

export function useLiveLost(): boolean {
  const live = useLive();
  return useSyncExternalStore(
    live?.subscribe ?? never,
    () => live?.lost ?? false,
    () => false,
  );
}
