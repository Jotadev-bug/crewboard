import { randomUUID } from 'node:crypto';
import { runMigrations } from '@crewboard/database';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuth } from '../../src/auth/auth.js';

const serverUrl = process.env['DATABASE_URL'] ?? '';
if (!serverUrl && process.env['REQUIRE_DATABASE_TESTS'] === '1') {
  throw new Error('REQUIRE_DATABASE_TESTS=1 but DATABASE_URL is not set.');
}

async function onServer(statement: string): Promise<void> {
  const client = new Client({ connectionString: serverUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

// ADR-002 depends on this behaviour of the installed version. Repeat it on every upgrade.
describe.skipIf(!serverUrl)('Better Auth on the existing tables', () => {
  const name = `crewboard_test_${randomUUID().replaceAll('-', '')}`;
  const email = 'ana@example.test';
  const password = 'correct horse battery';
  const issued: string[] = [];
  let pool: Pool;

  const build = (publicBaseUrl: string, sendResetToken?: (token: string) => void) =>
    createAuth({
      db: drizzle(pool),
      publicBaseUrl,
      authSecret: 'x'.repeat(40),
      log: () => {},
      ...(sendResetToken && { sendResetToken }),
    });

  beforeAll(async () => {
    await onServer(`create database ${name}`);
    const url = new URL(serverUrl);
    url.pathname = `/${name}`;
    await runMigrations(url.href);
    pool = new Pool({ connectionString: url.href });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await onServer(`drop database if exists ${name}`);
  }, 60_000);

  it('registers, signs in and reads the session', async () => {
    const auth = build('http://localhost:3000');
    const { user } = await auth.api.signUpEmail({ body: { email, password, name: 'Ana' } });
    const { rows } = await pool.query(
      `select u.id, u.display_name, u.email_verified, a.provider_id, a.access_token,
              a.password <> $2 as hashed
         from users u join auth_accounts a on a.user_id = u.id where u.email = $1`,
      [email, password],
    );
    expect(rows).toEqual([
      {
        id: user.id,
        display_name: 'Ana',
        email_verified: false,
        provider_id: 'credential',
        access_token: null,
        hashed: true,
      },
    ]);

    const { headers } = await auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    const cookie = headers.getSetCookie()[0]?.split(';')[0] ?? '';
    expect(cookie).toMatch(/^crewboard\.session_token=/);
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user.id).toBe(user.id);

    // Without its signature, the token stored in the database is useless.
    const unsigned = `crewboard.session_token=${session?.session.token}`;
    expect(await auth.api.getSession({ headers: new Headers({ cookie: unsigned }) })).toBeNull();
  });

  it('refuses a wrong password', async () => {
    await expect(
      build('http://localhost:3000').api.signInEmail({ body: { email, password: 'not this one' } }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('uses a __Host- cookie with https', async () => {
    const { headers } = await build('https://crewboard.example.test').api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    const cookie = headers.getSetCookie()[0] ?? '';
    expect(cookie).toMatch(/^__Host-crewboard\.session_token=/);
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; Path=\/(;|$)/i);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('issues a reset link whose token is not stored in plain text', async () => {
    const operator = build('http://localhost:3000', (token) => issued.push(token));
    await operator.api.requestPasswordReset({ body: { email } });
    expect(issued).toHaveLength(1);
    const token = issued[0] ?? '';

    const { rows } = await pool.query<{ row: string }>(
      'select v::text as row from auth_verifications v',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.row).not.toContain(token);

    // The web instance accepts it once, and that closes every session.
    const web = build('http://localhost:3000');
    const body = { token, newPassword: 'another long password' };
    await web.api.resetPassword({ body });
    expect((await pool.query('select 1 from auth_sessions')).rowCount).toBe(0);
    await expect(web.api.resetPassword({ body })).rejects.toMatchObject({ statusCode: 400 });
  });
});
