import { QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CrewboardApi } from './client';
import { createQueryClient } from './context';
import { ApiError } from './errors';
import { LiveUpdates } from './live-updates';
import { queryKeys } from './query-keys';

const ORG = '10000000-0000-4000-8000-000000000001';
const PROJECT = '20000000-0000-4000-8000-000000000001';

class FakeSource extends EventTarget {
  readyState = 1;
  onopen = () => undefined;
  onerror = () => undefined;
  onmessage: (event: { data: string }) => void = () => undefined;
  constructor(readonly after: string | undefined) {
    super();
  }
  close = () => (this.readyState = 2);
  /** Any answer that is not 200. */
  refuse() {
    this.readyState = 2;
    this.onerror();
  }
  emit = (type: string, payload: object) =>
    this.onmessage({
      data: JSON.stringify({
        schemaVersion: 1,
        eventId: ORG,
        orgId: ORG,
        resourceId: PROJECT,
        occurredAt: '2026-12-31T12:00:00.000Z',
        type,
        payload,
      }),
    });
}

let sources: FakeSource[];
let live: LiveUpdates;
let cursor: number;
const getMe = vi.fn();
const listOrganizations = vi.fn();
const getBoard = vi.fn();
const getMembers = vi.fn();
const getHosts = vi.fn();
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let client: ReturnType<typeof createQueryClient>;

const watch = (queryKey: readonly string[], queryFn: () => unknown) =>
  new QueryObserver(client, { queryKey, queryFn }).subscribe(() => undefined);
const watchBoard = () => watch(queryKeys.board(ORG, PROJECT), getBoard);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  sources = [];
  cursor = 10;
  getMe.mockResolvedValue({ user: {} });
  listOrganizations.mockResolvedValue({ organizations: [{ id: ORG }] });
  getBoard.mockImplementation(() => Promise.resolve({ cursor: String(cursor++) }));
  getMembers.mockResolvedValue([]);
  getHosts.mockResolvedValue([]);
  client = createQueryClient();
  const api = {
    getMe,
    listOrganizations,
    openEvents: (_orgId: string, after?: string) => {
      const source = new FakeSource(after);
      sources.push(source);
      return source;
    },
  };
  live = new LiveUpdates(api as unknown as CrewboardApi, client);
});

afterEach(() => {
  live.stop();
  client.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('without a board, loads the lists again once the stream is open', async () => {
  watch(queryKeys.members(ORG), getMembers);
  await wait(0);
  live.start(ORG);
  expect(sources[0]!.after).toBeUndefined();
  await wait(1_000);
  expect(getMembers).toHaveBeenCalledTimes(1);
  sources[0]!.onopen();
  await wait(1_000);
  expect(getMembers).toHaveBeenCalledTimes(2);
});

it('loads only what an event makes old, once for a burst', async () => {
  watchBoard();
  watch(queryKeys.hosts(ORG), getHosts);
  watch(queryKeys.members(ORG), getMembers);
  await wait(0);
  live.start(ORG, '10');
  sources[0]!.onopen();
  for (let n = 1; n <= 20; n++)
    sources[0]!.emit('task.updated', { projectId: PROJECT, version: n });
  sources[0]!.emit('something.new', {});
  await wait(1_000);
  expect(getBoard).toHaveBeenCalledTimes(2);
  expect(getMembers).toHaveBeenCalledTimes(1);
  expect(getHosts).toHaveBeenCalledTimes(1);
  sources[0]!.emit('host.status.changed', { status: 'revoked' });
  await wait(1_000);
  expect(getHosts).toHaveBeenCalledTimes(2);
  expect(getBoard).toHaveBeenCalledTimes(2);
});

it('reads the sessions again when one changes, or its link or its host, and not the board', async () => {
  const getSessions = vi.fn().mockResolvedValue({ sessions: [] });
  watchBoard();
  watch(queryKeys.projectSessions(ORG, PROJECT), getSessions);
  await wait(0);
  live.start(ORG, '10');
  sources[0]!.onopen();
  const events: [string, object][] = [
    ['task.session.changed', { projectId: PROJECT, sessionId: ORG, linked: true }],
    ['agent.session.updated', { hostId: ORG, state: 'idle', listed: true }],
    ['host.status.changed', { status: 'online' }],
  ];
  for (const [index, [type, payload]] of events.entries()) {
    sources[0]!.emit(type, payload);
    await wait(1_000);
    expect(getSessions).toHaveBeenCalledTimes(index + 2);
  }
  expect(getBoard).toHaveBeenCalledTimes(1);
});

it('reads the runs and the grants again when one changes, and not the board', async () => {
  const getRuns = vi.fn().mockResolvedValue({ runs: [] });
  const getGrants = vi.fn().mockResolvedValue({ grants: [] });
  watchBoard();
  watch(queryKeys.projectRuns(ORG, PROJECT), getRuns);
  watch(queryKeys.hostGrants(ORG, ORG), getGrants);
  await wait(0);
  live.start(ORG, '10');
  sources[0]!.onopen();
  sources[0]!.emit('run.state.changed', { taskId: ORG, state: 'UNKNOWN' });
  await wait(1_000);
  sources[0]!.emit('command.state.changed', { runId: ORG, state: 'leased' });
  await wait(1_000);
  expect(getRuns).toHaveBeenCalledTimes(3);
  expect(getGrants).toHaveBeenCalledTimes(1);
  sources[0]!.emit('host.control.changed', {});
  await wait(1_000);
  expect(getGrants).toHaveBeenCalledTimes(2);
  expect(getBoard).toHaveBeenCalledTimes(1);
});

it('reads again if something changes during a read, without interrupting it', async () => {
  watchBoard();
  await wait(0);
  live.start(ORG, '10');
  getBoard.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve({ cursor: '20' }), 500)),
  );
  sources[0]!.emit('task.created', { projectId: PROJECT, version: 1 });
  await wait(300);
  sources[0]!.emit('task.created', { projectId: PROJECT, version: 1 });
  await wait(200);
  expect(getBoard).toHaveBeenCalledTimes(2);
  await wait(2_000);
  expect(getBoard).toHaveBeenCalledTimes(3);
});

it('after a resync loads the board, then the lists, and follows from its cursor', async () => {
  watchBoard();
  watch(queryKeys.members(ORG), getMembers);
  await wait(0);
  live.start(ORG, '10');
  sources[0]!.onopen();
  sources[0]!.dispatchEvent(new Event('resync'));
  await wait(0);
  expect(sources[0]!.readyState).toBe(2);
  expect(sources[1]!.after).toBe('11');
  expect(getMe).not.toHaveBeenCalled();
  expect(getMembers).toHaveBeenCalledTimes(1);
  await wait(1_000);
  expect(getMembers).toHaveBeenCalledTimes(2);
});

it('when it is refused asks who is there, waiting longer each time, and marks the data as old', async () => {
  live.start(ORG);
  getMe.mockRejectedValue(new ApiError('unavailable'));
  sources[0]!.refuse();
  await wait(0);
  expect(getMe).toHaveBeenCalledTimes(1);
  await wait(1_000);
  expect(getMe).toHaveBeenCalledTimes(2);
  await wait(1_900);
  expect(getMe).toHaveBeenCalledTimes(2);
  expect(live.lost).toBe(false);
  await wait(2_200);
  expect(getMe).toHaveBeenCalledTimes(3);
  expect(live.lost).toBe(true);
  getMe.mockResolvedValue({ user: {} });
  live.retry();
  await wait(0);
  expect(sources).toHaveLength(2);
  sources[1]!.onopen();
  expect(live.lost).toBe(false);
});

it('stops when the person is no longer in the organization', async () => {
  live.start(ORG);
  listOrganizations.mockResolvedValue({ organizations: [] });
  sources[0]!.refuse();
  await wait(60_000);
  expect(sources).toHaveLength(1);
  expect(client.getQueryData(queryKeys.organizations)).toEqual({ organizations: [] });
});

it('when the session ends waits for the person to sign in again', async () => {
  live.start(ORG);
  getMe.mockRejectedValue(new ApiError('unauthenticated'));
  sources[0]!.refuse();
  await wait(60_000);
  expect(getMe).toHaveBeenCalledTimes(1);
  getMe.mockResolvedValue({ user: {} });
  client.setQueryData(queryKeys.me, { user: {} });
  await wait(2_000);
  expect(sources).toHaveLength(2);
});

it('changing page keeps the stream; changing organization, not', () => {
  live.start(ORG);
  live.start(ORG, '99');
  expect(sources).toHaveLength(1);
  live.start(PROJECT);
  expect(sources[0]!.readyState).toBe(2);
  expect(sources).toHaveLength(2);
});

it('reads the review of a task again when GitHub reports or a person decides', async () => {
  const getReview = vi.fn().mockResolvedValue({ references: [] });
  watchBoard();
  watch(queryKeys.taskReview(ORG, ORG), getReview);
  await wait(0);
  live.start(ORG, '10');
  sources[0]!.onopen();
  sources[0]!.emit('review.updated', { taskId: ORG });
  await wait(1_000);
  expect(getReview).toHaveBeenCalledTimes(2);
  sources[0]!.emit('review.updated', { taskId: PROJECT });
  await wait(1_000);
  expect(getReview).toHaveBeenCalledTimes(2);
  expect(getBoard).toHaveBeenCalledTimes(1);
});
