import { runMigrations } from './migrate.js';

const databaseUrl = process.env['DATABASE_URL'];

if (!databaseUrl) {
  console.error('DATABASE_URL is not set.');
  process.exitCode = 1;
} else if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) {
  // Anything else is not rejected by pg, which may use part of the password as a database name.
  console.error('DATABASE_URL must start with postgresql:// or postgres://.');
  process.exitCode = 1;
} else {
  try {
    await runMigrations(databaseUrl);
    console.log('Migrations applied.');
  } catch (error) {
    // Never print the message or the whole error: they may repeat parts of a malformed URL,
    // password included.
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const code = (cause as { code?: unknown } | null)?.code;
    console.error(`Migration failed. Error code: ${typeof code === 'string' ? code : 'none'}`);
    process.exitCode = 1;
  }
}
