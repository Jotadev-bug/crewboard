'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, type ReactNode, use, useState } from 'react';
import type { CrewboardApi } from './client';
import { isTemporary, retryDelay } from './errors';

const ApiContext = createContext<CrewboardApi | null>(null);

export function useApi(): CrewboardApi {
  const api = use(ApiContext);
  if (!api) throw new Error('useApi needs an ApiProvider');
  return api;
}

export const createQueryClient = () =>
  new QueryClient({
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

export function ApiProvider({ api, children }: { api: CrewboardApi; children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  return (
    <ApiContext value={api}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ApiContext>
  );
}
