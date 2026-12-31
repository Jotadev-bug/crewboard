import type {
  BoardColumn,
  BoardSnapshot,
  Project,
  ProjectResponse,
  Task,
  TaskResponse,
  TaskState,
} from '@crewboard/protocol';
import { vi } from 'vitest';
import { sqlErrorOf } from '../../src/database.js';
import { type Browser, type Harness, type Reply, rowsOf } from './harness.js';

// Shared by the tests of projects, tasks and comments.

export const codeOf = (reply: Reply<unknown>) => reply.body.error?.code;
export const outcomeOf = (reply: Reply<unknown>) => [reply.status, codeOf(reply)];

export interface Team {
  orgId: string;
  /** Prefix of every route of the organization. */
  base: string;
  owner: Browser;
  admin: Browser;
  member: Browser;
  viewer: Browser;
}

/** One person per role in a new organization. */
export async function createTeam(h: Harness): Promise<Team> {
  const [owner, admin, member, viewer] = await Promise.all([
    h.register('Olga'),
    h.register('Adela'),
    h.register('Mateo'),
    h.register('Vera'),
  ]);
  const orgId = await h.createOrg({ owner, admin, member, viewer });
  return { orgId, base: `/organizations/${orgId}`, owner, admin, member, viewer };
}

export interface Board {
  project: Project;
  columns: BoardColumn[];
  path: string;
  /** Id of the first column of a state. */
  column: (kind: TaskState) => string;
}

export function expectOk<T>(reply: Reply<T>): Reply<T>['body'] {
  if (reply.status >= 300) throw new Error(`${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
}

export async function createBoard(team: Team, name = 'Project'): Promise<Board> {
  const reply = await team.admin.post<ProjectResponse>(`${team.base}/projects`, { name });
  const { project, columns } = expectOk(reply);
  return {
    project,
    columns,
    path: `${team.base}/projects/${project.id}`,
    column(kind) {
      const found = columns.find((column) => column.kind === kind);
      if (!found) throw new Error(`No column for ${kind}`);
      return found.id;
    },
  };
}

export async function createTask(team: Team, board: Board, input: object = {}): Promise<Task> {
  const body = { title: 'Task', ...input };
  return expectOk(await team.member.post<TaskResponse>(`${board.path}/tasks`, body)).task;
}

/** Without the API, which only creates in `Todo` and limits the requests per person. */
export async function seedTasks(
  h: Harness,
  team: Team,
  board: Board,
  columnId: string,
  total: number,
  { gap = 1024, archived = false, title = 'Seeded' } = {},
): Promise<string[]> {
  const rows = await rowsOf<{ id: string }>(
    h.pool,
    `insert into tasks (org_id, project_id, column_id, title, position, archived_at)
     select $1, $2, $3, $4, i * $5::int, case when $6 then now() end
       from generate_series(1, $7::int) i returning id`,
    [team.orgId, board.project.id, columnId, title, gap, archived, total],
  );
  return rows.map(({ id }) => id);
}

export const readBoard = async (team: Team, board: Board) =>
  expectOk(await team.viewer.get<BoardSnapshot>(`${board.path}/board`));

/** Ids of the cards of a column, in order. */
export const cardsOf = async (team: Team, board: Board, columnId: string) =>
  (await readBoard(team, board)).tasks.filter((t) => t.columnId === columnId).map(({ id }) => id);

export const readTask = async (team: Team, taskId: string) =>
  expectOk(await team.viewer.get<TaskResponse>(`${team.base}/tasks/${taskId}`)).task;

/** Everything stored that belongs to an organization and that these routes can change. */
export async function contentsOf(h: Harness, orgId: string) {
  const contents: Record<string, unknown[]> = {};
  for (const table of [
    'projects',
    'board_columns',
    'tasks',
    'task_comments',
    'repositories',
    'review_refs',
    'events',
  ]) {
    contents[table] = await rowsOf(h.pool, `select * from ${table} where org_id = $1 order by id`, [
      orgId,
    ]);
  }
  return contents;
}

/** Until that many statements of this database are waiting for a lock. */
export async function waitForLocks(h: Harness, total: number): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    const waiting = await rowsOf(
      h.pool,
      `select 1 from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database()`,
    );
    if (waiting.length >= total) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Nothing is waiting');
}

/** The API repeats a transaction after a deadlock and says nothing, so the answers do not show it. */
export function countDeadlocks(h: Harness): () => Promise<number> {
  const spy = vi.spyOn(h.app.database.db, 'transaction');
  return async () => {
    const results = await Promise.allSettled(spy.mock.results.map(({ value }) => value));
    spy.mockRestore();
    if (results.length === 0) throw new Error('No transaction has been seen');
    return results.filter((r) => r.status === 'rejected' && sqlErrorOf(r.reason)?.code === '40P01')
      .length;
  };
}

/**
 * Runs `work` while another connection has done `statement` and not confirmed it. Return inside a
 * list whatever has to wait for it: awaiting it there would never end.
 */
export async function whileHolding<T>(
  h: Harness,
  statement: string,
  values: unknown[],
  work: () => Promise<T>,
): Promise<T> {
  const client = await h.pool.connect();
  try {
    await client.query('begin');
    await client.query(statement, values);
    return await work();
  } finally {
    // Also when the test fails: otherwise the pool would never close and the database would stay.
    await client.query('commit');
    client.release();
  }
}
