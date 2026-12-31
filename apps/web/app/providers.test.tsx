// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useApi } from '../lib/api/context';
import { HttpApi } from '../lib/api/http-api';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it.each([
  ['production', '1'],
  ['development', ''],
])(
  'uses the real API in %s with the simulated data set to "%s"',
  async (environment, simulated) => {
    vi.stubEnv('NODE_ENV', environment);
    vi.stubEnv('NEXT_PUBLIC_SIMULATED_DATA', simulated);
    vi.resetModules();
    const { Providers } = await import('./providers');
    const context = await import('../lib/api/context');
    let api: unknown;
    const Probe = () => {
      api = (context.useApi as typeof useApi)();
      return null;
    };
    render(
      <Providers>
        <Probe />
      </Providers>,
    );
    expect((api as object).constructor.name).toBe(HttpApi.name);
  },
);
