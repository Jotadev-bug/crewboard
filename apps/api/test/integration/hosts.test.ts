import {
  type AdapterStatus,
  type CreatePairingCodeResponse,
  ErrorResponseSchema,
  type HostListResponse,
  LIMITS,
  type PairResponse,
  type RotateTokenResponse,
} from '@crewboard/protocol';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waitForLocks, whileHolding } from './board.js';
import {
  auditOf,
  type Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  type Reply,
  rowsOf,
  seedOrg,
} from './harness.js';

const codeOf = (reply: Reply<unknown>) => reply.body.error?.code;
const outcome = (reply: Reply<unknown>) => [reply.status, codeOf(reply)];
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const HEARTBEAT = { connectorVersion: '0.1.0', mode: 'monitor', adapters: [] as AdapterStatus[] };
const UNAUTHENTICATED = [401, 'unauthenticated'];
const INVALID_CODE = [404, 'pairing_code_invalid'];

const mock = (adapterType = 'mock'): AdapterStatus => ({
  adapterType,
  simulated: true,
  availability: {
    available: true,
    version: '1.0.0',
    versionTested: true,
    capabilities: { listSessions: true, launch: false, sendMessage: false, cancel: false },
  },
});

describeWithDatabase('hosts and pairing', () => {
  let h: Harness;
  let calls = 0;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  /** A connector: no cookies, no `Origin`, and its token if it has one. */
  const connector = async <T = Record<string, never>>(
    path: string,
    token?: string,
    body?: object,
    app = h.app,
  ): Promise<Reply<T>> => {
    calls += 1;
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/connector${path}`,
      remoteAddress: `10.${(calls >> 16) & 255}.${(calls >> 8) & 255}.${calls & 255}`,
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      ...(body && { payload: { schemaVersion: 1, ...body } }),
    });
    return {
      status: response.statusCode,
      body: response.body === '' ? {} : response.json(),
      headers: response.headers,
      setCookie: [],
    } as unknown as Reply<T>;
  };
  const beat = (token: string, body: object = HEARTBEAT) => connector('/heartbeat', token, body);
  const redeem = (code: string, label = 'Laptop') =>
    connector<PairResponse>('/pair', undefined, {
      code,
      label,
      os: 'linux',
      connectorVersion: '0.1.0',
    });
  const askCode = async (person: Browser, orgId: string) => {
    const reply = await person.post<CreatePairingCodeResponse>(
      `/organizations/${orgId}/pairing-codes`,
    );
    expect(reply.status).toBe(201);
    return reply.body.code;
  };
  const pair = async (person: Browser, orgId: string, label?: string) => {
    const reply = await redeem(await askCode(person, orgId), label);
    expect(reply.status).toBe(201);
    return reply.body;
  };
  const listHosts = async (person: Browser, orgId: string) => {
    const reply = await person.get<HostListResponse>(`/organizations/${orgId}/hosts`);
    expect(reply.status).toBe(200);
    return reply.body.hosts;
  };
  const revoke = (person: Browser, orgId: string, hostId: string) =>
    person.post(`/organizations/${orgId}/hosts/${hostId}/revoke`);
  const hostsOf = (orgId: string) =>
    rowsOf(h.pool, 'select * from hosts where org_id = $1 order by id', [orgId]);
  const credentialsOf = (hostId: string) =>
    rowsOf(h.pool, 'select * from host_credentials where host_id = $1 order by id', [hostId]);
  const lastEvents = async (orgId: string, from: number) =>
    (await eventsOf(h.pool, orgId)).slice(from).map((e) => [e.type, e.resource_id, e.payload]);
  const team = async () => {
    const [owner, admin, member, viewer] = await Promise.all([
      h.register('Olga'),
      h.register(),
      h.register(),
      h.register(),
    ]);
    const orgId = await h.createOrg({ owner, admin, member, viewer });
    return { owner, admin, member, viewer, orgId };
  };

  describe('the code', () => {
    // Test 1.
    it('works once, however it is typed', async () => {
      const { member, orgId } = await team();
      const code = await askCode(member, orgId);
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
      const reply = await redeem(` ${code.toLowerCase().replaceAll('-', ' ')}`);
      expect(reply).toMatchObject({
        status: 201,
        body: {
          orgId,
          organizationName: 'Test organization',
          ownerDisplayName: 'Person',
          rotateAfterSeconds: 2_592_000,
        },
      });
      expect(outcome(await redeem(code))).toEqual(INVALID_CODE);
      expect(await listHosts(member, orgId)).toEqual([
        {
          id: reply.body.hostId,
          label: 'Laptop',
          os: 'linux',
          ownerUserId: member.userId,
          status: 'offline',
          lastSeenAt: null,
          mode: null,
          connectorVersion: '0.1.0',
          pairedAt: expect.any(String),
          adapters: [],
          control: [],
        },
      ]);
      expect(await lastEvents(orgId, 0)).toEqual([
        ['host.status.changed', reply.body.hostId, { status: 'offline', lastSeenAt: null }],
      ]);
      expect(await auditOf(h.pool, orgId)).toEqual([
        {
          action: 'host.paired',
          actor_kind: 'user',
          actor_id: member.userId,
          subject_id: reply.body.hostId,
        },
      ]);
    });

    it('lasts 10 minutes, and the credential 90 days', async () => {
      const { member, orgId } = await team();
      const { hostId } = await pair(member, orgId);
      await askCode(member, orgId);
      const [life] = await rowsOf(
        h.pool,
        `select extract(epoch from p.expires_at - p.created_at)::int as code,
                extract(epoch from c.expires_at - c.created_at)::int as token
           from pairing_codes p, host_credentials c where p.org_id = $1 and c.host_id = $2`,
        [orgId, hostId],
      );
      expect(life).toEqual({ code: 600, token: 90 * 86_400 });
    });

    it('creates a single host if it is used twice at once', async () => {
      const { member, orgId } = await team();
      const code = await askCode(member, orgId);
      const replies = await whileHolding(
        h,
        'select 1 from organizations where id = $1 for update',
        [orgId],
        async () => {
          const both = [redeem(code), redeem(code)];
          await waitForLocks(h, 2);
          return both;
        },
      ).then((both) => Promise.all(both));
      expect(replies.map(({ status }) => status).sort()).toEqual([201, 404]);
      expect(await hostsOf(orgId)).toHaveLength(1);
    });

    it('gives the same answer when used, expired, replaced or invented', async () => {
      const { owner, member, admin, orgId } = await team();
      const used = await askCode(member, orgId);
      await redeem(used);
      const expired = await askCode(admin, orgId);
      await h.pool.query('update pairing_codes set expires_at = now() where user_id = $1', [
        admin.userId,
      ]);
      const replaced = await askCode(owner, orgId);
      const current = await askCode(owner, orgId);
      const bodies = [];
      for (const code of [used, expired, replaced, '0000-0000-0000']) {
        const { status, body } = await redeem(code);
        bodies.push([status, { ...body.error, requestId: '' }]);
        expect(ErrorResponseSchema.strict().safeParse(body).success).toBe(true);
      }
      expect(bodies[0]).toMatchObject([404, { code: 'pairing_code_invalid' }]);
      expect(bodies).toEqual(Array(4).fill(bodies[0]));
      expect((await redeem(current)).status).toBe(201);
    });

    // Test 2.
    it('is not for viewers or people from outside', async () => {
      const { viewer, orgId } = await team();
      const path = `/organizations/${orgId}/pairing-codes`;
      expect(outcome(await viewer.post(path))).toEqual([403, 'forbidden']);
      expect(outcome(await (await h.register()).post(path))).toEqual([404, 'not_found']);
      expect(
        await rowsOf(h.pool, 'select 1 from pairing_codes where org_id = $1', [orgId]),
      ).toEqual([]);
    });

    const losses: [string, (t: Awaited<ReturnType<typeof team>>) => Promise<Reply<unknown>>][] = [
      [
        'being removed',
        ({ owner, member, orgId }) =>
          owner.post(`/organizations/${orgId}/members/${member.userId}/remove`, {
            reassignTasksTo: null,
          }),
      ],
      [
        'leaving',
        ({ member, orgId }) =>
          member.post(`/organizations/${orgId}/members/${member.userId}/remove`, {
            reassignTasksTo: null,
          }),
      ],
      [
        'becoming a viewer',
        ({ owner, member, orgId }) =>
          owner.patch(`/organizations/${orgId}/members/${member.userId}`, {
            expectedRole: 'member',
            role: 'viewer',
          }),
      ],
    ];
    it.each(losses)('stops working after %s', async (_name, lose) => {
      const t = await team();
      const code = await askCode(t.member, t.orgId);
      expect((await lose(t)).status).toBeLessThan(300);
      expect(outcome(await redeem(code))).toEqual(INVALID_CODE);
      expect(await hostsOf(t.orgId)).toEqual([]);
    });

    it.each(losses)('leaves no active host when used while %s', async (_name, lose) => {
      for (const first of ['pair', 'lose']) {
        const t = await team();
        const code = await askCode(t.member, t.orgId);
        const [paired, lost] = await whileHolding(
          h,
          'select 1 from organizations where id = $1 for update',
          [t.orgId],
          async () => {
            // PostgreSQL serves them in the order in which they arrived.
            const start = { pair: () => redeem(code), lose: () => lose(t) };
            const earlier = first === 'pair' ? start.pair() : start.lose();
            await waitForLocks(h, 1);
            const later = first === 'pair' ? start.lose() : start.pair();
            await waitForLocks(h, 2);
            return first === 'pair' ? [earlier, later] : [later, earlier];
          },
        ).then((both) => Promise.all(both));
        expect(lost?.status).toBeLessThan(300);
        expect(paired?.status).toBe(first === 'pair' ? 201 : 404);
        expect((await hostsOf(t.orgId)).filter((host) => host['revoked_at'] === null)).toEqual([]);
      }
    });

    // Test 9.
    it('still works after the limit of hosts refused it', async () => {
      const { member, orgId } = await team();
      const { hostId } = await pair(member, orgId);
      await h.pool.query(
        `insert into hosts (org_id, owner_user_id, label, os, connector_version)
         select $1, $2, 'Host ' || n, 'linux', '0.0.0' from generate_series(2, $3::int) n`,
        [orgId, member.userId, LIMITS.hostsPerOrganization],
      );
      const code = await askCode(member, orgId);
      expect(outcome(await redeem(code))).toEqual([409, 'limit_reached']);
      expect(await listHosts(member, orgId)).toHaveLength(LIMITS.hostsPerOrganization);
      expect((await revoke(member, orgId, hostId)).status).toBe(204);
      expect((await redeem(code)).status).toBe(201);
    });
  });

  // Test 3.
  it('writes neither the code nor the token anywhere', async () => {
    const { member, orgId } = await team();
    const start = h.log().length;
    const used = await askCode(member, orgId);
    const { deviceToken, hostId } = (await redeem(used)).body;
    const rotated = await connector<RotateTokenResponse>('/rotate', deviceToken);
    await beat(rotated.body.deviceToken);
    const secrets = [used, deviceToken, rotated.body.deviceToken];

    // Now with every statement that takes a hash failing.
    const pending = await askCode(member, orgId);
    secrets.push(pending);
    const restore = [
      await failOn(h.pool, 'host_credentials', 'insert'),
      await failOn(h.pool, 'pairing_codes', 'update'),
    ];
    const failures = [
      await redeem(pending),
      await connector('/rotate', rotated.body.deviceToken),
      await member.post(`/organizations/${orgId}/pairing-codes`),
    ];
    for (const undo of restore) await undo();
    expect(failures.map(outcome)).toEqual(Array(3).fill([500, 'internal_error']));

    const stored = [];
    for (const table of ['hosts', 'host_credentials', 'pairing_codes', 'audit_entries', 'events']) {
      stored.push(await rowsOf(h.pool, `select * from ${table} where org_id = $1`, [orgId]));
    }
    const log = h.log().slice(start);
    expect(log).toContain('"code":"P0001"');
    const hashes = (await credentialsOf(hostId)).map((row) => row['token_hash']);
    expect(hashes).toEqual([sha256(deviceToken), sha256(rotated.body.deviceToken)]);
    for (const text of [log, JSON.stringify(failures), JSON.stringify(stored)]) {
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
    for (const secret of secrets) expect(log).not.toContain(sha256(secret));
  });

  describe('the token', () => {
    // Test 5. The one about the database is in http.test.ts.
    it('is refused without saying why', async () => {
      const { member, orgId } = await team();
      const expired = await pair(member, orgId);
      await h.pool.query('update host_credentials set expires_at = now() where host_id = $1', [
        expired.hostId,
      ]);
      const revokedCredential = await pair(member, orgId);
      await h.pool.query('update host_credentials set revoked_at = now() where host_id = $1', [
        revokedCredential.hostId,
      ]);
      const revokedHost = await pair(member, orgId);
      await h.pool.query('update hosts set revoked_at = now() where id = $1', [revokedHost.hostId]);
      const good = await pair(member, orgId);
      const tokens = [
        undefined,
        '',
        'cbd_short',
        `cbd_${randomBytes(32).toString('base64url')}`,
        // The hash that the database keeps is not a token.
        sha256(good.deviceToken),
        `${good.deviceToken}x`,
        expired.deviceToken,
        revokedCredential.deviceToken,
        revokedHost.deviceToken,
      ];
      const bodies = [];
      for (const token of tokens) {
        // The body is not valid either, but the token goes first.
        const { status, body } = await connector('/heartbeat', token, {});
        bodies.push([status, { ...body.error, requestId: '' }]);
      }
      expect(bodies[0]).toMatchObject([401, { code: 'unauthenticated' }]);
      expect(bodies).toEqual(Array(tokens.length).fill(bodies[0]));
      expect(outcome(await connector('/heartbeat', good.deviceToken, {}))).toEqual([
        400,
        'validation_failed',
      ]);
      expect((await beat(good.deviceToken)).status).toBe(204);
    });

    // Test 6.
    it.each(['/heartbeat', '/rotate', '/unpair'])(
      '%s changes nothing if the host is revoked while it waits',
      async (path) => {
        const { member, orgId } = await team();
        const { hostId, deviceToken } = await pair(member, orgId);
        const contents = async () => [
          (await hostsOf(orgId)).map((row) => ({ ...row, revoked_at: null })),
          await credentialsOf(hostId),
          await rowsOf(h.pool, 'select * from host_adapters where host_id = $1', [hostId]),
          await eventsOf(h.pool, orgId),
          await auditOf(h.pool, orgId),
        ];
        const before = await contents();
        const reply = await whileHolding(
          h,
          'update hosts set revoked_at = now() where id = $1',
          [hostId],
          async () => {
            const waiting = connector(path, deviceToken, { ...HEARTBEAT, adapters: [mock()] });
            await waitForLocks(h, 1);
            return [waiting];
          },
        ).then(([waiting]) => waiting);
        expect(reply && outcome(reply)).toEqual(UNAUTHENTICATED);
        expect(await contents()).toEqual(before);
      },
    );

    // Test 7.
    it('works until the first heartbeat with the one that replaces it', async () => {
      const { member, orgId } = await team();
      const { hostId, deviceToken } = await pair(member, orgId);
      const rotated = await connector<RotateTokenResponse>('/rotate', deviceToken);
      expect(rotated).toMatchObject({ status: 201, body: { rotateAfterSeconds: 2_592_000 } });
      expect((await beat(deviceToken)).status).toBe(204);
      expect((await beat(rotated.body.deviceToken)).status).toBe(204);
      expect(outcome(await beat(deviceToken))).toEqual(UNAUTHENTICATED);
      expect((await beat(rotated.body.deviceToken)).status).toBe(204);
      expect((await auditOf(h.pool, orgId)).at(-1)).toEqual({
        action: 'host.token_rotated',
        actor_kind: 'host',
        actor_id: hostId,
        subject_id: hostId,
      });
      // Rotating is not news for the web.
      expect(await lastEvents(orgId, 2)).toEqual([]);
    });

    it('rotated twice, leaves alive only the one that calls and the last', async () => {
      const { member, orgId } = await team();
      const { hostId, deviceToken } = await pair(member, orgId);
      const lost = await connector<RotateTokenResponse>('/rotate', deviceToken);
      const last = await connector<RotateTokenResponse>('/rotate', deviceToken);
      const alive = (await credentialsOf(hostId)).filter((row) => row['revoked_at'] === null);
      expect(alive.map((row) => row['token_hash'])).toEqual([
        sha256(deviceToken),
        sha256(last.body.deviceToken),
      ]);
      expect(outcome(await beat(lost.body.deviceToken))).toEqual(UNAUTHENTICATED);
      expect((await beat(last.body.deviceToken)).status).toBe(204);
    });
  });

  describe('revoking', () => {
    // Test 8.
    it('is for the owner of the host and for admins', async () => {
      const { owner, admin, member, viewer, orgId } = await team();
      const other = await team();
      const { hostId, deviceToken } = await pair(owner, orgId);
      expect(outcome(await revoke(viewer, orgId, hostId))).toEqual([403, 'forbidden']);
      expect(outcome(await revoke(member, orgId, hostId))).toEqual([403, 'forbidden']);
      expect(outcome(await revoke(other.owner, orgId, hostId))).toEqual([404, 'not_found']);
      expect(outcome(await revoke(other.owner, other.orgId, hostId))).toEqual([404, 'not_found']);
      expect(outcome(await revoke(admin, orgId, randomUUID()))).toEqual([404, 'not_found']);
      expect((await beat(deviceToken)).status).toBe(204);

      expect((await revoke(admin, orgId, hostId)).status).toBe(204);
      expect(outcome(await beat(deviceToken))).toEqual(UNAUTHENTICATED);
      const own = await pair(member, orgId);
      expect((await revoke(member, orgId, own.hostId)).status).toBe(204);
      expect(await listHosts(viewer, orgId)).toEqual([]);
    });

    it('hosts are not listed for other organizations', async () => {
      const [a, b] = [await team(), await team()];
      await pair(a.member, a.orgId);
      expect(await listHosts(b.owner, b.orgId)).toEqual([]);
      expect(outcome(await b.owner.get(`/organizations/${a.orgId}/hosts`))).toEqual([
        404,
        'not_found',
      ]);
    });

    /** The seeded host, whose run has a queued launch, with one more command in each state. */
    const busyHost = async () => {
      const o = await seedOrg(h.pool);
      const owner = await h.register();
      await h.pool.query(
        `insert into organization_members (org_id, user_id, role) values ($1, $2, 'owner')`,
        [o.org, owner.userId],
      );
      const inOneHour = new Date(Date.now() + 3_600_000);
      for (const state of ['queued', 'leased', 'acknowledged', 'executing']) {
        await h.addRow('commands', {
          org_id: o.org,
          host_id: o.host,
          run_id: o.run,
          requested_by: o.user,
          kind: 'send_message',
          payload: {},
          idempotency_key: `${state}-key`,
          expires_at: inOneHour,
          state,
          ...(state !== 'queued' && { lease_id: randomUUID(), lease_until: inOneHour }),
        });
      }
      const token = `cbd_${randomBytes(32).toString('base64url')}`;
      await h.addRow('host_credentials', {
        org_id: o.org,
        host_id: o.host,
        token_hash: sha256(token),
        expires_at: inOneHour,
      });
      return { o, owner, token, before: (await eventsOf(h.pool, o.org)).length };
    };
    const commandStates = async (orgId: string) =>
      Object.fromEntries(
        (
          await rowsOf<{ idempotency_key: string; state: string }>(
            h.pool,
            `select idempotency_key, state from commands
              where org_id = $1 and kind = 'send_message' and idempotency_key like '%-key'`,
            [orgId],
          )
        ).map((row) => [row.idempotency_key, row.state]),
      );
    const EXPIRED = {
      'queued-key': 'expired',
      'leased-key': 'expired',
      'acknowledged-key': 'expired',
      'executing-key': 'executing',
    };

    it('expires what has not started, and doing it again changes nothing', async () => {
      const { o, owner, before } = await busyHost();
      expect((await revoke(owner, o.org, o.host)).status).toBe(204);
      expect(await commandStates(o.org)).toEqual(EXPIRED);
      const events = await lastEvents(o.org, before);
      expect(events[0]).toMatchObject(['host.status.changed', o.host, { status: 'revoked' }]);
      expect(events.filter(([type]) => type === 'command.state.changed').length).toBeGreaterThan(2);
      const audited = await auditOf(h.pool, o.org);
      expect(audited.at(-1)).toEqual({
        action: 'host.revoked',
        actor_kind: 'user',
        actor_id: owner.userId,
        subject_id: o.host,
      });

      expect((await revoke(owner, o.org, o.host)).status).toBe(204);
      expect(await lastEvents(o.org, before)).toEqual(events);
      expect(await auditOf(h.pool, o.org)).toEqual(audited);
    });

    it('is also what unpair does, on behalf of the host', async () => {
      const { o, token, before } = await busyHost();
      expect((await connector('/unpair', token)).status).toBe(204);
      expect(await commandStates(o.org)).toEqual(EXPIRED);
      expect((await lastEvents(o.org, before))[0]).toMatchObject([
        'host.status.changed',
        o.host,
        { status: 'revoked' },
      ]);
      expect((await auditOf(h.pool, o.org)).at(-1)).toEqual({
        action: 'host.revoked',
        actor_kind: 'host',
        actor_id: o.host,
        subject_id: o.host,
      });
      expect(outcome(await connector('/unpair', token))).toEqual(UNAUTHENTICATED);
    });

    // Test 11.
    it('revoke-all-hosts does it to every organization, and deletes the codes', async () => {
      const busy = await busyHost();
      const { member, orgId } = await team();
      const { hostId, deviceToken } = await pair(member, orgId);
      const code = await askCode(member, orgId);
      const { code: exit, out, err } = await h.operator(['revoke-all-hosts']);
      expect({ exit, out }).toEqual({ exit: 0, out: '' });
      expect(err).toContain('hosts.all_revoked');
      expect(await rowsOf(h.pool, 'select 1 from hosts where revoked_at is null')).toEqual([]);
      expect(
        await rowsOf(h.pool, 'select 1 from host_credentials where revoked_at is null'),
      ).toEqual([]);
      expect(await commandStates(busy.o.org)).toEqual(EXPIRED);
      expect(outcome(await beat(deviceToken))).toEqual(UNAUTHENTICATED);
      expect(outcome(await redeem(code))).toEqual(INVALID_CODE);
      expect((await auditOf(h.pool, orgId)).at(-1)).toEqual({
        action: 'host.revoked',
        actor_kind: 'system',
        actor_id: null,
        subject_id: hostId,
      });
      expect((await lastEvents(orgId, 0)).at(-1)).toMatchObject([
        'host.status.changed',
        hostId,
        { status: 'revoked' },
      ]);
    });

    it('revoke-all-sessions deletes the codes and leaves the hosts', async () => {
      const { member, orgId } = await team();
      const { deviceToken } = await pair(member, orgId);
      const code = await askCode(member, orgId);
      expect((await h.operator(['revoke-all-sessions'])).code).toBe(0);
      expect(outcome(await redeem(code))).toEqual(INVALID_CODE);
      expect((await beat(deviceToken)).status).toBe(204);
    });
  });

  describe('the heartbeat', () => {
    // Test 10.
    it('says when the host comes back, once, and nothing when it goes', async () => {
      const { viewer, member, orgId } = await team();
      const { hostId, deviceToken } = await pair(member, orgId);
      await beat(deviceToken);
      await beat(deviceToken);
      const online = ['host.status.changed', hostId, expect.objectContaining({ status: 'online' })];
      expect(await lastEvents(orgId, 1)).toEqual([online]);
      expect((await listHosts(viewer, orgId))[0]).toMatchObject({
        status: 'online',
        mode: 'monitor',
        lastSeenAt: expect.any(String),
      });

      const seen = (seconds: number) =>
        h.pool.query(
          'update hosts set last_seen_at = now() - make_interval(secs => $2) where id = $1',
          [hostId, seconds],
        );
      await seen(40);
      expect((await listHosts(viewer, orgId))[0]?.status).toBe('online');
      await seen(46);
      expect((await listHosts(viewer, orgId))[0]).toMatchObject({
        status: 'offline',
        mode: 'monitor',
      });
      expect(await lastEvents(orgId, 2)).toEqual([]);
      await beat(deviceToken);
      await beat(deviceToken);
      expect(await lastEvents(orgId, 2)).toEqual([online]);
    });

    it('keeps the last report of each adapter, and its inventory', async () => {
      const { member, orgId } = await team();
      const { hostId, deviceToken } = await pair(member, orgId);
      const orca: AdapterStatus = {
        adapterType: 'orca',
        simulated: false,
        availability: { available: false, reason: 'not_installed' },
      };
      await beat(deviceToken, { ...HEARTBEAT, adapters: [orca, mock()] });
      const epoch = randomUUID();
      await h.pool.query(
        `update host_adapters set inventory_epoch = $2, inventory_sequence = 7,
                inventory_observed_at = now(), inventory_omissions = '{}' where host_id = $1`,
        [hostId, epoch],
      );
      const available = { ...mock('orca'), simulated: false };
      await beat(deviceToken, { ...HEARTBEAT, connectorVersion: '0.2.0', adapters: [available] });
      expect((await listHosts(member, orgId))[0]).toMatchObject({
        connectorVersion: '0.2.0',
        adapters: [mock(), available],
      });
      expect(
        await rowsOf(
          h.pool,
          'select inventory_epoch, inventory_sequence::int from host_adapters where host_id = $1',
          [hostId],
        ),
      ).toEqual(Array(2).fill({ inventory_epoch: epoch, inventory_sequence: 7 }));
    });

    // Test 9.
    it('changes nothing if the host would have too many adapters', async () => {
      const { member, orgId } = await team();
      const { deviceToken } = await pair(member, orgId);
      const adapters = Array.from({ length: LIMITS.adaptersPerHost }, (_, i) => mock(`mock-${i}`));
      expect((await beat(deviceToken, { ...HEARTBEAT, adapters })).status).toBe(204);
      const before = await listHosts(member, orgId);
      const oneMore = { ...HEARTBEAT, connectorVersion: '9.9.9', adapters: [mock('another')] };
      expect(outcome(await beat(deviceToken, oneMore))).toEqual([409, 'limit_reached']);
      expect(await listHosts(member, orgId)).toEqual(before);
      expect((await beat(deviceToken, { ...HEARTBEAT, adapters })).status).toBe(204);
    });
  });

  describe('rate limits', () => {
    const allowed = async (max: number, attempt: () => Promise<Reply<unknown>>) => {
      const statuses = [];
      for (let i = 0; i <= max; i += 1) statuses.push((await attempt()).status);
      return statuses.indexOf(429);
    };

    it('20 codes per hour and person', async () => {
      const { member, orgId } = await team();
      const path = `/organizations/${orgId}/pairing-codes`;
      expect(await allowed(20, () => member.moved().post(path))).toBe(20);
    });

    it('10 rotations per hour, and 300 requests per minute for all the routes of a host', async () => {
      const { member, orgId } = await team();
      const [one, two] = [await pair(member, orgId), await pair(member, orgId)];
      expect(await allowed(10, () => connector('/rotate', one.deviceToken))).toBe(10);
      expect(await allowed(300 - 11, () => connector('/heartbeat', one.deviceToken, {}))).toBe(289);
      const last = await connector('/unpair', one.deviceToken);
      expect(outcome(last)).toEqual([429, 'rate_limited']);
      expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
      expect((await beat(two.deviceToken)).status).toBe(204);
    });
  });
});
