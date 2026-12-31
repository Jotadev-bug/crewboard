import { defineConfig } from 'vitest/config';
import type { Reporter } from 'vitest/node';

// With REQUIRE_DATABASE_TESTS=1 (CI) any skipped test fails the run, whatever the reason.
const failOnSkipped: Reporter = {
  onTestRunEnd(modules) {
    if (process.env['REQUIRE_DATABASE_TESTS'] !== '1') return;
    const skipped = modules.flatMap((module) => [...module.children.allTests('skipped')]);
    if (skipped.length === 0) return;
    console.error(`REQUIRE_DATABASE_TESTS=1 but ${skipped.length} test(s) were skipped.`);
    process.exitCode = 1;
  },
};

export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['test/integration/global-setup.ts'],
    reporters: ['default', failOnSkipped],
    // They share one PostgreSQL. With a file per core, a burst waits so long that the API answers 503.
    maxWorkers: 4,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
