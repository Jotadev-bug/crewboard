import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// Not part of `test:e2e`: it needs PostgreSQL and a build. See docs/qa/informe-final.md.
export default defineConfig({
  testDir: '.',
  testMatch: '*.acceptance.ts',
  outputDir: join(tmpdir(), 'crewboard-acceptance-results'),
  reporter: 'list',
  workers: 1,
  timeout: 150_000,
  expect: { timeout: 15_000 },
  // No traces: they would hold passwords and pairing codes.
  use: { actionTimeout: 15_000, trace: 'off' },
});
