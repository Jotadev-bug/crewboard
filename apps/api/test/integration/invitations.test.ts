import { type Invitation, LIMITS, type MemberRole } from '@crewboard/protocol';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  auditOf,
  Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  PASSWORD,
  type Reply,
  rowsOf,
  tokenOf,
  uniqueEmail,
} from './harness.js';

type Created = Reply<{ invitation: Invitation; acceptUrl: string }>;

const codeOf = (reply: Reply<unknown>) => reply.body.error?.code;

describeWithDatabase('invitations', () => {
  let h: Harness;
  let owner: Browser;
  let admin: Browser;
  let orgId: string;
  beforeAll(async () => {
    h = await createHarness();
    [owner, admin] = await Promise.all([h.register('Olga'), h.register('Adela')]);
  });
  // One per test: each organization can only create 30 invitations per hour.
  beforeEach(async () => {
    orgId = await h.createOrg({ owner, admin });
  });
  afterAll(() => h?.close());

  const invite = (
    actor: Browser,
    email: string,
    role: MemberRole = 'member',
    org = orgId,
  ): Promise<Created> => actor.post(`/organizations/${org}/invitations`, { email, role });

  const inviteToken = async (...args: Parameters<typeof invite>) => {
    const reply = await invite(...args);
    expect(reply.status).toBe(201);
    return tokenOf(reply.body.acceptUrl);
  };

  const accept = (browser: Browser, token: string) =>
    browser
      .moved()
      .post<{ organization: { id: string; role: MemberRole } }>('/invitations/accept', { token });

  const pendingFor = (email: string) =>
    rowsOf<{ id: string; role: string }>(
      h.pool,
      `select id, role from invitations
        where email = $1 and accepted_at is null and revoked_at is null`,
      [email],
    );

  it('creates one, shows the link once and stores only its hash', async () => {
    const email = uniqueEmail();
    const { status, body } = await invite(owner, email, 'admin');
    expect(status).toBe(201);
    const token = tokenOf(body.acceptUrl);
    expect(body.acceptUrl).toBe(`http://localhost:3000/invite#${token}`);
    expect(body.invitation).toMatchObject({ email, role: 'admin', invitedByUserId: owner.userId });
    const hours =
      (Date.parse(body.invitation.expiresAt) - Date.parse(body.invitation.createdAt)) / 3_600_000;
    expect(hours).toBe(72);

    const list = await admin.get<{ invitations: Invitation[] }>(
      `/organizations/${orgId}/invitations`,
    );
    expect(list.body.invitations).toContainEqual(body.invitation);
    expect(JSON.stringify(list.body)).not.toContain(token);
    const [row] = await rowsOf<{ row: string }>(
      h.pool,
      'select i::text as row from invitations i where id = $1',
      [body.invitation.id],
    );
    expect(row?.row).not.toContain(token);
  });

  it('previews and accepts it once', async () => {
    const person = await h.register('Pablo');
    const token = await inviteToken(owner, person.email.toUpperCase());
    const preview = await new Browser(h.app).post('/invitations/preview', { token });
    expect(preview).toMatchObject({
      status: 200,
      body: { organizationName: 'Test organization', email: person.email, role: 'member' },
    });
    const accepted = await accept(person, token);
    expect(accepted).toMatchObject({
      status: 200,
      body: { organization: { id: orgId, role: 'member' } },
    });
    const count = (await eventsOf(h.pool, orgId)).length;
    expect((await eventsOf(h.pool, orgId)).at(-1)).toEqual({
      type: 'member.changed',
      resource_id: person.userId,
      payload: { role: 'member' },
    });
    expect((await auditOf(h.pool, orgId)).at(-1)).toMatchObject({
      action: 'invitation.accepted',
      actor_id: person.userId,
    });

    // The same person again: the first answer may have been lost.
    const repeated = await accept(person, token);
    expect(repeated).toMatchObject({ status: 200, body: accepted.body });
    expect(await eventsOf(h.pool, orgId)).toHaveLength(count);
    // Another one, no.
    const other = await h.register();
    expect(codeOf(await accept(other, token))).toBe('invitation_invalid');
    expect(codeOf(await new Browser(h.app).post('/invitations/preview', { token }))).toBe(
      'invitation_invalid',
    );
  });

  it('lets only one of eight simultaneous attempts through', async () => {
    const person = await h.register();
    const token = await inviteToken(owner, person.email);
    const before = (await eventsOf(h.pool, orgId)).length;
    const replies = await Promise.all(Array.from({ length: 8 }, () => accept(person, token)));
    // They are the same person, so the others get the answer to a repeated attempt.
    expect(replies.map(({ status }) => status)).toEqual(Array(8).fill(200));
    expect(await eventsOf(h.pool, orgId)).toHaveLength(before + 1);
    expect(
      await rowsOf(
        h.pool,
        'select 1 from organization_members where org_id = $1 and user_id = $2',
        [orgId, person.userId],
      ),
    ).toHaveLength(1);
  });

  it('stays pending if the membership cannot be created', async () => {
    const person = await h.register();
    const token = await inviteToken(owner, person.email);
    const restore = await failOn(h.pool, 'organization_members', 'insert');
    expect((await accept(person, token)).status).toBe(500);
    await restore();
    expect(await pendingFor(person.email)).toHaveLength(1);
    expect((await accept(person, token)).status).toBe(200);
  });

  it('answers the same to a token that is expired, revoked or made up', async () => {
    const person = await h.register();
    const expired = await inviteToken(owner, person.email);
    await h.pool.query(`update invitations set expires_at = now() where email = $1`, [
      person.email,
    ]);
    const replies = [await accept(person, expired)];
    const revoked = await inviteToken(owner, person.email);
    const [pending] = await pendingFor(person.email);
    const revoke = `/organizations/${orgId}/invitations/${pending?.id}/revoke`;
    expect((await owner.post(revoke)).status).toBe(204);
    expect((await owner.post(revoke)).status).toBe(204);
    replies.push(await accept(person, revoked), await accept(person, 'A'.repeat(43)));
    const messages = replies.map(({ status, body }) => [
      status,
      body.error?.code,
      body.error?.message,
    ]);
    expect(messages[0]).toEqual([404, 'invitation_invalid', expect.any(String)]);
    expect(new Set(messages.map((message) => JSON.stringify(message))).size).toBe(1);
    // The id of an invitation is not its token.
    expect(await accept(person, pending?.id ?? '')).toMatchObject({
      status: 400,
      body: { error: { code: 'validation_failed' } },
    });
  });

  it('refuses it to another email without using it up', async () => {
    const [person, other] = await Promise.all([h.register(), h.register()]);
    const token = await inviteToken(owner, person.email);
    expect(await accept(other, token)).toMatchObject({
      status: 403,
      body: { error: { code: 'invitation_email_mismatch' } },
    });
    expect((await accept(person, token)).status).toBe(200);
  });

  it('does not show an invitation to whoever has only its email', async () => {
    const person = await h.register();
    await inviteToken(owner, person.email);
    expect((await person.get('/organizations')).body).toEqual({
      schemaVersion: 1,
      organizations: [],
    });
    expect((await person.get(`/organizations/${orgId}/invitations`)).status).toBe(404);
    expect(codeOf(await accept(person, 'B'.repeat(43)))).toBe('invitation_invalid');
  });

  it('replaces the previous one for the same email', async () => {
    const person = await h.register();
    const first = await inviteToken(owner, person.email, 'member');
    const second = await inviteToken(admin, person.email.toUpperCase(), 'viewer');
    expect(await pendingFor(person.email)).toMatchObject([{ role: 'viewer' }]);
    expect(codeOf(await accept(person, first))).toBe('invitation_invalid');
    expect((await accept(person, second)).body.organization.role).toBe('viewer');
  });

  it('puts two simultaneous ones for the same email in line', async () => {
    const email = uniqueEmail();
    const replies = await Promise.all([invite(owner, email), invite(admin, email)]);
    expect(replies.map(({ status }) => status)).toEqual([201, 201]);
    expect(await pendingFor(email)).toHaveLength(1);
  });

  it('refuses to invite a member', async () => {
    expect(codeOf(await invite(owner, admin.email))).toBe('already_member');
  });

  it('refuses to accept being a member already, and the invitation stays', async () => {
    const person = await h.register();
    const token = await inviteToken(owner, person.email);
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'viewer')`,
      [orgId, person.userId],
    );
    expect(codeOf(await accept(person, token))).toBe('already_member');
    expect(await pendingFor(person.email)).toHaveLength(1);
  });

  it('does not let an admin create, replace or revoke one of an owner', async () => {
    const email = uniqueEmail();
    expect(codeOf(await invite(admin, email, 'owner'))).toBe('forbidden');
    await inviteToken(owner, email, 'owner');
    expect(codeOf(await invite(admin, email, 'viewer'))).toBe('forbidden');
    const [pending] = await pendingFor(email);
    expect(pending?.role).toBe('owner');
    const revoke = `/organizations/${orgId}/invitations/${pending?.id}/revoke`;
    expect(codeOf(await admin.post(revoke))).toBe('forbidden');
    expect((await owner.post(revoke)).status).toBe(204);
  });

  it('refuses to revoke one that was accepted', async () => {
    const person = await h.register();
    const token = await inviteToken(owner, person.email);
    const [pending] = await pendingFor(person.email);
    await accept(person, token);
    const reply = await owner.post(`/organizations/${orgId}/invitations/${pending?.id}/revoke`);
    expect(reply).toMatchObject({ status: 404, body: { error: { code: 'invitation_invalid' } } });
  });

  describe('limits, with one place left and two requests at once', () => {
    const fillUsers = async (count: number) =>
      (
        await rowsOf<{ id: string }>(
          h.pool,
          `insert into users (email, display_name)
             select gen_random_uuid() || '@example.test', 'Filler' from generate_series(1, $1)
           returning id`,
          [count],
        )
      ).map(({ id }) => id);

    const expectOneOfTwo = (replies: Reply<unknown>[], success: number) => {
      expect(replies.map(({ status }) => status).sort()).toEqual([success, 409]);
      expect(replies.map(codeOf)).toContain('limit_reached');
    };

    it('pending invitations', async () => {
      const org = await h.createOrg({ owner });
      await h.pool.query(
        `insert into invitations (org_id, email, role, token_hash, expires_at)
           select $1, gen_random_uuid() || '@example.test', 'member',
                  encode(sha256(uuidv7()::text::bytea), 'hex'), now() - interval '1 hour'
             from generate_series(1, $2)`,
        [org, LIMITS.pendingInvitationsPerOrganization - 1],
      );
      const kept = uniqueEmail();
      expectOneOfTwo(
        await Promise.all([
          invite(owner, uniqueEmail(), 'member', org),
          invite(owner, uniqueEmail(), 'member', org),
        ]),
        201,
      );
      // Replacing one does not need another place.
      const [existing] = await rowsOf<{ email: string }>(
        h.pool,
        'select email from invitations where org_id = $1 limit 1',
        [org],
      );
      expect((await invite(owner, existing?.email ?? '', 'viewer', org)).status).toBe(201);
      expect(codeOf(await invite(owner, kept, 'member', org))).toBe('limit_reached');
    });

    it('members', async () => {
      const org = await h.createOrg({ owner });
      await h.pool.query(
        `insert into organization_members (org_id, user_id, role)
           select $1, id, 'viewer' from unnest($2::uuid[]) as id`,
        [org, await fillUsers(LIMITS.membersPerOrganization - 2)],
      );
      const people = await Promise.all([h.register(), h.register()]);
      const attempts = [];
      for (const person of people) {
        attempts.push([person, await inviteToken(owner, person.email, 'member', org)] as const);
      }
      expectOneOfTwo(await Promise.all(attempts.map((attempt) => accept(...attempt))), 200);
    });

    it('organizations of a person', async () => {
      const person = await h.register();
      for (let i = 0; i < LIMITS.organizationsPerUser - 1; i += 1) {
        await h.createOrg({ viewer: person });
      }
      const tokens = [];
      for (let i = 0; i < 2; i += 1) {
        const org = await h.createOrg({ owner });
        tokens.push(await inviteToken(owner, person.email, 'member', org));
      }
      expectOneOfTwo(await Promise.all(tokens.map((token) => accept(person, token))), 200);
    });
  });

  // ADR-002, test 4.
  describe('invitations of someone who loses their role', () => {
    const setRole = (target: Browser, expectedRole: MemberRole, role: MemberRole) =>
      owner.patch(`/organizations/${orgId}/members/${target.userId}`, { expectedRole, role });

    it('revokes at each step those that the new role could not make', async () => {
      const second = await h.register();
      const accomplices = [await h.register(), await h.register()] as const;
      const token = await inviteToken(owner, second.email, 'owner');
      await accept(second, token);
      const asOwner = await inviteToken(second, accomplices[0].email, 'owner');
      const asMember = await inviteToken(second, accomplices[1].email, 'member');

      expect((await setRole(second, 'owner', 'admin')).status).toBe(200);
      expect(codeOf(await accept(accomplices[0], asOwner))).toBe('invitation_invalid');
      expect(await pendingFor(accomplices[1].email)).toHaveLength(1);

      expect((await setRole(second, 'admin', 'member')).status).toBe(200);
      expect(codeOf(await accept(accomplices[1], asMember))).toBe('invitation_invalid');
      const revoked = (await auditOf(h.pool, orgId)).filter(
        ({ action, actor_id }) => action === 'invitation.revoked' && actor_id === owner.userId,
      );
      expect(revoked.length).toBeGreaterThanOrEqual(2);
    });

    it('leaves nothing in between when both happen at once', async () => {
      for (let i = 0; i < 5; i += 1) {
        const [second, accomplice] = await Promise.all([h.register(), h.register()]);
        await accept(second, await inviteToken(owner, second.email, 'owner'));
        const token = await inviteToken(second, accomplice.email, 'owner');
        const [demoted, joined] = await Promise.all([
          setRole(second, 'owner', 'admin'),
          accept(accomplice, token),
        ]);
        expect(demoted.status).toBe(200);
        expect([200, 404]).toContain(joined.status);
        expect(await pendingFor(accomplice.email)).toEqual([]);
      }
    });
  });

  describe('registering in an instance by invitation only', () => {
    it('needs a valid token for the same email', async () => {
      const app = await h.start({ registrationMode: 'invite_only' });
      const email = uniqueEmail();
      const register = (invitationToken?: string, address = email) =>
        new Browser(app).post('/auth/register', {
          email: address,
          displayName: 'Pablo',
          password: PASSWORD,
          ...(invitationToken && { invitationToken }),
        });
      const token = await inviteToken(owner, email);
      expect(codeOf(await register())).toBe('registration_closed');
      expect(codeOf(await register('C'.repeat(43)))).toBe('invitation_invalid');
      expect(codeOf(await register(token, uniqueEmail()))).toBe('invitation_email_mismatch');
      expect((await register(token)).status).toBe(201);
      // Registering does not accept it.
      expect(await pendingFor(email)).toHaveLength(1);
      expect(codeOf(await register(token))).toBe('email_taken');
    });

    it('checks the token in an open instance too, before the email', async () => {
      const reply = await new Browser(h.app).post('/auth/register', {
        email: owner.email,
        displayName: 'x',
        password: PASSWORD,
        invitationToken: 'D'.repeat(43),
      });
      expect(codeOf(reply)).toBe('invitation_invalid');
    });
  });
});
