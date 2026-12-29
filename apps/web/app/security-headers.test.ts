import { afterEach, describe, expect, it, vi } from 'vitest';

const headersIn = async (environment: 'production' | 'development') => {
  vi.stubEnv('NODE_ENV', environment);
  vi.resetModules();
  const { default: config } = await import('../next.config');
  const [rule, ...others] = (await config.headers?.()) ?? [];
  expect(others).toEqual([]);
  expect(rule?.source).toBe('/:path*');
  return new Map(rule?.headers.map(({ key, value }) => [key, value]));
};

afterEach(() => vi.unstubAllEnvs());

describe('security headers', () => {
  it('nobody can frame the page nor load what is not ours', async () => {
    const headers = await headersIn('production');
    const policy = headers.get('Content-Security-Policy')!.split('; ');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("object-src 'none'");
    expect(policy.join()).not.toContain('unsafe-eval');
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Referrer-Policy')).toBe('same-origin');
  });

  it('only development allows eval, which React needs there', async () => {
    const headers = await headersIn('development');
    expect(headers.get('Content-Security-Policy')).toContain("'unsafe-eval'");
  });
});
