import type { AdapterStatus, HeartbeatRequest, RepositoryControl } from '@crewboard/protocol';
import { createHash, randomBytes } from 'node:crypto';
import type { Team } from './board.js';
import type { App, Browser, Harness, Reply } from './harness.js';

// A machine that accepts orders, as the API sees it. Shared by the tests of grants and runs.

export const EVERYTHING: RepositoryControl = {
  repositoryRef: 'demo',
  allowed: ['launch_agent', 'send_message', 'cancel_agent'],
  agentTypes: ['claude'],
};

export const adapterWith = (can: boolean, adapterType = 'mock'): AdapterStatus => ({
  adapterType,
  simulated: true,
  availability: {
    available: true,
    version: '1.0.0',
    versionTested: true,
    capabilities: { listSessions: true, launch: can, sendMessage: can, cancel: can },
  },
});

export interface Machine {
  hostId: string;
  /** Another app, to talk to a second process of the API. */
  call: <T = Record<string, never>>(path: string, body?: object, app?: App) => Promise<Reply<T>>;
  beat: (changes?: Partial<HeartbeatRequest>) => Promise<Reply>;
}

/** Paired and online. In `control` over the repository `demo` unless told otherwise. */
export async function createMachine(
  h: Harness,
  team: Team,
  owner: Browser,
  heartbeat: Partial<HeartbeatRequest> | null = {},
): Promise<Machine> {
  const hostId = await h.addRow('hosts', {
    org_id: team.orgId,
    owner_user_id: owner.userId,
    label: 'Laptop',
    os: 'linux',
    connector_version: '0.0.0',
  });
  const token = `cbd_${randomBytes(32).toString('base64url')}`;
  await h.addRow('host_credentials', {
    org_id: team.orgId,
    host_id: hostId,
    token_hash: createHash('sha256').update(token).digest('hex'),
    expires_at: new Date(Date.now() + 3_600_000),
  });
  const call: Machine['call'] = async (path, body, app = h.app) => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/connector${path}`,
      headers: { authorization: `Bearer ${token}` },
      ...(body && { payload: { schemaVersion: 1, ...body } }),
    });
    return {
      status: response.statusCode,
      body: response.body === '' ? {} : response.json(),
      headers: response.headers,
      setCookie: [],
    } as never;
  };
  const beat: Machine['beat'] = (changes = {}) =>
    call('/heartbeat', {
      connectorVersion: '0.1.0',
      mode: 'control',
      adapters: [adapterWith(true)],
      control: [EVERYTHING],
      ...changes,
    });
  if (heartbeat) {
    const { status } = await beat(heartbeat);
    if (status !== 204) throw new Error(`heartbeat: ${status}`);
  }
  return { hostId, call, beat };
}
