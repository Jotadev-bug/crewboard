import type { NextConfig } from 'next';

const development = process.env.NODE_ENV === 'development';

// Web and API share the origin (ADR-002), so nothing has to come from anywhere else. Inline scripts
// are the ones of Next.js: replacing 'unsafe-inline' with a nonce would make every page dynamic.
const contentSecurityPolicy = [
  "default-src 'self'",
  // React uses eval in development to rebuild the stacks of server errors.
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const config: NextConfig = {
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // Addresses name organizations and projects. Not `no-referrer`: it can turn into
          // `Origin: null`, which the API refuses (ADR-002).
          { key: 'Referrer-Policy', value: 'same-origin' },
        ],
      },
    ]),
  reactStrictMode: true,
  poweredByHeader: false,
  // `next dev` must not write in AGENTS.md: it is ours.
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: { rules: { '*.css': { loaders: ['@tailwindcss/turbopack'] } } },
};

export default config;
