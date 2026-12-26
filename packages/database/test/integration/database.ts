import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { describe } from 'vitest';

const serverUrl = process.env['DATABASE_URL'] ?? '';

/** Skips the suite without DATABASE_URL; global-setup.ts prints the warning. */
export const describeWithDatabase = describe.skipIf(serverUrl === '');

async function onServer(statement: string): Promise<void> {
  const client = new Client({ connectionString: serverUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

export interface TestDatabase {
  url: string;
  drop: () => Promise<void>;
}

/**
 * Creates an empty database on the server of DATABASE_URL, whose own database is never modified.
 * The user needs permission to create databases.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `crewboard_test_${randomUUID().replaceAll('-', '')}`;
  await onServer(`create database ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return {
    url: url.href,
    drop: () => onServer(`drop database if exists ${name} with (force)`),
  };
}
