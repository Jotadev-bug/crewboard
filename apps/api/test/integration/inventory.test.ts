import {
  type AdapterStatus,
  type InventoryRequest,
  LIMITS,
  type RuntimeSession,
} from '@crewboard/protocol';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { waitForLocks, whileHolding } from './board.js';
import {
  createHarness,
  describeWithDatabase,
  eventsOf,
  type Harness,
  type Reply,
  rowsOf,
} from './harness.js';

const T0 = '2026-12-31T10:00:00.000Z';
const T1 = '2026-12-31T10:00:05.000Z';
const APPLIED = { status: 200, body: { schemaVersion: 1, applied: true } };
const IGNORED = { status: 200, body: { schemaVersion: 1, applied: false } };

const session = (externalId: string, changes: Partial<RuntimeSession> = {}): RuntimeSession => ({
  externalId,
  kind: 'chat',
  agentType: 'claude',
  state: 'working',
  repositoryRef: 'demo',
  observedAt: T0,
  ...changes,
});

describeWithDatabase('the inventory', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  const call = async (path: string, token: string, body: object) => {
    const response = await h.app.inject({
      method: 'POST',
      url: `/api/v1/connector${path}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { schemaVersion: 1, ...body },
    });
    return {
      status: response.statusCode,
      body: response.body === '' ? {} : response.json(),
    } as Pick<Reply<{ applied?: boolean }>, 'status' | 'body'>;
  };

  /** A host with a credential and, unless told otherwise, the mock adapter registered. */
  const createHost = async (registered = true) => {
    const owner = await h.register();
    const orgId = await h.createOrg({ owner });
    const hostId = await h.addRow('hosts', {
      org_id: orgId,
      owner_user_id: owner.userId,
      label: 'Laptop',
      os: 'linux',
      connector_version: '0.0.0',
    });
    const token = `cbd_${randomBytes(32).toString('base64url')}`;
    await h.addRow('host_credentials', {
      org_id: orgId,
      host_id: hostId,
      token_hash: createHash('sha256').update(token).digest('hex'),
      expires_at: new Date(Date.now() + 3_600_000),
    });
    const register = (adapterType = 'mock') => {
      const adapter: AdapterStatus = {
        adapterType,
        simulated: true,
        availability: { available: false, reason: 'runtime_unreachable' },
      };
      return call('/heartbeat', token, {
        connectorVersion: '0.0.0',
        mode: 'monitor',
        adapters: [adapter],
      });
    };
    if (registered) expect((await register()).status).toBe(204);
    const epoch = randomUUID();
    const report = (
      sequence: number,
      sessions: RuntimeSession[],
      changes: Partial<InventoryRequest> & {
        omissions?: InventoryRequest['inventory']['omissions'];
      } = {},
    ) => {
      const { omissions = [], ...rest } = changes;
      const inventory = { observedAt: sessions[0]?.observedAt ?? T1, sessions, omissions };
      return call('/inventory', token, {
        adapterType: 'mock',
        epoch,
        sequence,
        inventory,
        ...rest,
      });
    };
    const sessions = () =>
      rowsOf(
        h.pool,
        `select external_session_id as id, runtime_state as state, listed, observed_at, metadata,
                last_sequence::int as sequence
           from agent_sessions where host_id = $1 order by external_session_id`,
        [hostId],
      );
    const adapters = () =>
      rowsOf(
        h.pool,
        `select adapter_type, inventory_epoch as epoch, inventory_sequence::int as sequence,
                inventory_observed_at as observed_at, inventory_omissions as omissions
           from host_adapters where host_id = $1`,
        [hostId],
      );
    const events = async () =>
      (await eventsOf(h.pool, orgId))
        .filter((event) => event.type === 'agent.session.updated')
        .map((event) => event.payload as Record<string, unknown>);
    return { orgId, hostId, token, epoch, register, report, sessions, adapters, events };
  };
  const code = (reply: { status: number; body: { error?: { code: string } } }) => [
    reply.status,
    reply.body.error?.code,
  ];

  it('cannot fill the disk: sessions without a task or a run are forgotten, and it has a limit', async () => {
    const host = await createHost();
    expect(await host.report(1, [session('linked')])).toEqual(APPLIED);
    const projectId = await h.addRow('projects', { org_id: host.orgId, name: 'P' });
    const columnId = await h.addRow('board_columns', {
      org_id: host.orgId,
      project_id: projectId,
      name: 'Todo',
      kind: 'Todo',
      position: 1024,
    });
    const taskId = await h.addRow('tasks', {
      org_id: host.orgId,
      project_id: projectId,
      column_id: columnId,
      title: 'T',
      position: 1024,
    });
    await h.pool.query('update agent_sessions set task_id = $1 where host_id = $2', [
      taskId,
      host.hostId,
    ]);
    // Always with an omission, so that the server never takes any of them as gone.
    const omissions: InventoryRequest['inventory']['omissions'] = ['truncated'];
    const perInventory = LIMITS.sessionsPerInventory;
    const rounds = LIMITS.sessionsPerHost / perInventory + 1;
    for (let n = 1; n <= rounds; n += 1) {
      const observedAt = new Date(Date.parse(T0) + n * 1_000).toISOString();
      const fresh = Array.from({ length: perInventory }, (_, i) =>
        session(`${n}-${i}`, { observedAt }),
      );
      expect(await host.report(n + 1, fresh, { omissions })).toEqual(APPLIED);
    }
    const ids = (await host.sessions()).map(({ id }) => String(id));
    expect(ids).toHaveLength(LIMITS.sessionsPerHost);
    expect(ids).toContain('linked');
    expect(ids.filter((id) => id.startsWith(`${rounds}-`))).toHaveLength(perInventory);
    // The oldest is announced as no longer listed.
    const gone = (await host.events()).filter(({ listed }) => listed === false);
    expect(gone).toHaveLength(perInventory + 1);

    for (let n = rounds + 1; n < 60; n += 1) await host.report(1, []);
    expect(code(await host.report(1, []))).toEqual([429, 'rate_limited']);
    expect((await host.register()).status).toBe(204);
  });

  it('is saved with only the allowed fields, and announced', async () => {
    const host = await createHost();
    const leaky = { ...session('a', { branch: 'main' }), title: 'Private', cwd: '/home/ada' };
    expect(await host.report(1, [leaky, session('b', { state: 'done' })])).toEqual(APPLIED);
    expect(await host.sessions()).toEqual([
      {
        id: 'a',
        state: 'working',
        listed: true,
        observed_at: new Date(T0),
        metadata: { kind: 'chat', agentType: 'claude', repositoryRef: 'demo', branch: 'main' },
        sequence: 1,
      },
      expect.objectContaining({ id: 'b', state: 'done' }),
    ]);
    expect(await host.adapters()).toEqual([
      {
        adapter_type: 'mock',
        epoch: host.epoch,
        sequence: 1,
        observed_at: new Date(T0),
        omissions: [],
      },
    ]);
    expect(await host.events()).toContainEqual({
      hostId: host.hostId,
      state: 'working',
      listed: true,
      sourceSequence: 1,
      observedAt: T0,
    });
    expect(await host.events()).toHaveLength(2);
  });

  it('announces only the sessions in which something visible changes', async () => {
    const host = await createHost();
    await host.report(1, [session('a'), session('b')]);
    await host.report(2, [session('a', { observedAt: T1 }), session('b', { observedAt: T1 })]);
    expect(await host.events()).toHaveLength(2);
    expect(await host.sessions()).toMatchObject([
      { observed_at: new Date(T1), sequence: 2 },
      { observed_at: new Date(T1), sequence: 2 },
    ]);
    await host.report(3, [
      session('a', { state: 'done', lastTurnOutcome: 'succeeded' }),
      session('b', { branch: 'other' }),
    ]);
    const events = (await host.events()).slice(2);
    expect(events).toHaveLength(2);
    expect(events).toContainEqual(
      expect.objectContaining({ state: 'done', lastTurnOutcome: 'succeeded', sourceSequence: 3 }),
    );
  });

  it('is refused before the adapter is registered, and accepted after', async () => {
    const host = await createHost(false);
    expect(code(await host.report(1, [session('a')]))).toEqual([409, 'adapter_not_registered']);
    expect([await host.adapters(), await host.sessions(), await host.events()]).toEqual([
      [],
      [],
      [],
    ]);
    await host.register();
    expect(await host.report(1, [session('a')])).toEqual(APPLIED);
  });

  it('is ignored if it is not newer, and needs sequence 1 for another epoch', async () => {
    const host = await createHost();
    expect(code(await host.report(2, []))).toEqual([409, 'inventory_epoch_mismatch']);
    await host.report(1, [session('a')]);
    await host.report(5, [session('a', { state: 'waiting_input' })]);
    const before = [await host.sessions(), await host.adapters(), await host.events()];
    expect(await host.report(5, [])).toEqual(IGNORED);
    expect(await host.report(4, [session('b')])).toEqual(IGNORED);
    const epoch = randomUUID();
    expect(code(await host.report(6, [], { epoch }))).toEqual([409, 'inventory_epoch_mismatch']);
    expect([await host.sessions(), await host.adapters(), await host.events()]).toEqual(before);

    expect(await host.report(1, [session('a')], { epoch })).toEqual(APPLIED);
    expect(await host.adapters()).toMatchObject([{ epoch, sequence: 1 }]);
    expect(await host.sessions()).toMatchObject([{ id: 'a', state: 'working', sequence: 1 }]);
  });

  it('does not say that a missing session ended', async () => {
    const host = await createHost();
    await host.report(1, [session('a'), session('b')]);
    // Incomplete: nothing is known about the one that is missing.
    await host.report(2, [session('a')], { omissions: ['truncated', 'truncated'] });
    expect(await host.sessions()).toMatchObject([{ listed: true }, { listed: true, sequence: 1 }]);
    expect(await host.adapters()).toMatchObject([{ omissions: ['truncated'] }]);
    expect(await host.events()).toHaveLength(2);

    await host.report(3, [session('a', { observedAt: T1 })]);
    await host.report(4, [session('a', { observedAt: T1 })]);
    expect(await host.sessions()).toMatchObject([
      { id: 'a', listed: true },
      { id: 'b', listed: false, state: 'working', observed_at: new Date(T0), sequence: 3 },
    ]);
    expect((await host.events()).slice(2)).toEqual([
      expect.objectContaining({ listed: false, state: 'working', observedAt: T0 }),
    ]);

    await host.report(5, [session('a'), session('b')]);
    expect((await host.events()).slice(3)).toEqual([expect.objectContaining({ listed: true })]);
  });

  it('keeps the link of a session with its task', async () => {
    const host = await createHost();
    await host.report(1, [session('a')]);
    const org = host.orgId;
    const project = await h.addRow('projects', { org_id: org, name: 'Project' });
    const parent = { org_id: org, project_id: project, position: 1024 };
    const column = await h.addRow('board_columns', { ...parent, name: 'To do', kind: 'Todo' });
    const task = await h.addRow('tasks', { ...parent, column_id: column, title: 'Task' });
    await h.pool.query('update agent_sessions set task_id = $1 where host_id = $2', [
      task,
      host.hostId,
    ]);
    await host.report(2, [session('a', { state: 'done' })]);
    await host.report(3, []);
    const links = await rowsOf(h.pool, 'select task_id from agent_sessions where host_id = $1', [
      host.hostId,
    ]);
    expect(links).toEqual([{ task_id: task }]);
  });

  it('only touches its own adapter and host', async () => {
    const [one, other] = [await createHost(), await createHost()];
    await one.register('second');
    await one.report(1, [session('a')]);
    await one.report(1, [session('a')], { adapterType: 'second' });
    await other.report(1, [session('a')]);
    await one.report(2, []);
    expect((await one.sessions()).map((row) => row['listed']).sort()).toEqual([false, true]);
    expect(await other.sessions()).toMatchObject([{ listed: true }]);
    expect(await other.events()).toHaveLength(1);
  });

  it('admits the largest one, over the limit of the web', async () => {
    const host = await createHost();
    const sessions = Array.from({ length: LIMITS.sessionsPerInventory }, (_, i) =>
      session(`${i}-`.padEnd(256, 'x'), { branch: 'b'.repeat(255) }),
    );
    expect(JSON.stringify(sessions).length).toBeGreaterThan(LIMITS.webBodyBytes);
    expect(await host.report(1, sessions)).toEqual(APPLIED);
    expect(await host.sessions()).toHaveLength(LIMITS.sessionsPerInventory);
    const tooMany = [...sessions, session('one-more')];
    expect(code(await host.report(2, tooMany))).toEqual([400, 'validation_failed']);
  });

  it('changes nothing if the host is revoked while it waits', async () => {
    const host = await createHost();
    const reply = await whileHolding(
      h,
      'update hosts set revoked_at = now() where id = $1',
      [host.hostId],
      async () => {
        const waiting = host.report(1, [session('a')]);
        await waitForLocks(h, 1);
        return [waiting];
      },
    ).then(([waiting]) => waiting);
    expect(reply && code(reply)).toEqual([401, 'unauthenticated']);
    expect(await host.sessions()).toEqual([]);
  });

  it('applies two at once one after the other', async () => {
    const host = await createHost();
    await host.report(1, []);
    const replies = await Promise.all(
      [2, 3, 4, 5].map((n) => host.report(n, [session('a', { branch: `b${n}` })])),
    );
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    expect(await host.adapters()).toMatchObject([{ sequence: 5 }]);
    expect(await host.sessions()).toMatchObject([{ sequence: 5, metadata: { branch: 'b5' } }]);
  });
});
