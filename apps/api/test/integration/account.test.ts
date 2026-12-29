import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type App,
  Browser,
  createHarness,
  describeWithDatabase,
  failOn,
  type Harness,
  PASSWORD,
  pauseOn,
  type Reply,
  rowsOf,
  tokenOf,
  uniqueEmail,
} from './harness.js';

const NEW_PASSWORD = 'another long password';

describeWithDatabase('accounts and sessions', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const signIn = (app: App, email: string, password = PASSWORD, browser = new Browser(app)) =>
    browser.post('/auth/sign-in', { email, password }).then((reply) => ({ reply, browser }));

  const sessionsOf = (userId: string) =>
    rowsOf<{ id: string; token: string }>(
      h.pool,
      'select id, token from auth_sessions where user_id = $1',
      [userId],
    );

  const issueReset = async (email: string) => {
    const { code, out } = await h.operator(['reset-password', '--email', email]);
    expect(code).toBe(0);
    return tokenOf(out);
  };

  describe('register and sign in', () => {
    it('registers, answers without the token and reads the person back', async () => {
      const browser = new Browser(h.app);
      const email = uniqueEmail('ana');
      const reply = await browser.post('/auth/register', {
        email: ` ${email.toUpperCase()} `,
        displayName: 'Ana',
        password: PASSWORD,
      });
      expect(reply.status).toBe(201);
      expect(reply.headers['cache-control']).toBe('no-store');
      expect(reply.body).toEqual({
        schemaVersion: 1,
        user: { id: expect.any(String), email, displayName: 'Ana' },
      });
      expect(reply.setCookie).toHaveLength(1);
      expect(reply.setCookie[0]).toMatch(
        /^crewboard\.session_token=[^;]+; Max-Age=604800; Path=\/; HttpOnly; SameSite=Lax$/,
      );
      expect((await browser.get('/me')).body).toEqual(reply.body);
    });

    it('refuses an email that is taken, also when two register at once', async () => {
      const email = uniqueEmail();
      const body = { email, displayName: 'Ana', password: PASSWORD };
      const replies = await Promise.all([
        new Browser(h.app).post('/auth/register', body),
        new Browser(h.app).post('/auth/register', body),
      ]);
      expect(replies.map(({ status }) => status).sort()).toEqual([201, 409]);
      const third = await new Browser(h.app).post('/auth/register', body);
      expect(third).toMatchObject({ status: 409, body: { error: { code: 'email_taken' } } });
      expect(third.setCookie).toEqual([]);
    });

    it('answers the same to a wrong password and to an unknown email', async () => {
      const { email } = await h.register();
      const wrong = (await signIn(h.app, email, 'not this one')).reply;
      const unknown = (await signIn(h.app, uniqueEmail())).reply;
      for (const reply of [wrong, unknown]) {
        expect(reply).toMatchObject({
          status: 401,
          body: { error: { code: 'invalid_credentials' } },
        });
        expect(reply.setCookie).toEqual([]);
      }
      expect(wrong.body.error?.message).toBe(unknown.body.error?.message);
    });

    it('does not accept the session token without its signature, nor in Authorization', async () => {
      const person = await h.register();
      const [session] = await sessionsOf(person.userId);
      const thief = new Browser(h.app);
      thief.cookies.set('crewboard.session_token', session?.token ?? '');
      expect((await thief.get('/me')).status).toBe(401);
      const bearer = await new Browser(h.app).send('GET', '/me', undefined, {
        authorization: `Bearer ${session?.token}`,
      });
      expect(bearer).toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } });
    });

    it('stores nothing in the OAuth columns', async () => {
      await h.register();
      const [row] = await rowsOf(
        h.pool,
        `select count(*)::int as filled from auth_accounts
          where num_nonnulls(access_token, refresh_token, id_token, scope,
                             access_token_expires_at, refresh_token_expires_at) > 0`,
      );
      expect(row).toEqual({ filled: 0 });
    });
  });

  describe('the end of a session', () => {
    it('signs out, also without a session', async () => {
      const person = await h.register();
      const before = person.cookie;
      const reply = await person.post('/auth/sign-out');
      expect(reply.status).toBe(204);
      expect(reply.setCookie[0]).toMatch(/^crewboard\.session_token=; Max-Age=0; Path=\//);
      expect(await sessionsOf(person.userId)).toEqual([]);
      const stale = await new Browser(h.app).send('GET', '/me', undefined, { cookie: before });
      expect(stale.status).toBe(401);
      expect((await new Browser(h.app).post('/auth/sign-out')).status).toBe(204);
    });

    it('does not say it signed out when the session is still there', async () => {
      const person = await h.register();
      const restore = await failOn(h.pool, 'auth_sessions', 'delete');
      const reply = await person.post('/auth/sign-out');
      await restore();
      expect(reply).toMatchObject({ status: 500, body: { error: { code: 'internal_error' } } });
      expect(await sessionsOf(person.userId)).toHaveLength(1);
    });

    it('revokes every session', async () => {
      const person = await h.register();
      const other = (await signIn(h.app, person.email)).browser;
      expect((await person.post('/auth/revoke-sessions')).status).toBe(204);
      expect(person.cookies.size).toBe(0);
      expect((await other.get('/me')).status).toBe(401);
    });

    it('ends after 30 days even if it is used', async () => {
      const person = await h.register();
      await h.pool.query(
        `update auth_sessions set created_at = now() - interval '30 days 1 minute'
          where user_id = $1`,
        [person.userId],
      );
      expect((await person.get('/me')).status).toBe(401);
      expect(await sessionsOf(person.userId)).toEqual([]);
    });

    it('sends the cookie again when the library renews the session', async () => {
      const person = await h.register();
      expect((await person.get('/me')).setCookie).toEqual([]);
      await h.pool.query(
        `update auth_sessions set expires_at = now() + interval '5 days' where user_id = $1`,
        [person.userId],
      );
      const reply = await person.get('/me');
      expect(reply.setCookie).toHaveLength(1);
      expect(reply.setCookie[0]).toMatch(/Max-Age=604800/);
    });
  });

  describe('change and reset the password', () => {
    it('changes it, keeps only this browser and cancels the reset links', async () => {
      const person = await h.register();
      const other = (await signIn(h.app, person.email)).browser;
      await h.addRow('auth_verifications', {
        identifier: 'pending',
        value: person.userId,
        expires_at: new Date(Date.now() + 60_000),
      });
      const before = person.cookie;
      const reply = await person.post('/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      expect(reply.status).toBe(204);
      expect(reply.setCookie).toHaveLength(1);
      expect(person.cookie).not.toBe(before);
      expect((await person.get('/me')).status).toBe(200);
      expect((await other.get('/me')).status).toBe(401);
      expect(await sessionsOf(person.userId)).toHaveLength(1);
      expect(
        await rowsOf(h.pool, 'select 1 from auth_verifications where value = $1', [person.userId]),
      ).toEqual([]);
      expect((await signIn(h.app, person.email)).reply.status).toBe(401);
      expect((await signIn(h.app, person.email, NEW_PASSWORD)).reply.status).toBe(200);
    });

    it('refuses a wrong current password and keeps the session', async () => {
      const person = await h.register();
      const reply = await person.post('/auth/change-password', {
        currentPassword: 'not this one',
        newPassword: NEW_PASSWORD,
      });
      expect(reply).toMatchObject({
        status: 401,
        body: { error: { code: 'invalid_credentials' } },
      });
      expect((await person.get('/me')).status).toBe(200);
    });

    it('resets it once, closes every session and does not sign in', async () => {
      const person = await h.register();
      const token = await issueReset(person.email);
      const body = { token, newPassword: NEW_PASSWORD };
      const reply = await new Browser(h.app).post('/auth/reset-password', body);
      expect(reply.status).toBe(204);
      expect(reply.setCookie).toEqual([]);
      expect(await sessionsOf(person.userId)).toEqual([]);
      expect((await signIn(h.app, person.email, NEW_PASSWORD)).reply.status).toBe(200);
      for (const bad of [token, 'made-up']) {
        const again = await new Browser(h.app).post('/auth/reset-password', {
          ...body,
          token: bad,
        });
        expect(again).toMatchObject({
          status: 404,
          body: { error: { code: 'reset_token_invalid' } },
        });
      }
    });

    it('refuses an expired reset link', async () => {
      const person = await h.register();
      const token = await issueReset(person.email);
      await h.pool.query(
        `update auth_verifications set expires_at = now() - interval '1 second' where value = $1`,
        [person.userId],
      );
      const reply = await new Browser(h.app).post('/auth/reset-password', {
        token,
        newPassword: NEW_PASSWORD,
      });
      expect(reply.body.error?.code).toBe('reset_token_invalid');
    });

    it('does not store the token of a reset link in plain text', async () => {
      const person = await h.register();
      const token = await issueReset(person.email);
      expect(token.length).toBeGreaterThanOrEqual(24);
      const rows = await rowsOf<{ row: string }>(
        h.pool,
        'select v::text as row from auth_verifications v where value = $1',
        [person.userId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.row).not.toContain(token);
    });
  });

  // ADR-002, tests 15 to 17.
  describe('a password that changes while someone uses the old one', () => {
    const changes = {
      change: (person: Browser) =>
        person.post('/auth/change-password', {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        }),
      reset: async (person: Browser) => {
        // Issued by hand: the operator command would clear the old password before.
        const { createAuth } = await import('../../src/modules/auth/better-auth.js');
        let token = '';
        const auth = createAuth({
          db: h.app.database.db,
          publicBaseUrl: 'http://localhost:3000',
          authSecret: 'x'.repeat(40),
          log: () => {},
          sendResetToken: (issued) => (token = issued),
        });
        await auth.api.requestPasswordReset({ body: { email: person.email } });
        return new Browser(h.app).post('/auth/reset-password', {
          token,
          newPassword: NEW_PASSWORD,
        });
      },
    };

    for (const [name, change] of Object.entries(changes)) {
      it(`${name}: a sign-in stopped before creating its session gets none`, async () => {
        const person = await h.register();
        const pause = await pauseOn(
          h.pool,
          'auth_sessions',
          'insert',
          `new.user_agent = 'paused-${name}'`,
        );
        const late = new Browser(h.app);
        const signingIn = late.send(
          'POST',
          '/auth/sign-in',
          { email: person.email, password: PASSWORD },
          { 'user-agent': `paused-${name}` },
        );
        await pause.reached();
        expect((await change(person)).status).toBe(204);
        await pause.release();
        const reply = await signingIn;
        expect(reply).toMatchObject({
          status: 401,
          body: { error: { code: 'invalid_credentials' } },
        });
        expect(reply.setCookie).toEqual([]);
        expect(await sessionsOf(person.userId)).toHaveLength(name === 'change' ? 1 : 0);
      });

      it(`${name}: a sign-in between the deletion and the new hash does not survive`, async () => {
        const person = await h.register();
        const pause = await pauseOn(h.pool, 'auth_accounts', 'update');
        const changing = change(person);
        await pause.reached();
        const { reply, browser } = await signIn(h.app, person.email);
        expect(reply.status).toBe(200);
        await pause.release();
        expect((await changing).status).toBe(204);
        expect((await browser.get('/me')).status).toBe(401);
        expect(await sessionsOf(person.userId)).toHaveLength(name === 'change' ? 1 : 0);
      });
    }

    it('completes the second deletion if it fails once', async () => {
      const person = await h.register();
      // The first one belongs to the library. A sequence keeps counting after a rollback.
      await h.pool.query('create sequence deletions_once');
      const restore = await failOn(h.pool, 'auth_sessions', 'delete', {
        when: `nextval('deletions_once') = 2`,
        level: 'statement',
      });
      const reply = await changes.change(person);
      await restore();
      expect(reply.status).toBe(204);
      expect((await person.get('/me')).status).toBe(200);
    });

    it('answers 503 without a cookie if the second deletion always fails', async () => {
      const person = await h.register();
      await h.pool.query('create sequence deletions_always');
      const restore = await failOn(h.pool, 'auth_sessions', 'delete', {
        when: `nextval('deletions_always') > 1`,
        level: 'statement',
      });
      const reply = await changes.change(person);
      await restore();
      expect(reply).toMatchObject({ status: 503, body: { error: { code: 'unavailable' } } });
      expect(reply.setCookie).toEqual([]);
      const line = h
        .log()
        .split('\n')
        .find((text) => text.includes('auth.session_sweep_failed'));
      expect(JSON.parse(line ?? '{}')).toMatchObject({ userId: person.userId });
      expect((await signIn(h.app, person.email, NEW_PASSWORD)).reply.status).toBe(200);
    });
  });

  describe('someone else is changing the password with a stolen session', () => {
    /** Stops the thief once their session and the old password have been accepted. */
    const thiefChanging = async (person: Browser) => {
      const sequence = `first_deletion_${person.userId.replaceAll('-', '')}`;
      await h.pool.query(`create sequence ${sequence}`);
      const pause = await pauseOn(
        h.pool,
        'auth_sessions',
        'delete',
        `nextval('${sequence}') = 1`,
        'statement',
      );
      const thief = person.moved();
      const reply = thief.post('/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: 'the thief chose this one',
      });
      await pause.reached();
      return {
        thief,
        /** Lets the thief go on once `request` has finished, or is waiting for them. */
        finishAfter: async (request: Promise<Reply<unknown>>) => {
          await Promise.race([request, sleep(700)]);
          await pause.release();
          return Promise.all([reply, request]);
        },
      };
    };

    it('and the person changes it: a change that answered 204 is not undone', async () => {
      const person = await h.register();
      const { finishAfter } = await thiefChanging(person);
      const [first, second] = await finishAfter(
        person.post('/auth/change-password', {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        }),
      );
      // One at a time, in order of arrival: whoever comes second finds their session closed.
      expect(first.status).toBe(204);
      expect(second).toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } });
      expect((await signIn(h.app, person.email, NEW_PASSWORD)).reply.status).toBe(401);
      expect(await sessionsOf(person.userId)).toHaveLength(1);
    });

    it('and the person closes every session: none survives', async () => {
      const person = await h.register();
      const { thief, finishAfter } = await thiefChanging(person);
      const [, revoked] = await finishAfter(person.post('/auth/revoke-sessions'));
      expect(revoked.status).toBe(204);
      expect(await sessionsOf(person.userId)).toEqual([]);
      expect((await thief.get('/me')).status).toBe(401);
    });
  });

  // The library reads the session again and hides why it could not: it always answers 401.
  describe('change-password when the session cannot be read again', () => {
    const changeFailing = async (person: Browser, failing: number[]) => {
      const { $client } = h.app.database.db as unknown as { $client: Pool };
      const query = $client.query.bind($client) as (...args: unknown[]) => unknown;
      let reads = 0;
      const spy = vi.spyOn($client, 'query').mockImplementation(((...args: unknown[]) => {
        const { text = '' } = args[0] as { text?: string };
        if (/^select .* from "auth_sessions"/.test(text) && failing.includes((reads += 1))) {
          return Promise.reject(Object.assign(new Error('lost'), { code: 'ECONNRESET' }));
        }
        return query(...args);
      }) as never);
      const reply = await person.post('/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      spy.mockRestore();
      return reply;
    };

    it.each([
      ['once', [2]],
      ['from then on', [2, 3, 4, 5]],
    ])('answers 503 if the database fails %s', async (_name, failing) => {
      const person = await h.register();
      const reply = await changeFailing(person, failing);
      expect(reply).toMatchObject({ status: 503, body: { error: { code: 'unavailable' } } });
      expect((await person.get('/me')).status).toBe(200);
      expect((await signIn(h.app, person.email)).reply.status).toBe(200);
    });
  });

  it('answers 503 if creating the user runs out of time', async () => {
    const restore = await failOn(h.pool, 'users', 'insert', { code: '57014' });
    const reply = await new Browser(h.app).post('/auth/register', {
      email: uniqueEmail(),
      displayName: 'Ana',
      password: PASSWORD,
    });
    await restore();
    expect(reply).toMatchObject({ status: 503, body: { error: { code: 'unavailable' } } });
  });

  it('uses a __Host- cookie with https at every step', async () => {
    const origin = 'https://crewboard.example.test';
    const app = await h.start({ publicOrigin: origin, trustedProxies: ['127.0.0.1'] });
    const person = new Browser(app, origin);
    const email = uniqueEmail();
    const replies = [
      await person.post('/auth/register', { email, displayName: 'Ana', password: PASSWORD }),
      await person.post('/auth/sign-in', { email, password: PASSWORD }),
    ];
    await h.pool.query(
      `update auth_sessions set expires_at = now() + interval '5 days'
        where user_id = (select id from users where email = $1)`,
      [email],
    );
    replies.push(
      await person.get('/me'),
      await person.post('/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
      await person.post('/auth/sign-out'),
    );
    for (const { setCookie } of replies) {
      const cookies = setCookie.filter((line) => line.includes('session_token'));
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toMatch(/^__Host-crewboard\.session_token=/);
      expect(cookies[0]).toMatch(/; Path=\/;/);
      expect(cookies[0]).toMatch(/; Secure/);
      expect(cookies[0]).not.toMatch(/domain/i);
    }
    expect(replies.map(({ status }) => status)).toEqual([201, 200, 200, 204, 204]);
  });

  it('cleans up what has expired or is too old, and nothing else', async () => {
    const { deleteExpired } = await import('../../src/modules/auth/sessions.js');
    const person = await h.register();
    const [current] = await sessionsOf(person.userId);
    const add = (token: string, created: string, expires: string) =>
      h.pool.query(
        `insert into auth_sessions (user_id, token, created_at, expires_at)
         values ($1, $2, now() - $3::interval, now() + $4::interval)`,
        [person.userId, token, created, expires],
      );
    await add('expired', '8 days', '-1 day');
    await add('too-old', '31 days', '1 day');
    await deleteExpired(h.app.database.db);
    expect(await sessionsOf(person.userId)).toEqual([current]);
  });
});
