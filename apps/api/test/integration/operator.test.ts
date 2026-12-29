import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type App,
  auditOf,
  Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  PASSWORD,
  pauseOn,
  type Reply,
  rowsOf,
  tokenOf,
  uniqueEmail,
} from './harness.js';

const codeOf = (reply: Reply<unknown>) => reply.body.error?.code;
const LINK = /^http:\/\/localhost:3000\/invite#[A-Za-z0-9_-]{43}\n$/;

let counter = 0;
const uniqueSlug = () => `team-${process.pid}-${(counter += 1)}`;

describeWithDatabase('the operator', () => {
  let h: Harness;
  let closed: App;
  beforeAll(async () => {
    h = await createHarness();
    closed = await h.start({ registrationMode: 'invite_only' });
  });
  afterAll(() => h?.close());

  const create = (slug: string, ownerEmail: string, name = 'Team') =>
    h.operator([
      'create-organization',
      '--name',
      name,
      '--slug',
      slug,
      '--owner-email',
      ownerEmail,
    ]);
  const reissue = (slug: string, ownerEmail: string) =>
    h.operator(['create-organization', '--reissue', '--slug', slug, '--owner-email', ownerEmail]);

  const register = async (app: App, email: string, invitationToken?: string) => {
    const browser = new Browser(app);
    const reply = await browser.post('/auth/register', {
      email,
      displayName: 'Someone',
      password: PASSWORD,
      ...(invitationToken && { invitationToken }),
    });
    return { browser, reply };
  };
  const accept = (browser: Browser, token: string) =>
    browser
      .moved()
      .post<{ organization: { id: string; name: string; role: string } }>('/invitations/accept', {
        token,
      });

  const organization = async (slug: string) =>
    (
      await rowsOf<{ id: string; name: string }>(
        h.pool,
        'select id, name from organizations where slug = $1',
        [slug],
      )
    )[0];
  const pendingOf = (slug: string) =>
    rowsOf<{ email: string }>(
      h.pool,
      `select i.email from invitations i join organizations o on o.id = i.org_id
        where o.slug = $1 and i.accepted_at is null and i.revoked_at is null`,
      [slug],
    );

  // PROJECT.md §17 and ADR-002, test 1.
  it('starts an instance: two people join with invitations that work once', async () => {
    const [ana, pablo] = [uniqueEmail('ana'), uniqueEmail('pablo')];
    expect(codeOf((await register(closed, ana)).reply)).toBe('registration_closed');

    const slug = uniqueSlug();
    const { code, out, err } = await create(slug, ana, 'Equipo');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toMatch(LINK);
    const ownerToken = tokenOf(out);

    const first = await register(closed, ana, ownerToken);
    expect(first.reply.status).toBe(201);
    const joined = await accept(first.browser, ownerToken);
    expect(joined).toMatchObject({
      status: 200,
      body: { organization: { name: 'Equipo', slug, role: 'owner' } },
    });
    const orgId = joined.body.organization.id;

    const invited = await first.browser.post<{ acceptUrl: string }>(
      `/organizations/${orgId}/invitations`,
      { email: pablo, role: 'member' },
    );
    const memberToken = tokenOf(invited.body.acceptUrl);
    const second = await register(closed, pablo, memberToken);
    expect((await accept(second.browser, memberToken)).status).toBe(200);

    const members = await second.browser.get<{ members: { role: string }[] }>(
      `/organizations/${orgId}/members`,
    );
    expect(members.body.members.map(({ role }) => role).sort()).toEqual(['member', 'owner']);

    const outsider = await h.register();
    for (const token of [ownerToken, memberToken]) {
      expect((await register(closed, uniqueEmail(), token)).reply.status).toBe(404);
      expect(await accept(outsider, token)).toMatchObject({
        status: 404,
        body: { error: { code: 'invitation_invalid' } },
      });
    }
  });

  // ADR-002, test 26.
  it('is the only one who creates organizations', async () => {
    const [{ total }] = (await rowsOf(
      h.pool,
      'select count(*)::int as total from organizations',
    )) as [{ total: number }];
    for (const app of [h.app, closed]) {
      const email = uniqueEmail();
      const token = tokenOf((await create(uniqueSlug(), email)).out);
      const { browser } = await register(app, email, token);
      expect((await accept(browser, token)).status).toBe(200);
      const reply = await browser.post('/organizations', { name: 'Mine', slug: 'mine' });
      expect(reply).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
    }
    const [after] = await rowsOf(h.pool, 'select count(*)::int as total from organizations');
    expect(after).toEqual({ total: total + 2 });
    const { browser } = await register(h.app, uniqueEmail());
    expect((await browser.get('/organizations')).body).toEqual({
      schemaVersion: 1,
      organizations: [],
    });
  });

  describe('create-organization', () => {
    it('leaves its cursor, the invitation and the audit of the system', async () => {
      const slug = uniqueSlug();
      await create(slug, 'Owner@Example.test');
      const orgId = (await organization(slug))?.id ?? '';
      expect(
        await rowsOf(h.pool, 'select last_cursor from org_event_cursors where org_id = $1', [
          orgId,
        ]),
      ).toEqual([{ last_cursor: '0' }]);
      const invitations = await rowsOf<{ id: string }>(
        h.pool,
        'select id, email, role, invited_by from invitations where org_id = $1',
        [orgId],
      );
      expect(invitations).toMatchObject([
        { email: 'owner@example.test', role: 'owner', invited_by: null },
      ]);
      expect(await auditOf(h.pool, orgId)).toEqual(
        [
          ['organization.created', orgId],
          ['invitation.created', invitations[0]?.id],
        ].map(([action, subject_id]) => ({
          action,
          subject_id,
          actor_kind: 'system',
          actor_id: null,
        })),
      );
      expect(await eventsOf(h.pool, orgId)).toEqual([]);
    });

    it('leaves nothing and prints no link if any part fails', async () => {
      for (const table of ['org_event_cursors', 'invitations', 'audit_entries']) {
        const slug = uniqueSlug();
        const restore = await failOn(h.pool, table, 'insert');
        const { code, out, err } = await create(slug, 'fails@example.test');
        await restore();
        expect(code).toBe(1);
        expect(out).toBe('');
        expect(err).not.toMatch(/fails@example\.test|forced failure/);
        expect(await organization(slug)).toBeUndefined();
      }
    });

    it('validates its options before touching anything', async () => {
      const valid = [
        '--name',
        'Team',
        '--slug',
        'never-created',
        '--owner-email',
        'a@example.test',
      ];
      const wrong = [
        [],
        ['drop-organization'],
        ['create-organization'],
        ['create-organization', ...valid, '--force'],
        ['create-organization', ...valid, 'extra'],
        ['create-organization', ...valid, '--name', ' '],
        ['create-organization', ...valid, '--name', 'two\nlines'],
        ['create-organization', ...valid, '--slug', 'No'],
        ['create-organization', ...valid, '--slug', 'under_score'],
        ['create-organization', ...valid, '--owner-email', 'secret-not-an-email'],
        ['create-organization', ...valid, '--reissue'],
        ['reset-password', '--email', 'secret-not-an-email'],
        ['revoke-all-sessions', '--email', 'a@example.test'],
      ];
      for (const args of wrong) {
        const { code, out, err } = await h.operator(args);
        expect([args, code, out]).toEqual([args, 1, '']);
        expect(err).not.toContain('secret-not-an-email');
      }
      expect(await organization('never-created')).toBeUndefined();
    });

    it('refuses a configuration that the API refuses', async () => {
      for (const env of [
        { AUTH_SECRET: 'too-short' },
        { PUBLIC_BASE_URL: 'http://crewboard.example.test' },
        { PUBLIC_BASE_URL: 'https://crewboard.example.test' },
        { BETTER_AUTH_SECRET: 'x' },
      ] as Record<string, string>[]) {
        const args = ['--name', 'x', '--slug', 'never-created', '--owner-email', 'a@example.test'];
        const { code, out } = await h.operator(['create-organization', ...args], env);
        expect({ code, out }).toEqual({ code: 1, out: '' });
      }
      expect(await organization('never-created')).toBeUndefined();
    });

    it('refuses a slug in use and leaves the earlier link working', async () => {
      const [slug, email] = [uniqueSlug(), uniqueEmail()];
      const token = tokenOf((await create(slug, email)).out);
      const again = await create(slug, uniqueEmail(), 'Other');
      expect(again).toMatchObject({ code: 1, out: '' });
      expect(again.err).toMatch(/slug is already in use/);
      expect(await organization(slug)).toMatchObject({ name: 'Team' });
      const { browser } = await register(closed, email, token);
      expect((await accept(browser, token)).status).toBe(200);
      expect(await create(slug, uniqueEmail())).toMatchObject({ code: 1, out: '' });
    });

    it('creates one of two simultaneous ones', async () => {
      const slug = uniqueSlug();
      const emails = [uniqueEmail(), uniqueEmail()] as const;
      const results = await Promise.all(emails.map((email) => create(slug, email)));
      expect(results.map(({ code }) => code).sort()).toEqual([0, 1]);
      const winner = results.findIndex(({ code }) => code === 0);
      expect(results[1 - winner]?.out).toBe('');
      const token = tokenOf(results[winner]?.out ?? '');
      const { browser } = await register(closed, emails[winner] ?? '', token);
      expect((await accept(browser, token)).status).toBe(200);
    });

    // ADR-002, test 30.
    it('works for an owner who already had an account', async () => {
      const person = await h.register();
      const token = tokenOf((await create(uniqueSlug(), person.email)).out);
      expect((await accept(person, token)).body.organization.role).toBe('owner');
    });
  });

  // ADR-002, test 29.
  describe('create-organization --reissue', () => {
    it('leaves only the last link working, also for another email or an expired one', async () => {
      const [slug, email] = [uniqueSlug(), uniqueEmail()];
      const tokens = [tokenOf((await create(slug, 'wrong@example.test')).out)];
      const before = await organization(slug);
      tokens.push(tokenOf((await reissue(slug, email)).out));
      await h.pool.query('update invitations set expires_at = now() where org_id = $1', [
        before?.id,
      ]);
      tokens.push(tokenOf((await reissue(slug, email)).out));
      expect((await h.operator(['revoke-all-sessions'])).code).toBe(0);
      const last = await reissue(slug, email);
      expect(last.out).toMatch(LINK);
      expect(await organization(slug)).toEqual(before);
      expect(await pendingOf(slug)).toEqual([{ email }]);
      for (const token of tokens) {
        expect(codeOf((await register(closed, email, token)).reply)).toBe('invitation_invalid');
      }
      const { browser } = await register(closed, email, tokenOf(last.out));
      expect((await accept(browser, tokenOf(last.out))).status).toBe(200);
    });

    it('refuses with members or with an unknown slug', async () => {
      const [slug, email] = [uniqueSlug(), uniqueEmail()];
      const token = tokenOf((await create(slug, email)).out);
      const { browser } = await register(closed, email, token);
      await accept(browser, token);
      expect(await reissue(slug, uniqueEmail())).toMatchObject({ code: 1, out: '' });
      expect(await pendingOf(slug)).toEqual([]);
      const unknown = uniqueSlug();
      expect(await reissue(unknown, uniqueEmail())).toMatchObject({ code: 1, out: '' });
      expect(await organization(unknown)).toBeUndefined();
    });

    it('leaves one pending invitation after two simultaneous ones', async () => {
      const slug = uniqueSlug();
      await create(slug, uniqueEmail());
      const results = await Promise.all([
        reissue(slug, uniqueEmail()),
        reissue(slug, uniqueEmail()),
      ]);
      expect(results.map(({ code }) => code)).toEqual([0, 0]);
      expect(await pendingOf(slug)).toHaveLength(1);
    });

    it('and accepting at the same time: either a member or a dead link', async () => {
      for (let i = 0; i < 6; i += 1) {
        const person = await h.register();
        const slug = uniqueSlug();
        const token = tokenOf((await create(slug, person.email)).out);
        const [accepted, reissued] = await Promise.all([
          accept(person, token),
          reissue(slug, uniqueEmail()),
        ]);
        const outcome = [accepted.status, reissued.code];
        expect([
          [200, 1],
          [404, 0],
        ]).toContainEqual(outcome);
        expect(await pendingOf(slug)).toHaveLength(accepted.status === 200 ? 0 : 1);
      }
    });
  });

  // ADR-002, test 16.
  describe('reset-password', () => {
    const NEW_PASSWORD = 'another long password';
    const reset = (email: string) => h.operator(['reset-password', '--email', email]);
    const use = (token: string) =>
      new Browser(h.app).post('/auth/reset-password', { token, newPassword: NEW_PASSWORD });
    const signIn = (email: string, password: string) =>
      new Browser(h.app).post('/auth/sign-in', { email, password });

    it('ends the old password and the sessions, and only the last link works', async () => {
      const person = await h.register();
      const first = tokenOf((await reset(person.email)).out);
      const { code, out, err } = await reset(person.email.toUpperCase());
      expect(code).toBe(0);
      expect(out).toMatch(/^http:\/\/localhost:3000\/reset#[A-Za-z0-9_-]+\n$/);
      expect(JSON.parse(err)).toEqual({
        level: 'info',
        event: 'auth.reset_link_issued',
        userId: person.userId,
      });
      expect((await person.get('/me')).status).toBe(401);
      expect(codeOf(await signIn(person.email, PASSWORD))).toBe('invalid_credentials');
      expect(codeOf(await use(first))).toBe('reset_token_invalid');
      expect((await use(tokenOf(out))).status).toBe(204);
      expect((await signIn(person.email, NEW_PASSWORD)).status).toBe(200);
    });

    it('fails without a link for an unknown email, and says it only to the operator', async () => {
      const email = uniqueEmail();
      const { code, out, err } = await reset(email);
      expect({ code, out }).toEqual({ code: 1, out: '' });
      expect(err).not.toContain(email);
    });

    it('wins over a change of password in progress', async () => {
      const person = await h.register();
      // Stops the change after it has checked the old password and deleted the sessions.
      const pause = await pauseOn(h.pool, 'auth_accounts', 'update', 'new.password is not null');
      const changing = person.post('/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      await pause.reached();
      const resetting = reset(person.email);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await pause.release();
      await changing;
      const { code, out } = await resetting;
      expect(code).toBe(0);
      expect((await person.get('/me')).status).toBe(401);
      for (const password of [PASSWORD, NEW_PASSWORD]) {
        expect(codeOf(await signIn(person.email, password))).toBe('invalid_credentials');
      }
      expect((await use(tokenOf(out))).status).toBe(204);
    });

    it('wins over a sign-in in progress', async () => {
      const person = await h.register();
      const pause = await pauseOn(
        h.pool,
        'auth_sessions',
        'insert',
        `new.user_id = '${person.userId}'`,
      );
      const signingIn = signIn(person.email, PASSWORD);
      await pause.reached();
      const { code, out } = await reset(person.email);
      expect(code).toBe(0);
      await pause.release();
      const reply = await signingIn;
      expect(codeOf(reply)).toBe('invalid_credentials');
      expect(reply.setCookie).toEqual([]);
      expect(
        await rowsOf(h.pool, 'select 1 from auth_sessions where user_id = $1', [person.userId]),
      ).toEqual([]);
      expect((await use(tokenOf(out))).status).toBe(204);
    });

    it('does not let an open session change the password that was cleared', async () => {
      const person = await h.register();
      await h.pool.query('update auth_accounts set password = null where user_id = $1', [
        person.userId,
      ]);
      const reply = await person.post('/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      expect(reply).toMatchObject({
        status: 401,
        body: { error: { code: 'invalid_credentials' } },
      });
    });

    it('prints no link and no secret if it fails', async () => {
      const person = await h.register();
      for (const [table, event] of [
        ['auth_accounts', 'update'],
        ['auth_verifications', 'insert'],
      ] as const) {
        const restore = await failOn(h.pool, table, event);
        const { code, out, err } = await reset(person.email);
        await restore();
        expect({ code, out }).toEqual({ code: 1, out: '' });
        expect(err).toContain('P0001');
        expect(err).not.toMatch(/forced failure|reset-password:/);
        expect(err).not.toContain(person.email);
      }
    });
  });

  // ADR-002, test 24.
  it('revoke-all-sessions ends every session, link and invitation', async () => {
    const person = await h.register();
    const org = await h.createOrg({ owner: person });
    const guest = await h.register();
    const invited = await person.post<{ acceptUrl: string }>(`/organizations/${org}/invitations`, {
      email: guest.email,
      role: 'member',
    });
    const resetLink = tokenOf((await h.operator(['reset-password', '--email', guest.email])).out);

    const { code, out, err } = await h.operator(['revoke-all-sessions']);
    expect({ code, out }).toEqual({ code: 0, out: '' });
    expect(err).toContain('auth.sessions_revoked');
    expect((await person.get('/me')).status).toBe(401);
    const newPassword = 'another long password';
    const reset = await new Browser(h.app).post('/auth/reset-password', {
      token: resetLink,
      newPassword,
    });
    expect(codeOf(reset)).toBe('reset_token_invalid');
    const token = tokenOf(invited.body.acceptUrl);
    expect(codeOf(await new Browser(h.app).post('/invitations/preview', { token }))).toBe(
      'invitation_invalid',
    );
    expect((await auditOf(h.pool, org)).at(-1)).toMatchObject({
      action: 'invitation.revoked',
      actor_kind: 'system',
      actor_id: null,
    });
  });
});
