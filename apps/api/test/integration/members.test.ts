import type { Member, MemberRole, Organization } from '@crewboard/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditOf,
  type Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  failOn,
  type Harness,
  insert,
  type Reply,
  rowsOf,
  seedOrg,
} from './harness.js';

const codeOf = (reply: Reply<unknown>) => reply.body.error?.code;

describeWithDatabase('members and roles', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const roleOf = async (orgId: string, person: Browser) =>
    (
      await rowsOf<{ role: MemberRole }>(
        h.pool,
        'select role from organization_members where org_id = $1 and user_id = $2',
        [orgId, person.userId],
      )
    )[0]?.role;

  const setRole = (
    actor: Browser,
    orgId: string,
    target: Browser,
    expectedRole: MemberRole,
    role: MemberRole,
  ) =>
    actor.patch<{ member: Member }>(`/organizations/${orgId}/members/${target.userId}`, {
      expectedRole,
      role,
    });

  const remove = (
    actor: Browser,
    orgId: string,
    target: Browser,
    reassignTasksTo: string | null = null,
  ) => actor.post(`/organizations/${orgId}/members/${target.userId}/remove`, { reassignTasksTo });

  /** One person per role in a new organization. */
  const team = async () => {
    const [owner, admin, member, viewer] = await Promise.all([
      h.register('olga'),
      h.register('Adela'),
      h.register('mateo'),
      h.register('Vera'),
    ]);
    const orgId = await h.createOrg({ owner, admin, member, viewer });
    return { orgId, owner, admin, member, viewer };
  };

  it('lists only the organizations of the person, by name and with their role', async () => {
    const person = await h.register();
    const [first, second] = [
      await h.createOrg({ viewer: person }),
      await h.createOrg({ owner: person }),
    ];
    await h.createOrg();
    await h.pool.query(`update organizations set name = 'beta' where id = $1`, [first]);
    await h.pool.query(`update organizations set name = 'Alfa' where id = $1`, [second]);
    const { body } = await person.get<{ organizations: Organization[] }>('/organizations');
    expect(body.organizations.map(({ id, name, role }) => [id, name, role])).toEqual([
      [second, 'Alfa', 'owner'],
      [first, 'beta', 'viewer'],
    ]);
  });

  it('shows the emails only to owners and admins, and to each person their own', async () => {
    const { orgId, ...people } = await team();
    const list = async (reader: Browser) =>
      (await reader.get<{ members: Member[] }>(`/organizations/${orgId}/members`)).body.members;
    expect((await list(people.owner)).map(({ displayName }) => displayName)).toEqual([
      'Adela',
      'mateo',
      'olga',
      'Vera',
    ]);
    for (const reader of [people.owner, people.admin]) {
      expect((await list(reader)).every(({ email }) => email !== null)).toBe(true);
    }
    for (const reader of [people.member, people.viewer]) {
      const visible = (await list(reader)).filter(({ email }) => email !== null);
      expect(visible).toMatchObject([{ userId: reader.userId, email: reader.email }]);
    }
  });

  it('gives nothing to someone from another organization', async () => {
    const { orgId, member } = await team();
    const other = await team();
    const stranger = other.owner;
    const base = `/organizations/${orgId}`;
    const replies = [
      await stranger.get(`${base}/members`),
      await stranger.get(`${base}/invitations`),
      await stranger.post(`${base}/invitations`, { email: 'x@example.test', role: 'member' }),
      await stranger.post(`${base}/invitations/${member.userId}/revoke`),
      await setRole(stranger, orgId, member, 'member', 'viewer'),
      await remove(stranger, orgId, member),
      await stranger.get('/organizations/not-a-uuid/members'),
    ];
    expect(replies.map((reply) => [reply.status, codeOf(reply)])).toEqual(
      Array(replies.length).fill([404, 'not_found']),
    );
    expect(await roleOf(orgId, member)).toBe('member');
  });

  // ADR-002, test 12, with the identifiers that exist in DEV-005.
  it('does not mix the identifiers of two organizations of the same person', async () => {
    const [a, b] = [await team(), await team()];
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'owner')`,
      [b.orgId, a.owner.userId],
    );
    const actor = a.owner;
    const invitation = await actor.post<{ invitation: { id: string } }>(
      `/organizations/${b.orgId}/invitations`,
      { email: 'b@example.test', role: 'member' },
    );
    const before = await rowsOf(h.pool, 'select * from organization_members order by 1, 2');
    const invitationId = invitation.body.invitation.id;
    expect(
      codeOf(await actor.post(`/organizations/${a.orgId}/invitations/${invitationId}/revoke`)),
    ).toBe('not_found');
    expect(codeOf(await setRole(actor, a.orgId, b.member, 'member', 'viewer'))).toBe('not_found');
    expect(codeOf(await remove(actor, a.orgId, b.member))).toBe('not_found');
    expect(await remove(actor, a.orgId, a.member, b.member.userId)).toMatchObject({
      status: 422,
      body: { error: { code: 'assignee_not_member' } },
    });
    expect(await rowsOf(h.pool, 'select * from organization_members order by 1, 2')).toEqual(
      before,
    );
    expect(
      await rowsOf(h.pool, 'select 1 from invitations where id = $1 and revoked_at is null', [
        invitationId,
      ]),
    ).toHaveLength(1);
  });

  it('does not let a member or a viewer manage anything', async () => {
    const { orgId, admin, member, viewer } = await team();
    const base = `/organizations/${orgId}`;
    for (const actor of [member, viewer]) {
      const replies = [
        await actor.get(`${base}/invitations`),
        await actor.post(`${base}/invitations`, { email: 'x@example.test', role: 'viewer' }),
        await actor.post(`${base}/invitations/${admin.userId}/revoke`),
        await setRole(actor, orgId, actor, 'member', 'admin'),
        await setRole(actor, orgId, admin, 'admin', 'viewer'),
        await remove(actor, orgId, admin),
      ];
      expect(replies.map((reply) => [reply.status, codeOf(reply)])).toEqual(
        Array(replies.length).fill([403, 'forbidden']),
      );
    }
  });

  it('does not let an admin touch an owner or make one', async () => {
    const { orgId, owner, admin, member } = await team();
    const replies = [
      await setRole(admin, orgId, owner, 'owner', 'member'),
      await setRole(admin, orgId, member, 'member', 'owner'),
      await setRole(admin, orgId, admin, 'admin', 'owner'),
      await remove(admin, orgId, owner),
    ];
    expect(replies.map(codeOf)).toEqual(Array(4).fill('forbidden'));
    expect(await roleOf(orgId, owner)).toBe('owner');
    // Everything else, yes.
    expect((await setRole(admin, orgId, member, 'member', 'admin')).status).toBe(200);
    expect((await remove(admin, orgId, member)).status).toBe(204);
  });

  it('changes a role with its event and its audit', async () => {
    const { orgId, owner, member } = await team();
    const reply = await setRole(owner, orgId, member, 'member', 'admin');
    expect(reply).toMatchObject({
      status: 200,
      body: { member: { userId: member.userId, role: 'admin', email: member.email } },
    });
    expect(await eventsOf(h.pool, orgId)).toEqual([
      { type: 'member.changed', resource_id: member.userId, payload: { role: 'admin' } },
    ]);
    expect(await auditOf(h.pool, orgId)).toEqual([
      {
        action: 'member.role_changed',
        actor_kind: 'user',
        actor_id: owner.userId,
        subject_id: member.userId,
      },
    ]);
    // The same role again changes nothing.
    expect((await setRole(owner, orgId, member, 'admin', 'admin')).status).toBe(200);
    expect(await eventsOf(h.pool, orgId)).toHaveLength(1);
    // The caller had an old list.
    expect(await setRole(owner, orgId, member, 'member', 'viewer')).toMatchObject({
      status: 409,
      body: { error: { code: 'version_conflict' } },
    });
  });

  describe('the last owner', () => {
    it('cannot leave or be demoted', async () => {
      const { orgId, owner } = await team();
      expect(codeOf(await remove(owner, orgId, owner))).toBe('last_owner');
      expect(codeOf(await setRole(owner, orgId, owner, 'owner', 'admin'))).toBe('last_owner');
      expect(await roleOf(orgId, owner)).toBe('owner');
    });

    it('is still there when two leave at once', async () => {
      for (const action of ['leave', 'demote'] as const) {
        const owners = await Promise.all([h.register(), h.register()]);
        const orgId = await h.createOrg({ owner: owners });
        const replies = await Promise.all(
          owners.map((owner) =>
            action === 'leave'
              ? remove(owner, orgId, owner)
              : setRole(owner, orgId, owner, 'owner', 'member'),
          ),
        );
        expect(replies.map(codeOf).filter((code) => code === 'last_owner')).toHaveLength(1);
        const left = await Promise.all(owners.map((owner) => roleOf(orgId, owner)));
        expect(left.filter((role) => role === 'owner')).toHaveLength(1);
      }
    });
  });

  it('cuts the access of whoever is removed or leaves at once', async () => {
    const { orgId, admin, member, viewer } = await team();
    const path = `/organizations/${orgId}/members`;
    expect((await member.get(path)).status).toBe(200);
    expect((await remove(admin, orgId, member)).status).toBe(204);
    expect((await member.get(path)).status).toBe(404);
    // Leaving needs no role, but does not allow choosing who gets the tasks.
    expect(codeOf(await remove(viewer, orgId, viewer, admin.userId))).toBe('forbidden');
    expect((await remove(viewer, orgId, viewer)).status).toBe(204);
    expect((await viewer.get(path)).status).toBe(404);
    expect((await auditOf(h.pool, orgId)).map(({ action }) => action)).toEqual([
      'member.removed',
      'member.left',
    ]);
  });

  it('accepts the same identifiers in upper case', async () => {
    const { orgId, owner, member, viewer } = await team();
    const upper = (id: string) => id.toUpperCase();
    const base = `/organizations/${upper(orgId)}/members/${upper(member.userId)}`;
    const patched = await owner.patch(base, { expectedRole: 'member', role: 'viewer' });
    expect(patched.status).toBe(200);
    const itself = { reassignTasksTo: upper(member.userId) };
    expect(codeOf(await owner.post(`${base}/remove`, itself))).toBe('assignee_not_member');
    const removed = await owner.post(`${base}/remove`, { reassignTasksTo: upper(viewer.userId) });
    expect(removed.status).toBe(204);
    expect(await roleOf(orgId, member)).toBeUndefined();
    const leaving = `/organizations/${orgId}/members/${upper(viewer.userId)}/remove`;
    expect((await viewer.post(leaving, { reassignTasksTo: null })).status).toBe(204);
  });

  it('refuses to give the tasks to whoever leaves or is not a member', async () => {
    const { orgId, owner, member } = await team();
    const outsider = await h.register();
    for (const userId of [member.userId, outsider.userId]) {
      expect(codeOf(await remove(owner, orgId, member, userId))).toBe('assignee_not_member');
    }
    expect(await roleOf(orgId, member)).toBe('member');
  });

  // ADR-002, tests 9 and 10.
  describe('what a person loses', () => {
    /**
     * `person` has a host with a queued launch and another that is executing, has requested a
     * message on the host of someone else, has tasks and has a pending invitation.
     */
    const scene = async () => {
      const [boss, person] = await Promise.all([h.register('Boss'), h.register('Person')]);
      const o = await seedOrg(h.pool);
      // Of this organization, but of nobody in this story.
      await h.pool.query(`update commands set state = 'expired' where org_id = $1`, [o.org]);
      for (const [who, role] of [
        [boss, 'owner'],
        [person, 'admin'],
      ] as const) {
        await h.pool.query(
          'insert into organization_members (org_id, user_id, role) values ($1, $2, $3)',
          [o.org, who.userId, role],
        );
      }
      const add = (table: Parameters<typeof h.addRow>[0], row: Record<string, unknown>) =>
        insert(h.pool, table, { org_id: o.org, ...row });
      const task = (row: Record<string, unknown>) =>
        add('tasks', {
          project_id: o.project,
          column_id: o.column,
          title: 'Task',
          position: 1,
          ...row,
        });
      const inOneHour = new Date(Date.now() + 3_600_000);
      const host = await add('hosts', {
        owner_user_id: person.userId,
        label: 'Laptop',
        os: 'linux',
        connector_version: '0.0.0',
      });
      const credential = await add('host_credentials', {
        host_id: host,
        token_hash: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex'),
        expires_at: inOneHour,
      });
      await insert(h.pool, 'host_adapters', {
        org_id: o.org,
        host_id: host,
        adapter_type: 'mock',
        simulated: true,
        available: false,
        unavailable_reason: 'runtime_unreachable',
      });
      const launch = async (hostId: string, requestedBy: string, run: string, command: object) => {
        const taskId = await task({});
        const runId = await add('runs', {
          task_id: taskId,
          host_id: hostId,
          adapter_type: 'mock',
          repository_ref: 'demo',
          agent_type: 'claude',
          requested_by: requestedBy,
          attempt: 1,
          state: run,
        });
        const id = await add('commands', {
          host_id: hostId,
          run_id: runId,
          requested_by: requestedBy,
          kind: 'launch_agent',
          payload: {},
          idempotency_key: crypto.randomUUID(),
          expires_at: inOneHour,
          ...command,
        });
        return { id, runId, taskId };
      };
      const lease = { lease_id: crypto.randomUUID(), lease_until: inOneHour };
      const commands = {
        queued: await launch(host, boss.userId, 'QUEUED', { state: 'queued' }),
        leased: await launch(host, person.userId, 'DISPATCHED', { state: 'leased', ...lease }),
        executing: await launch(host, person.userId, 'STARTING', { state: 'executing', ...lease }),
        // On the host of someone else, for a run that has already started.
        message: await launch(o.host, person.userId, 'RUNNING', {
          state: 'acknowledged',
          kind: 'send_message',
          ...lease,
        }),
        // Nothing to do with this person.
        unrelated: await launch(o.host, boss.userId, 'QUEUED', { state: 'queued' }),
      };
      const assigned = {
        open: await task({ assignee_user_id: person.userId, version: 4 }),
        archived: await task({ assignee_user_id: person.userId, archived_at: new Date() }),
      };
      const invitation = await person.post<{ invitation: { id: string } }>(
        `/organizations/${o.org}/invitations`,
        { email: `${crypto.randomUUID()}@example.test`, role: 'member' },
      );
      expect(invitation.status).toBe(201);
      const cursor = (await eventsOf(h.pool, o.org)).length;
      const audited = (await auditOf(h.pool, o.org)).length;
      const state = async (table: string, id: string) =>
        (
          await rowsOf<Record<string, unknown>>(h.pool, `select * from ${table} where id = $1`, [
            id,
          ])
        )[0];
      return {
        o,
        boss,
        person,
        host,
        credential,
        commands,
        assigned,
        invitationId: invitation.body.invitation.id,
        state,
        newEvents: async () => (await eventsOf(h.pool, o.org)).slice(cursor),
        newAudit: async () => (await auditOf(h.pool, o.org)).slice(audited),
      };
    };
    type Scene = Awaited<ReturnType<typeof scene>>;

    const expectLostAccess = async (s: Scene) => {
      expect((await s.state('invitations', s.invitationId))?.['revoked_at']).not.toBeNull();
      expect((await s.state('hosts', s.host))?.['revoked_at']).not.toBeNull();
      expect((await s.state('host_credentials', s.credential))?.['revoked_at']).not.toBeNull();
      expect((await s.state('hosts', s.o.host))?.['revoked_at']).toBeNull();
      const states: Record<string, unknown> = {};
      for (const [name, { id, runId }] of Object.entries(s.commands)) {
        const command = await s.state('commands', id);
        const run = await s.state('runs', runId);
        states[name] = [command?.['state'], run?.['state'], run?.['finished_at'] !== null];
      }
      expect(states).toEqual({
        queued: ['expired', 'CANCELLED', true],
        leased: ['expired', 'EXPIRED', true],
        executing: ['executing', 'STARTING', false],
        message: ['expired', 'RUNNING', false],
        unrelated: ['queued', 'QUEUED', false],
      });
      expect((await s.newAudit()).map(({ action, subject_id }) => [action, subject_id])).toEqual(
        expect.arrayContaining([
          ['invitation.revoked', s.invitationId],
          ['host.revoked', s.host],
        ]),
      );
    };

    const accessEvents = ({ host, commands }: Scene) => [
      ['host.status.changed', host, { status: 'revoked', lastSeenAt: null }],
      ...[commands.queued, commands.leased, commands.message].map(({ id, runId }) => [
        'command.state.changed',
        id,
        { runId, state: 'expired' },
      ]),
      [
        'run.state.changed',
        commands.queued.runId,
        { taskId: commands.queued.taskId, state: 'CANCELLED' },
      ],
      [
        'run.state.changed',
        commands.leased.runId,
        { taskId: commands.leased.taskId, state: 'EXPIRED' },
      ],
    ];

    const expectEvents = async (s: Scene, expected: unknown[]) => {
      const events = (await s.newEvents()).map((e) => [e.type, e.resource_id, e.payload]);
      expect(events).toHaveLength(expected.length);
      expect(events).toEqual(expect.arrayContaining(expected));
    };

    it('removes everything at once, and gives the tasks to someone else', async () => {
      const s = await scene();
      expect((await remove(s.boss, s.o.org, s.person, s.boss.userId)).status).toBe(204);
      await expectLostAccess(s);
      expect(await s.state('tasks', s.assigned.open)).toMatchObject({
        assignee_user_id: s.boss.userId,
        version: 5,
      });
      expect(await s.state('tasks', s.assigned.archived)).toMatchObject({
        assignee_user_id: s.boss.userId,
        version: 2,
      });
      await expectEvents(s, [
        ['member.changed', s.person.userId, { role: null }],
        ['task.updated', s.assigned.open, { projectId: s.o.project, version: 5 }],
        ['task.updated', s.assigned.archived, { projectId: s.o.project, version: 2 }],
        ...accessEvents(s),
      ]);
    });

    it('does the same to a new viewer, who keeps the tasks', async () => {
      const s = await scene();
      expect((await setRole(s.boss, s.o.org, s.person, 'admin', 'viewer')).status).toBe(200);
      await expectLostAccess(s);
      expect(await s.state('tasks', s.assigned.open)).toMatchObject({
        assignee_user_id: s.person.userId,
        version: 4,
      });
      await expectEvents(s, [
        ['member.changed', s.person.userId, { role: 'viewer' }],
        ...accessEvents(s),
      ]);
    });

    it('leaves nothing half done if the last step fails', async () => {
      const s = await scene();
      const tables = ['invitations', 'hosts', 'host_credentials', 'commands', 'runs', 'tasks'];
      const snapshot = async () => {
        const rows = [];
        for (const table of [...tables, 'organization_members', 'audit_entries', 'events']) {
          rows.push(
            await rowsOf(h.pool, `select * from ${table} where org_id = $1 order by 1, 2`, [
              s.o.org,
            ]),
          );
        }
        return rows;
      };
      const before = await snapshot();
      const restore = await failOn(h.pool, 'events', 'insert');
      const replies = [
        await remove(s.boss, s.o.org, s.person),
        await setRole(s.boss, s.o.org, s.person, 'admin', 'viewer'),
      ];
      await restore();
      expect(replies.map(({ status }) => status)).toEqual([500, 500]);
      expect(await snapshot()).toEqual(before);
    });

    it('reassigns a task that someone assigned just before', async () => {
      const s = await scene();
      // As the tasks module does: lock the membership of the assignee before assigning.
      const client = await h.pool.connect();
      await client.query('begin');
      await client.query(
        'select 1 from organization_members where org_id = $1 and user_id = $2 for share',
        [s.o.org, s.person.userId],
      );
      const removing = remove(s.boss, s.o.org, s.person);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await client.query(
        'update tasks set assignee_user_id = $1, version = version + 1 where id = $2',
        [s.person.userId, s.o.spareTask],
      );
      await client.query('commit');
      client.release();
      expect((await removing).status).toBe(204);
      expect(await s.state('tasks', s.o.spareTask)).toMatchObject({
        assignee_user_id: null,
        version: 3,
      });
    });
  });
});
