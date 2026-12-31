import { ErrorResponseSchema, LIMITS } from '@crewboard/protocol';
import type { RouteOptions } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTeam } from './board.js';
import {
  Browser,
  createHarness,
  describeWithDatabase,
  type Harness,
  ORIGIN,
  PASSWORD,
  type Reply,
  rowsOf,
  uniqueEmail,
} from './harness.js';

const codeOf = (reply: Reply<unknown>) => reply.body.error?.code;
/** Valid, and of nothing that exists. */
const ID = '01890a5d-ac96-774b-bcce-b302099a8057';

const WEBHOOK = 'POST /webhooks/github/:repositoryId';

/** Routes that answer without a session (docs/protocol/rest.md). Adding one is a decision. */
const PUBLIC = [
  'POST /auth/register',
  'POST /auth/sign-in',
  'POST /auth/sign-out',
  'POST /auth/reset-password',
  'POST /invitations/preview',
  'POST /connector/pair',
  // It checks a signature, and does not exist without a key (webhook.test.ts).
  WEBHOOK,
];

/** They authenticate with a token, not with a cookie: they need no `Origin`. */
const isConnector = ({ path }: { path: string }) => path.startsWith('/connector/');

describeWithDatabase('the rules every route follows', () => {
  let h: Harness;
  const routes: { method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; path: string }[] = [];
  beforeAll(async () => {
    h = await createHarness();
    await h.start({}, (route: RouteOptions) => {
      for (const method of [route.method].flat()) {
        if (method === 'HEAD') continue;
        const path = route.url.replace('/api/v1', '');
        routes.push({ method: method as 'GET', path });
      }
    });
  });
  afterAll(() => h?.close());

  const withIds = (path: string, orgId = ID) => path.replace(':orgId', orgId).replace(/:\w+/g, ID);
  const nameOf = ({ method, path }: (typeof routes)[number]) => `${method} ${path}`;

  // ADR-002, test 11.
  it('knows which routes exist', () => {
    expect(routes.length).toBeGreaterThanOrEqual(30);
    expect(routes.map(nameOf)).toEqual(expect.arrayContaining(PUBLIC));
  });

  it('refuses every mutation without its own Origin', async () => {
    const person = await h.register();
    const withoutCookies = (r: (typeof routes)[number]) => isConnector(r) || nameOf(r) === WEBHOOK;
    for (const route of routes.filter((r) => r.method !== 'GET' && !withoutCookies(r))) {
      for (const origin of [
        undefined,
        'null',
        'https://evil.example.test',
        `${ORIGIN}.evil.example.test`,
        `${ORIGIN}/`,
        'http://localhost',
      ]) {
        const response = await h.app.inject({
          method: route.method,
          url: `/api/v1${withIds(route.path)}`,
          headers: { cookie: person.cookie, ...(origin && { origin }) },
          payload: { schemaVersion: 1 },
        });
        expect([nameOf(route), origin, response.statusCode, response.json().error.code]).toEqual([
          nameOf(route),
          origin,
          403,
          'origin_rejected',
        ]);
      }
    }
    expect((await person.get('/me')).status).toBe(200);
  });

  it('asks for a session everywhere else, before looking at anything', async () => {
    for (const route of routes.filter((r) => !PUBLIC.includes(nameOf(r)))) {
      const reply = await new Browser(h.app).send(route.method, withIds(route.path));
      expect([nameOf(route), reply.status, codeOf(reply)]).toEqual([
        nameOf(route),
        401,
        'unauthenticated',
      ]);
    }
  });

  it('answers 404 to whoever is not a member, before looking at the body', async () => {
    const orgId = await h.createOrg({ owner: await h.register() });
    const stranger = await h.register();
    const ofOrganization = routes.filter(({ path }) => path.includes(':orgId'));
    expect(ofOrganization.length).toBeGreaterThanOrEqual(20);
    for (const route of ofOrganization) {
      for (const org of [orgId, ID, 'not-a-uuid']) {
        const reply = await stranger.send(route.method, withIds(route.path, org));
        expect([nameOf(route), reply.status, codeOf(reply)]).toEqual([
          nameOf(route),
          404,
          'not_found',
        ]);
      }
    }
  });

  // ADR-002, test 13, and ADR-010, test 4.
  it('does not take a device token for a person, or a cookie for a device', async () => {
    const owner = await h.register();
    const orgId = await h.createOrg({ owner });
    const { body } = await owner.post<{ code: string }>(`/organizations/${orgId}/pairing-codes`);
    const paired = await new Browser(h.app).post<{ deviceToken: string }>('/connector/pair', {
      code: body.code,
      label: 'Laptop',
      os: 'linux',
      connectorVersion: '0.1.0',
    });
    const headers = { authorization: `Bearer ${paired.body.deviceToken}` };
    const withSession = routes.filter((r) => !PUBLIC.includes(nameOf(r)));
    expect(withSession.filter(isConnector).length).toBeGreaterThanOrEqual(3);
    for (const route of withSession) {
      const path = withIds(route.path, orgId);
      const reply = isConnector(route)
        ? await owner.send(route.method, path)
        : await new Browser(h.app).send(route.method, path, undefined, headers);
      expect([nameOf(route), reply.status, codeOf(reply)]).toEqual([
        nameOf(route),
        401,
        'unauthenticated',
      ]);
    }
    const heartbeat = { connectorVersion: '0.1.0', mode: 'monitor', adapters: [] };
    const reply = await new Browser(h.app).send('POST', '/connector/heartbeat', heartbeat, headers);
    expect(reply.status).toBe(204);
  });

  it('answers unknown routes and bad URLs like any other error', async () => {
    const browser = new Browser(h.app);
    const replies = [
      await browser.get('/nothing'),
      await browser.post('/nothing'),
      await browser.get('/organizations/%zz/members'),
    ];
    expect(replies.map(({ status }) => status)).toEqual([404, 404, 400]);
    for (const { body } of replies) {
      expect(ErrorResponseSchema.strict().safeParse(body).success).toBe(true);
    }
    const ids = replies.map(({ body }) => body.error?.requestId);
    expect(new Set(ids).size).toBe(3);
  });

  describe('the body', () => {
    const raw = async (payload: string, contentType?: string) => {
      const response = await h.app.inject({
        method: 'POST',
        url: '/api/v1/auth/sign-in',
        remoteAddress: `192.0.2.${(raw.calls += 1)}`,
        headers: { origin: ORIGIN, ...(contentType && { 'content-type': contentType }) },
        payload,
      });
      return [response.statusCode, response.json().error.code];
    };
    raw.calls = 0;
    const valid = { schemaVersion: 1, email: 'a@example.test', password: 'x' };

    it('must be JSON, of a known version and within the limit', async () => {
      const invalid = [400, 'validation_failed'];
      const json = 'application/json';
      expect(await raw(JSON.stringify(valid), json)).toEqual([401, 'invalid_credentials']);
      expect(await raw(JSON.stringify(valid), 'text/plain')).toEqual(invalid);
      expect(await raw(JSON.stringify(valid))).toEqual(invalid);
      expect(await raw('email=a&password=b', 'application/x-www-form-urlencoded')).toEqual(invalid);
      expect(await raw('{', json)).toEqual(invalid);
      expect(await raw('', json)).toEqual(invalid);
      expect(await raw('null', json)).toEqual(invalid);
      expect(await raw('{"__proto__":{"x":1}}', json)).toEqual(invalid);
      expect(await raw(JSON.stringify({ ...valid, schemaVersion: undefined }), json)).toEqual(
        invalid,
      );
      expect(await raw(JSON.stringify({ ...valid, schemaVersion: 2 }), json)).toEqual([
        400,
        'unsupported_schema_version',
      ]);
      const big = JSON.stringify({ ...valid, padding: 'x'.repeat(LIMITS.webBodyBytes) });
      expect(await raw(big, json)).toEqual(invalid);
    });

    it('is checked before the resource and after the role', async () => {
      const [owner, viewer] = await Promise.all([h.register(), h.register()]);
      const orgId = await h.createOrg({ owner, viewer });
      const path = `/organizations/${orgId}/members/${ID}`;
      expect(codeOf(await owner.patch(path, { role: 'king' }))).toBe('validation_failed');
      expect(codeOf(await viewer.patch(path, { role: 'king' }))).toBe('forbidden');
      const valid = { expectedRole: 'member', role: 'viewer' };
      expect(codeOf(await owner.patch(path, valid))).toBe('not_found');
      expect(codeOf(await owner.patch(`${path}-x`, valid))).toBe('not_found');
    });
  });

  describe('rate limits', () => {
    const attempts = async (times: number, attempt: () => Promise<Reply<unknown>>) => {
      const replies = [];
      for (let i = 0; i < times; i += 1) replies.push(await attempt());
      return replies;
    };
    const limited = (replies: Reply<unknown>[]) => replies.map(({ status }) => status === 429);
    const onlyLast = (times: number) => [...Array<boolean>(times).fill(false), true];

    it.each([
      ['/auth/sign-in', 10],
      ['/auth/register', 5],
      ['/auth/reset-password', 5],
      ['/invitations/preview', 10],
      ['/connector/pair', 10],
    ])('%s: %i per minute and address', async (path, max) => {
      const browser = new Browser(h.app);
      const replies = await attempts(max + 1, () => browser.post(path, {}));
      expect(limited(replies)).toEqual(onlyLast(max));
      const last = replies.at(-1);
      expect(last && codeOf(last)).toBe('rate_limited');
      expect(Number(last?.headers['retry-after'])).toBeGreaterThan(0);
      expect((await new Browser(h.app).post(path, {})).status).toBe(400);
    });

    it('30 sign-ins per email from any address', async () => {
      const email = uniqueEmail();
      let i = 0;
      const replies = await attempts(31, () =>
        new Browser(h.app).post('/auth/sign-in', {
          email: (i += 1) % 2 ? email : email.toUpperCase(),
          password: 'x',
        }),
      );
      expect(limited(replies)).toEqual(onlyLast(30));
    });

    it('10 changes of password per person, from any address', async () => {
      const person = await h.register();
      const replies = await attempts(11, () =>
        person.moved().post('/auth/change-password', {
          currentPassword: 'not this one',
          newPassword: 'another long password',
        }),
      );
      expect(limited(replies)).toEqual(onlyLast(10));
      expect((await person.post('/auth/revoke-sessions')).status).toBe(204);
    });

    it('does not count the same organization twice for writing its id differently', async () => {
      const owner = await h.register();
      const orgId = await h.createOrg({ owner });
      let i = 0;
      const replies = await attempts(31, () =>
        owner.post(`/organizations/${(i += 1) % 2 ? orgId : orgId.toUpperCase()}/invitations`, {
          email: uniqueEmail(),
          role: 'member',
        }),
      );
      expect(limited(replies)).toEqual(onlyLast(30));
    });

    it('remembers a client after thousands of others', async () => {
      const statusOf = async (remoteAddress: string) => {
        const { statusCode } = await h.app.inject({
          method: 'POST',
          url: '/api/v1/auth/reset-password',
          remoteAddress,
          headers: { origin: ORIGIN },
        });
        return statusCode;
      };
      for (let i = 0; i < 5; i += 1) await statusOf('198.51.100.77');
      // The store of the plugin keeps 5000 clients unless told otherwise.
      for (let i = 0; i < 6_000; i += 1) await statusOf(`172.16.${i >> 8}.${i & 255}`);
      expect(await statusOf('198.51.100.77')).toBe(429);
    }, 60_000);

    it('30 invitations per organization, that an outsider or a viewer cannot use up', async () => {
      const [owner, viewer, stranger] = await Promise.all([
        h.register(),
        h.register(),
        h.register(),
      ]);
      const orgId = await h.createOrg({ owner, viewer });
      const invite = (actor: Browser) =>
        actor.post(`/organizations/${orgId}/invitations`, { email: uniqueEmail(), role: 'member' });
      await attempts(31, () => invite(stranger));
      await attempts(31, () => invite(viewer));
      expect(limited(await attempts(31, () => invite(owner)))).toEqual(onlyLast(30));
    });

    it('120 other mutations per person, from any address', async () => {
      const person = await h.register();
      const path = `/organizations/${ID}/members/${ID}/remove`;
      const replies = await attempts(121, () => person.moved().post(path));
      expect(limited(replies)).toEqual(onlyLast(120));
    });

    it('600 reads per person, from any address, before looking at the membership', async () => {
      const reader = await h.register();
      const orgId = await h.createOrg({ viewer: reader });
      // The event stream has its own limit (events.test.ts).
      const others = ['/me', '/organizations/:orgId/events'];
      const reads = routes.filter(({ method, path }) => method === 'GET' && !others.includes(path));
      expect(reads.length).toBeGreaterThanOrEqual(7);
      let i = 0;
      const replies = await attempts(601, () => {
        const { path } = reads[(i += 1) % reads.length] ?? { path: '' };
        return reader.moved().get(withIds(path));
      });
      expect(limited(replies)).toEqual(onlyLast(600));
      expect(Number(replies.at(-1)?.headers['retry-after'])).toBeGreaterThan(0);
      for (const { path } of reads) {
        const reply = await reader.get(withIds(path, orgId));
        expect([path, reply.status, codeOf(reply)]).toEqual([path, 429, 'rate_limited']);
      }

      // It can still see who it is and make changes, and nobody else pays for it.
      expect((await reader.get('/me')).status).toBe(200);
      expect((await reader.post('/auth/revoke-sessions')).status).toBe(204);
      expect((await (await h.register()).get('/organizations')).status).toBe(200);
    }, 60_000);

    // ADR-002, test 21.
    it('300 device tokens that are not valid per address, before looking for any', async () => {
      const team = await createTeam(h);
      const token = `cbd_${randomBytes(32).toString('base64url')}`;
      const hostId = await h.addRow('hosts', {
        org_id: team.orgId,
        owner_user_id: team.member.userId,
        label: 'Laptop',
        os: 'linux',
        connector_version: '0.0.0',
      });
      await h.addRow('host_credentials', {
        org_id: team.orgId,
        host_id: hostId,
        token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 3_600_000),
      });
      const client = new Browser(h.app);
      const next = (value: string, from = client) =>
        from.send('POST', '/connector/commands/next', undefined, {
          authorization: `Bearer ${value}`,
        });
      const wrong = `cbd_${randomBytes(32).toString('base64url')}`;
      // What works does not count.
      expect((await next(token)).status).toBe(204);
      const replies = await Promise.all(Array.from({ length: 301 }, () => next(wrong)));
      const statuses = replies.map(({ status }) => status);
      expect(statuses.filter((status) => status === 401)).toHaveLength(300);
      expect(statuses.filter((status) => status === 429)).toHaveLength(1);
      const refused = await next(token);
      expect(refused.status).toBe(429);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect((await next(token, new Browser(h.app))).status).toBe(204);
    });

    it('tells apart the clients behind the proxy, and does not believe them', async () => {
      const app = await h.start({ trustedProxies: ['10.9.9.9'] });
      const statusOf = async (
        client: string,
        { proxy = '10.9.9.9', headers = {} as Record<string, string> } = {},
      ) => {
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/register',
          remoteAddress: proxy,
          headers: { origin: ORIGIN, 'x-forwarded-for': client, ...headers },
          payload: {},
        });
        return response.statusCode;
      };
      for (let i = 0; i < 5; i += 1) expect(await statusOf('198.51.100.1')).toBe(400);
      expect(await statusOf('198.51.100.1')).toBe(429);
      expect(await statusOf('198.51.100.2')).toBe(400);
      // The proxy appends the real address to what the client sent.
      expect(await statusOf('203.0.113.7, 198.51.100.1')).toBe(429);
      expect(
        await statusOf('198.51.100.1', { headers: { 'x-crewboard-client-ip': '203.0.113.8' } }),
      ).toBe(429);

      for (let i = 0; i < 5; i += 1) expect(await statusOf(`2001:db8::${i + 1}`)).toBe(400);
      expect(await statusOf('2001:db8::ffff')).toBe(429);
      expect(await statusOf('2001:db8:0:1::1')).toBe(400);

      // Someone who reaches the API without the proxy.
      for (let i = 0; i < 5; i += 1) {
        expect(await statusOf(`203.0.113.${i}`, { proxy: '10.1.1.1' })).toBe(400);
      }
      expect(await statusOf('203.0.113.99', { proxy: '10.1.1.1' })).toBe(429);
    });

    it('stores the address that Fastify determined, not one that the client sent', async () => {
      const browser = new Browser(h.app);
      const email = uniqueEmail();
      const reply = await browser.send(
        'POST',
        '/auth/register',
        { email, displayName: 'x', password: PASSWORD },
        { 'x-crewboard-client-ip': '203.0.113.8', 'x-forwarded-for': '203.0.113.9' },
      );
      expect(reply.status).toBe(201);
      const [session] = await rowsOf(
        h.pool,
        `select s.ip_address from auth_sessions s join users u on u.id = s.user_id
          where u.email = $1`,
        [email],
      );
      expect(session).toEqual({ ip_address: browser.ip });
    });
  });

  it('answers 503, never 401 or 404, when it cannot ask the database', async () => {
    const person = await h.register();
    const app = await h.start({ databaseUrl: 'postgresql://crewboard@127.0.0.1:1/none' });
    const browser = new Browser(app);
    browser.cookies = person.cookies;
    const replies = [
      await browser.get('/me'),
      await browser.get(`/organizations/${ID}/members`),
      await browser.get(`/organizations/${ID}/projects/${ID}/board`),
      await browser.patch(`/organizations/${ID}/tasks/${ID}`, { expectedVersion: 1, title: 'x' }),
      await browser.post('/auth/sign-out'),
      await browser.post('/auth/sign-in', { email: person.email, password: PASSWORD }),
      await browser.post('/auth/register', {
        email: uniqueEmail(),
        displayName: 'x',
        password: PASSWORD,
      }),
      await browser.post('/auth/reset-password', { token: 'x', newPassword: PASSWORD }),
      await browser.post('/invitations/preview', { token: 'A'.repeat(43) }),
      await browser.post('/connector/pair', {
        code: '0000-0000-0000',
        label: 'Laptop',
        os: 'linux',
        connectorVersion: '0.1.0',
      }),
      // A 401 would stop the connector.
      await browser.send('POST', '/connector/heartbeat', undefined, {
        authorization: `Bearer cbd_${'A'.repeat(43)}`,
      }),
    ];
    expect(replies.map((reply) => [reply.status, codeOf(reply)])).toEqual(
      Array(replies.length).fill([503, 'unavailable']),
    );
    for (const { setCookie } of replies) expect(setCookie).toEqual([]);
  });

  // ADR-002, test 23.
  it('writes no secret anywhere when an SQL statement fails', async () => {
    const written: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        written.push(args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(' '));
      }),
    );
    const owner = await h.register();
    const orgId = await h.createOrg({ owner });
    // PostgreSQL repeats the row in `detail`, and Drizzle the parameters in the message.
    const tables = ['auth_sessions', 'auth_accounts', 'invitations'];
    for (const table of tables) {
      await h.pool.query(`alter table ${table} add constraint forced check (false) not valid`);
    }
    const start = h.log().length;
    const email = uniqueEmail('leaked');
    const signIn = await new Browser(h.app).send(
      'POST',
      '/auth/sign-in',
      { email: owner.email, password: PASSWORD },
      { 'user-agent': 'leaked-agent' },
    );
    const register = await new Browser(h.app).post('/auth/register', {
      email,
      displayName: 'leaked',
      password: PASSWORD,
    });
    const invite = await owner.post(`/organizations/${orgId}/invitations`, {
      email,
      role: 'member',
    });
    // Here the library catches the error and logs it by itself, with the email in its text.
    await h.pool.query('alter table users add constraint forced check (false) not valid');
    const withoutUser = await new Browser(h.app).post('/auth/register', {
      email,
      displayName: 'leaked',
      password: PASSWORD,
    });
    for (const table of [...tables, 'users']) {
      await h.pool.query(`alter table ${table} drop constraint forced`);
    }
    for (const spy of spies) spy.mockRestore();

    const replies = [signIn, register, invite, withoutUser];
    expect(replies.map((reply) => [reply.status, codeOf(reply)])).toEqual(
      Array(4).fill([500, 'internal_error']),
    );
    const log = h.log().slice(start);
    expect(log).toContain('"code":"23514"');
    expect(log).toContain('"event":"auth.library"');
    const [{ password } = { password: '' }] = await rowsOf<{ password: string }>(
      h.pool,
      'select password from auth_accounts where user_id = $1',
      [owner.userId],
    );
    for (const text of [log, written.join('\n'), JSON.stringify(replies)]) {
      expect(text).not.toMatch(/leaked|Failed query|Failing row|insert into/i);
      for (const secret of [owner.email, password, PASSWORD]) expect(text).not.toContain(secret);
    }
  });

  it('logs who did what, without emails, cookies or the query', async () => {
    const start = h.log().length;
    const person = await h.register();
    await person.get('/me?token=in-the-query');
    await new Browser(h.app).post('/auth/sign-in', { email: person.email, password: 'wrong-one' });
    await person.post('/auth/sign-out');
    const log = h.log().slice(start);
    const lines = log
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter(({ event }) => event);
    expect(lines.map(({ event }) => event)).toEqual([
      'auth.registered',
      'auth.sign_in_failed',
      'auth.signed_out',
    ]);
    expect(lines[0]).toMatchObject({
      userId: person.userId,
      ip: expect.any(String),
      requestId: expect.any(String),
    });
    for (const secret of [person.email, 'in-the-query', 'wrong-one', 'session_token']) {
      expect(log).not.toContain(secret);
    }
  });
});
