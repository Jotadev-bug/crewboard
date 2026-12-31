import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NoResponseError, retryDelay } from './errors';
import { HttpApi } from './http-api';

const ORG = '10000000-0000-4000-8000-000000000001';
const TASK = '40000000-0000-4000-8000-000000000001';
const MOVE = {
  schemaVersion: 1,
  expectedVersion: 1,
  columnId: ORG,
  previousTaskId: null,
  nextTaskId: null,
} as const;
const api = new HttpApi();

const answers = (body: unknown, init?: ResponseInit) => {
  const spy = vi.fn(() =>
    Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), init)),
  );
  vi.stubGlobal('fetch', spy);
  return spy;
};
const failure = (code: string) => ({ error: { code, message: '', requestId: 'req-1' } });

afterEach(() => vi.unstubAllGlobals());

describe('the HTTP client', () => {
  it('asks the same origin and validates the answer', async () => {
    const fetched = answers({ schemaVersion: 1, organizations: [] });
    expect((await api.listOrganizations()).organizations).toEqual([]);
    expect(fetched).toHaveBeenCalledWith('/api/v1/organizations', expect.anything());
    answers({ schemaVersion: 1, organizations: 'none' });
    await expect(api.listOrganizations()).rejects.toMatchObject({ code: 'invalid_answer' });
  });

  it('sends the key of a run in its header, and a lost answer is never a failure', async () => {
    const fetched = answers('<html>', { status: 502 });
    const body = {
      schemaVersion: 1,
      expectedVersion: 1,
      hostId: ORG,
      adapterType: 'mock',
      repositoryRef: 'app',
      agentType: 'claude',
    } as const;
    await expect(api.createRun(ORG, TASK, body, 'key-12345')).rejects.toThrow(NoResponseError);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(fetched).toHaveBeenCalledWith(
      `/api/v1/organizations/${ORG}/tasks/${TASK}/runs`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'key-12345' },
      }),
    );
  });

  it('sends the key of a cancellation, which has no body', async () => {
    const fetched = answers(failure('host_offline'), { status: 409 });
    await expect(api.cancelRun(ORG, TASK, 'key-12345')).rejects.toMatchObject({
      code: 'host_offline',
    });
    expect(fetched).toHaveBeenCalledWith(`/api/v1/organizations/${ORG}/runs/${TASK}/cancel`, {
      method: 'POST',
      headers: { 'idempotency-key': 'key-12345' },
      cache: 'no-store',
      signal: expect.anything(),
    });
  });

  it('keeps the code, the reference and the wait of an error', async () => {
    answers(failure('rate_limited'), { status: 429, headers: { 'retry-after': '40' } });
    const error = await api.getMe().catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'rate_limited', requestId: 'req-1', retryAfter: 40 });
    expect(retryDelay(0, error)).toBeGreaterThanOrEqual(40_000);
  });

  it('does not know what happened if the network, a proxy or the answer fails', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(api.moveTask(ORG, TASK, MOVE)).rejects.toThrow(NoResponseError);
    answers('Internal Server Error', { status: 500 });
    await expect(api.moveTask(ORG, TASK, MOVE)).rejects.toThrow(NoResponseError);
    answers('{"task":');
    await expect(api.moveTask(ORG, TASK, MOVE)).rejects.toThrow(NoResponseError);
  });

  it('reads the sessions of a project, and links one without a body', async () => {
    const fetched = answers({ schemaVersion: 1, sessions: [], truncated: false });
    await api.listSessions(ORG, { projectId: TASK });
    expect(fetched).toHaveBeenLastCalledWith(
      `/api/v1/organizations/${ORG}/sessions?projectId=${TASK}`,
      expect.objectContaining({ method: 'GET' }),
    );
    const changed = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', changed);
    await api.linkSession(ORG, TASK, ORG);
    await api.unlinkSession(ORG, TASK, ORG);
    const url = `/api/v1/organizations/${ORG}/tasks/${TASK}/sessions/${ORG}`;
    expect(changed).toHaveBeenNthCalledWith(1, url, expect.objectContaining({ method: 'PUT' }));
    expect(changed).toHaveBeenNthCalledWith(2, url, expect.objectContaining({ method: 'DELETE' }));
  });

  it('never sends an id from the address that is not one', async () => {
    const fetched = answers({});
    await expect(api.getBoard(ORG, '../members')).rejects.toThrow(new ApiError('not_found'));
    expect(fetched).not.toHaveBeenCalled();
  });
});
