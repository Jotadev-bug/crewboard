export default function setup(): void {
  if (process.env['DATABASE_URL']) return;
  if (process.env['REQUIRE_DATABASE_TESTS'] === '1') {
    throw new Error('REQUIRE_DATABASE_TESTS=1 but DATABASE_URL is not set.');
  }
  const line = '!'.repeat(78);
  console.warn(
    [
      '',
      line,
      'SKIPPED: PostgreSQL integration tests. DATABASE_URL is not set, so migrations and',
      'constraints have NOT been verified in this run. CI runs them against PostgreSQL 18.',
      line,
      '',
    ].join('\n'),
  );
}
