'use client';

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, type ReactNode, use, useCallback, useState } from 'react';
import type { CrewboardApi } from './client';
import { hasCode, isTemporary, retryDelay } from './errors';
import { queryKeys } from './query-keys';

const ApiContext = createContext<CrewboardApi | null>(null);

export function useApi(): CrewboardApi {
  const api = use(ApiContext);
  if (!api) throw new Error('useApi needs an ApiProvider');
  return api;
}

const SessionContext = createContext<(() => void) | null>(null);

/**
 * For when someone signs in or out: forgets what the previous person had loaded, written
 * or pending. The end of a session is not that: whoever comes back finds their draft.
 */
export function useResetSession(): () => void {
  const reset = use(SessionContext);
  if (!reset) throw new Error('useResetSession needs an ApiProvider');
  return reset;
}

export function createQueryClient(): QueryClient {
  // The role on screen, or even belonging to the organization, was out of date.
  const onError = (error: Error) => {
    if (hasCode(error, 'forbidden')) {
      void client.invalidateQueries({ queryKey: queryKeys.organizations });
    }
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        // Reads keep trying while the problem may pass; the page says so meanwhile.
        retry: (_failures, error) => isTemporary(error),
        retryDelay,
        refetchOnReconnect: 'always',
      },
      // Never paused to be sent later nor repeated: the person decides with fresh data.
      mutations: { retry: false, networkMode: 'always' },
    },
  });
  return client;
}

export function ApiProvider({ api, children }: { api: CrewboardApi; children: ReactNode }) {
  const [{ id, queryClient }, setSession] = useState(() => ({
    id: 0,
    queryClient: createQueryClient(),
  }));
  // A new client besides emptying the old one: an answer still on its way would write in it.
  const reset = useCallback(() => {
    queryClient.clear();
    setSession({ id: id + 1, queryClient: createQueryClient() });
  }, [id, queryClient]);
  return (
    <ApiContext value={api}>
      <SessionContext value={reset}>
        {/* The key also forgets the state of what is below. */}
        <QueryClientProvider key={id} client={queryClient}>
          {children}
        </QueryClientProvider>
      </SessionContext>
    </ApiContext>
  );
}
