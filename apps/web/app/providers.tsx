'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import { ApiProvider } from '../lib/api/context';
import { HttpApi } from '../lib/api/http-api';
import { text } from '../lib/text';

// The bundler replaces both variables and drops the import: the simulated data does not reach a
// production build, whatever its environment says.
const SimulatedApi =
  process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_SIMULATED_DATA === '1'
    ? dynamic(() => import('../lib/api/memory/simulated-api'), {
        ssr: false,
        loading: () => <p className="p-4 text-muted">{text.site.loading}</p>,
      })
    : null;

/** Without state: everything about the person is in the cookie and in the query client. */
const httpApi = new HttpApi();

export function Providers({ children }: { children: ReactNode }) {
  if (SimulatedApi) return <SimulatedApi>{children}</SimulatedApi>;
  return <ApiProvider api={httpApi}>{children}</ApiProvider>;
}
