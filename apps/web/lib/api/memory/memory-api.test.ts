import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError, NoResponseError } from '../errors';
import { createDemoData, DEMO_PROJECT_ID } from './demo-data';
import { MemoryApi } from './memory-api';

const data = createDemoData();
const org = data.organization.id;
const v1 = { schemaVersion: 1 } as const;
let api: MemoryApi;

beforeEach(() => {
  api = new MemoryApi({ data, latencyMs: 0 });
});

const board = () => api.getBoard(org, DEMO_PROJECT_ID);
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => (error instanceof ApiError ? error.code : error),
  );

describe('MemoryApi follows rest.md', () => {
  it('creates at the end of the first Todo column', async () => {
    const { task } = await api.createTask(org, DEMO_PROJECT_ID, { ...v1, title: '  Nueva ' });
    const { columns, tasks } = await board();
    expect(task).toMatchObject({ title: 'Nueva', version: 1, columnId: columns[0]!.id });
    expect(tasks.filter(({ columnId }) => columnId === columns[0]!.id).at(-1)?.id).toBe(task.id);
    expect(
      await code(
        api.createTask(org, DEMO_PROJECT_ID, { ...v1, title: 'x', columnId: columns[1]!.id }),
      ),
    ).toBe('invalid_transition');
  });

  it('refuses bodies the schema refuses', async () => {
    expect(await code(api.createTask(org, DEMO_PROJECT_ID, { ...v1, title: ' ' }))).toBe(
      'validation_failed',
    );
    expect(await code(api.updateTask(org, data.tasks[0]!.id, { ...v1, expectedVersion: 1 }))).toBe(
      'validation_failed',
    );
  });

  it('checks the version and does not raise it when nothing changes', async () => {
    const { id, title } = data.tasks[0]!;
    const same = await api.updateTask(org, id, { ...v1, expectedVersion: 1, title });
    expect(same.task.version).toBe(1);
    const changed = await api.updateTask(org, id, { ...v1, expectedVersion: 1, title: 'Otra' });
    expect(changed.task.version).toBe(2);
    expect(await code(api.updateTask(org, id, { ...v1, expectedVersion: 1, title: 'z' }))).toBe(
      'version_conflict',
    );
  });

  it('moves between neighbours and refuses the ones that are not contiguous', async () => {
    const { columns, tasks } = await board();
    const moved = tasks.find(({ columnId }) => columnId === columns[0]!.id)!;
    const [first, second] = tasks.filter(({ columnId }) => columnId === columns[1]!.id);
    const move = (previousTaskId: string | null, nextTaskId: string | null, columnId: string) =>
      api.moveTask(org, moved.id, {
        ...v1,
        expectedVersion: 1,
        columnId,
        previousTaskId,
        nextTaskId,
      });
    expect(await code(move(null, null, columns[1]!.id))).toBe('stale_neighbors');
    expect(await code(move(second!.id, first!.id, columns[1]!.id))).toBe('stale_neighbors');
    expect(await code(move(null, null, columns[4]!.id))).toBe('invalid_transition');
    await move(first!.id, second!.id, columns[1]!.id);
    const after = (await board()).tasks.filter(({ columnId }) => columnId === columns[1]!.id);
    expect(after.map(({ id }) => id)).toEqual([first!.id, moved.id, second!.id]);
  });

  it('refuses changes of a viewer, in another organization and in an archived project', async () => {
    const archived = data.tasks.at(-1)!;
    const change = { ...v1, expectedVersion: 1, title: 'x' };
    expect(await code(api.updateTask(org, archived.id, change))).toBe('resource_archived');
    expect(await code(api.getBoard(crypto.randomUUID(), DEMO_PROJECT_ID))).toBe('not_found');
    api.scenario = 'viewer';
    expect(await code(api.updateTask(org, data.tasks[0]!.id, change))).toBe('forbidden');
  });

  it('links one session to one task, only to its owner', async () => {
    const [working, , ofMateo, done] = data.sessions;
    const [first] = data.tasks;
    const link = (taskId: string, sessionId: string) =>
      code(api.linkSession(org, taskId, sessionId));
    expect(await link(first!.id, ofMateo!.id)).toBe('forbidden');
    expect(await link(first!.id, working!.id)).toBe('already_linked');
    expect(await link(working!.taskId!, done!.id)).toBe('already_linked');
    expect(await link(data.tasks.at(-1)!.id, done!.id)).toBe('resource_archived');
    expect(await link(first!.id, done!.id)).toBe('ok');
    expect(await link(first!.id, done!.id)).toBe('ok');
    const linked = async () =>
      (await api.listSessions(org, { projectId: DEMO_PROJECT_ID })).sessions.map(({ id }) => id);
    expect(await linked()).toContain(done!.id);
    await api.revokeHost(org, done!.hostId);
    expect(await linked()).toContain(done!.id);
    await api.unlinkSession(org, first!.id, done!.id);
    expect(await linked()).not.toContain(done!.id);
    expect(await link(first!.id, done!.id)).toBe('not_found');
  });

  it('makes one run per key and per task, and only a person resolves an unknown one', async () => {
    const { runs, sessions, hosts, tasks } = data;
    const [unknown] = runs;
    const body = {
      ...{ ...v1, expectedVersion: 1, hostId: hosts[0]!.id, adapterType: 'mock' },
      ...{ repositoryRef: 'partes-marea', agentType: 'claude' },
    };
    const free = tasks[0]!.id;
    const { run } = await api.createRun(org, free, body, 'first-key');
    expect((await api.createRun(org, free, body, 'first-key')).run.id).toBe(run.id);
    expect(await code(api.createRun(org, free, body, 'other-key'))).toBe('active_run_exists');
    expect(await code(api.createRun(org, unknown!.taskId, body, 'third-key'))).toBe(
      'active_run_exists',
    );
    const failed = { ...v1, outcome: 'FAILED' } as const;
    expect(await code(api.closeRun(org, run.id, failed))).toBe('invalid_transition');
    const idle = sessions.find(({ state }) => state === 'done')!;
    const attached = await api.attachRunSession(org, unknown!.id, { ...v1, sessionId: idle.id });
    expect(attached.run).toMatchObject({ state: 'RUNNING', sessionId: idle.id });
    expect((await api.closeRun(org, unknown!.id, failed)).run.state).toBe('FAILED');
  });

  it('takes a message once per key, and only where the agent can be asked', async () => {
    const [running, waiting] = ['RUNNING', 'WAITING_INPUT'].map(
      (state) => data.runs.find((run) => run.state === state)!.id,
    );
    const hello = { ...v1, message: 'Hola' };
    const { run } = await api.sendRunMessage(org, running!, hello, 'first-key');
    expect(run.commands[0]).toMatchObject({ kind: 'send_message', state: 'queued' });
    await api.sendRunMessage(org, running!, hello, 'first-key');
    const read = await api.getRun(org, running!);
    expect(read.run.commands.map(({ state }) => state)).toEqual(['succeeded', 'succeeded']);
    const other = api.sendRunMessage(org, running!, { ...v1, message: 'Otra' }, 'first-key');
    expect(await code(other)).toBe('idempotency_key_reused');
    expect(await code(api.cancelRun(org, waiting!, 'other-key'))).toBe('unsupported_capability');
    expect(await code(api.cancelRun(org, data.runs[0]!.id, 'third-key'))).toBe(
      'invalid_transition',
    );
  });

  it('keeps only the repository and the number of a link, and who reviewed', async () => {
    const [task] = data.tasks;
    const add = (url: string) =>
      api.createTaskReference(org, task!.id, { ...v1, kind: 'pull_request', url });
    const link = 'https://github.example/faro-norte/partes-marea/pull/7';
    const { references } = await add(`${link}/files?token=secret`);
    expect(references).toMatchObject([{ number: 7, url: link, reported: null }]);
    expect((await add(link)).references).toHaveLength(1);
    expect(await code(add('https://github.example/other/repo/pull/7'))).toBe(
      'repository_not_in_project',
    );
    const used = data.references[0]!.repositoryId;
    expect(await code(api.deleteRepository(org, DEMO_PROJECT_ID, used))).toBe('repository_in_use');

    const { columns } = await board();
    const of = (kind: string) => columns.find((column) => column.kind === kind)!.id;
    const reviewed = data.tasks.find(({ columnId }) => columnId === of('InReview'))!;
    expect((await api.getTaskReview(org, reviewed.id)).lastDecision).toBeNull();
    const columnId = of('InProgress');
    const last = data.tasks.filter((other) => other.columnId === columnId).at(-1)!;
    const move = { columnId, previousTaskId: last.id, nextTaskId: null };
    await api.moveTask(org, reviewed.id, { ...v1, expectedVersion: 1, ...move });
    expect((await api.getTaskReview(org, reviewed.id)).lastDecision).toMatchObject({
      decision: 'changes_requested',
    });
  });

  it('applies the change even when the answer is lost', async () => {
    api.scenario = 'lost';
    const { id } = data.tasks[0]!;
    const lost = api.updateTask(org, id, { ...v1, expectedVersion: 1, title: 'Perdida' });
    expect(await code(lost)).toBeInstanceOf(NoResponseError);
    expect((await api.getTask(org, id)).task).toMatchObject({ title: 'Perdida', version: 2 });
  });
});
