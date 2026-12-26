import { runMigrations } from './migrate.js';

const databaseUrl = process.env['DATABASE_URL'];

if (!databaseUrl) {
  console.error('DATABASE_URL is not set.');
  process.exitCode = 1;
} else {
  try {
    await runMigrations(databaseUrl);
    console.log('Migrations applied.');
  } catch (error) {
    // Never print the whole error: a malformed URL travels in it, password included.
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const code = (cause as { code?: unknown } | null)?.code;
    // Connection errors may have a code and no message.
    const message = cause instanceof Error ? cause.message : '';
    console.error(['Migration failed.', message, code].filter(Boolean).join(' '));
    process.exitCode = 1;
  }
}
