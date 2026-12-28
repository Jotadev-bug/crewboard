'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import { text } from '../lib/text';

// The bundler replaces NODE_ENV and drops the import: the simulated data does not reach a
// production build. The HTTP implementation of CrewboardApi goes here when DEV-005/006 exist.
const SimulatedApi =
  process.env.NODE_ENV === 'production'
    ? null
    : dynamic(() => import('../lib/api/memory/simulated-api'), {
        ssr: false,
        loading: () => <p className="p-4 text-muted">{text.site.loading}</p>,
      });

export function Providers({ children }: { children: ReactNode }) {
  if (SimulatedApi) return <SimulatedApi>{children}</SimulatedApi>;
  return (
    <main className="grid max-w-xl gap-2 p-6">
      <h1 className="text-lg font-semibold">{text.site.notConnectedTitle}</h1>
      <p>{text.site.notConnectedBody}</p>
    </main>
  );
}
