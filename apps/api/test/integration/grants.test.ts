import type {
  HeartbeatRequest,
  HostGrantListResponse,
  HostListResponse,
} from '@crewboard/protocol';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeam, expectOk, outcomeOf, type Team, waitForLocks, whileHolding } from './board.js';
import {
  auditOf,
  type Browser,
  createHarness,
  describeWithDatabase,
  eventsOf,
  type Harness,
  rowsOf,
} from './harness.js';
import { adapterWith, createMachine, EVERYTHING } from './remote.js';

const DONE = [204, undefined];
const FORBIDDEN = [403, 'forbidden'];
const NOT_FOUND = [404, 'not_found'];
const INVALID = [400, 'validation_failed'];
const LAUNCH = [{ repositoryRef: 'demo', allowed: ['launch_agent'] }];
const MONITOR: Partial<HeartbeatRequest> = {
  mode: 'monitor',
  adapters: [adapterWith(false)],
  control: [],
};

describeWithDatabase('remote control of a host', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const pathOf = (team: Team, hostId: string, userId?: string) =>
    `${team.base}/hosts/${hostId}/grants${userId === undefined ? '' : `/${userId}`}`;
  const grant = async (
    actor: Browser,
    team: Team,
    hostId: string,
    person: { userId: string },
    grants: object[] = LAUNCH,
  ) => outcomeOf(await actor.send('PUT', pathOf(team, hostId, person.userId), { grants }));
  const grantsOf = async (team: Team, hostId: string) =>
    expectOk(await team.viewer.get<HostGrantListResponse>(pathOf(team, hostId))).grants;
  const controlFor = async (reader: Browser, team: Team) =>
    expectOk(await reader.get<HostListResponse>(`${team.base}/hosts`)).hosts[0]?.control;
  const typesSince = async (team: Team, from: number) =>
    (await eventsOf(h.pool, team.orgId)).slice(from).map(({ type }) => type);

  /** A machine of `member`. */
  const scene = async () => {
    const team = await createTeam(h);
    const machine = await createMachine(h, team, team.member);
    return { team, machine, hostId: machine.hostId };
  };

  it('is refused whole if a machine that only reads says that it does more', async () => {
    const { team, machine, hostId } = await scene();
    const read = () => rowsOf(h.pool, 'select * from hosts where id = $1', [hostId]);
    const [before, from] = [await read(), (await eventsOf(h.pool, team.orgId)).length];
    for (const lie of [
      { mode: 'monitor' as const, adapters: [adapterWith(true)], control: [] },
      { mode: 'monitor' as const, adapters: [adapterWith(false)] },
    ]) {
      expect(outcomeOf(await machine.beat(lie))).toEqual(INVALID);
    }
    expect(await read()).toEqual(before);
    expect(await typesSince(team, from)).toEqual([]);
  });

  it('announces a change of mode or policy once, whatever the order', async () => {
    const { team, machine } = await scene();
    expect(await typesSince(team, 0)).toEqual(['host.status.changed']);
    const other = { ...EVERYTHING, repositoryRef: 'other', agentTypes: ['codex', 'claude'] };
    await machine.beat({ control: [EVERYTHING, other] });
    await machine.beat({
      control: [
        { ...other, agentTypes: ['claude', 'codex'] },
        { ...EVERYTHING, allowed: [...EVERYTHING.allowed].reverse() },
      ],
    });
    expect(await typesSince(team, 1)).toEqual(['host.control.changed']);
    await machine.beat(MONITOR);
    // As the connectors that do not know this field.
    await machine.beat({ ...MONITOR, control: undefined });
    expect(await typesSince(team, 1)).toEqual(['host.control.changed', 'host.control.changed']);
    expect(await controlFor(team.member, team)).toEqual([]);
  });

  it('tells each one what they can request', async () => {
    const { team, hostId } = await scene();
    const read = async (reader: Browser) => (await controlFor(reader, team))?.[0]?.allowedToMe;
    expect(await read(team.admin)).toEqual([]);
    const wide = [{ repositoryRef: 'demo', allowed: ['cancel_agent', 'launch_agent'] }];
    expect(await grant(team.member, team, hostId, team.admin, wide)).toEqual(DONE);
    expect(await read(team.member)).toEqual(EVERYTHING.allowed);
    expect(await read(team.admin)).toEqual(['launch_agent', 'cancel_agent']);
    expect(await read(team.owner)).toEqual([]);
    expect(await read(team.viewer)).toEqual([]);
  });

  it('is granted only by the owner, and can also be taken away by an admin', async () => {
    const { team, hostId } = await scene();
    const other = await createTeam(h);
    const { admin, member, owner, viewer } = team;
    const from = (await eventsOf(h.pool, team.orgId)).length;
    for (const [actor, expected] of [
      [viewer, FORBIDDEN],
      [admin, FORBIDDEN],
      [owner, FORBIDDEN],
      [other.owner, NOT_FOUND],
    ] as const) {
      expect(await grant(actor, team, hostId, admin)).toEqual(expected);
    }
    expect(outcomeOf(await other.owner.get(pathOf(team, hostId)))).toEqual(NOT_FOUND);
    expect(await grant(member, team, randomUUID(), admin)).toEqual(NOT_FOUND);
    expect(await grant(member, team, hostId, member)).toEqual(INVALID);
    expect(await grant(member, team, hostId, admin, [...LAUNCH, ...LAUNCH])).toEqual(INVALID);
    for (const nobody of [viewer, other.member]) {
      expect(await grant(member, team, hostId, nobody)).toEqual([422, 'grantee_not_member']);
    }
    expect(await typesSince(team, from)).toEqual([]);

    expect(await grant(member, team, hostId, admin)).toEqual(DONE);
    expect(await grant(member, team, hostId, admin)).toEqual(DONE);
    expect(await grantsOf(team, hostId)).toEqual([
      { userId: admin.userId, displayName: 'Adela', ...LAUNCH[0] },
    ]);
    expect(await grant(owner, team, hostId, admin, [])).toEqual(DONE);
    expect(await grantsOf(team, hostId)).toEqual([]);
    expect(await typesSince(team, from)).toEqual(['host.control.changed', 'host.control.changed']);
    expect((await auditOf(h.pool, team.orgId)).map((a) => [a.action, a.actor_id])).toEqual([
      ['host.grants_changed', member.userId],
      ['host.grants_changed', owner.userId],
    ]);
  });

  it('does not mix the identifiers of two organizations of the same person', async () => {
    const [a, b] = [await scene(), await scene()];
    const actor = a.team.member;
    await h.pool.query(
      `insert into organization_members (org_id, user_id, role) values ($1, $2, 'member')`,
      [b.team.orgId, actor.userId],
    );
    expect(outcomeOf(await actor.get(pathOf(a.team, b.hostId)))).toEqual(NOT_FOUND);
    expect(await grant(actor, a.team, b.hostId, a.team.admin)).toEqual(NOT_FOUND);
    expect(await grant(actor, a.team, a.hostId, b.team.admin)).toEqual([422, 'grantee_not_member']);
  });

  it('has a maximum per host', async () => {
    const { team, hostId } = await scene();
    await h.pool.query(
      `insert into host_control_grants (org_id, host_id, user_id, repository_ref, allowed)
       select $1, $2, $3, 'r' || i, '{launch_agent}' from generate_series(1, 1000) i`,
      [team.orgId, hostId, team.owner.userId],
    );
    expect(await grant(team.member, team, hostId, team.admin)).toEqual([409, 'limit_reached']);
    expect(await grant(team.member, team, hostId, team.owner)).toEqual(DONE);
  });

  it('is lost by whoever leaves or becomes a viewer, and with the host', async () => {
    const { team, hostId } = await scene();
    const { admin, member, owner } = team;
    for (const person of [admin, owner]) await grant(member, team, hostId, person);
    const from = (await eventsOf(h.pool, team.orgId)).length;
    const demoted = await owner.patch(`${team.base}/members/${admin.userId}`, {
      expectedRole: 'admin',
      role: 'viewer',
    });
    expect(demoted.status).toBe(200);
    expect((await grantsOf(team, hostId)).map(({ userId }) => userId)).toEqual([owner.userId]);
    expect(await typesSince(team, from)).toEqual(['member.changed', 'host.control.changed']);
    expect((await member.post(`${team.base}/hosts/${hostId}/revoke`)).status).toBe(204);
    expect(
      await rowsOf(h.pool, 'select 1 from host_control_grants where host_id = $1', [hostId]),
    ).toEqual([]);
    expect(outcomeOf(await member.get(pathOf(team, hostId)))).toEqual(NOT_FOUND);
    expect(await grant(member, team, hostId, owner)).toEqual(NOT_FOUND);
  });

  it('is not given to someone who is becoming a viewer', async () => {
    const { team, hostId } = await scene();
    const [late] = await whileHolding(
      h,
      `update organization_members set role = 'viewer' where org_id = $1 and user_id = $2`,
      [team.orgId, team.admin.userId],
      async () => {
        const waiting = grant(team.member, team, hostId, team.admin);
        await waitForLocks(h, 1);
        return [waiting];
      },
    );
    expect(await late).toEqual([422, 'grantee_not_member']);
  });
});
