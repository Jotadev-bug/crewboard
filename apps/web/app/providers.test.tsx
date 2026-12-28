// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { text } from '../lib/text';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

it('never offers simulated data in production', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.resetModules();
  const { Providers } = await import('./providers');
  render(<Providers>board</Providers>);
  expect(screen.getByRole('heading').textContent).toBe(text.site.notConnectedTitle);
  expect(screen.queryByText('board')).toBeNull();
});
