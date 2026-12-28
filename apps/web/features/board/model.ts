import {
  type BoardColumn,
  type BoardSnapshot,
  canTransitionTask,
  type Task,
  type TaskCard,
  TaskCardSchema,
  TASK_PRIORITIES,
  TASK_STATES,
  type TaskPriority,
  type TaskState,
} from '@crewboard/protocol';

// Order and filters of the board, without React.

/** Where a card ends up. The neighbours refer to the whole column, also what a filter hides. */
export interface Move {
  taskId: string;
  columnId: string;
  previousTaskId: string | null;
  nextTaskId: string | null;
}

/** `board.tasks` comes sorted within each column. */
export function groupByColumn(
  columns: readonly BoardColumn[],
  tasks: readonly TaskCard[],
): Map<string, TaskCard[]> {
  const groups = new Map<string, TaskCard[]>(columns.map(({ id }) => [id, []]));
  for (const task of tasks) groups.get(task.columnId)?.push(task);
  return groups;
}

/**
 * Only to draw a change before the API confirms it. Applying it twice changes nothing. If the
 * neighbours are gone, the card goes last: the reload that follows puts it where it belongs.
 */
export function applyMove(tasks: readonly TaskCard[], move: Move): TaskCard[] {
  const moved = tasks.find(({ id }) => id === move.taskId);
  if (!moved) return [...tasks];
  const rest = tasks.filter(({ id }) => id !== move.taskId);
  const before = rest.findIndex(({ id }) => id === move.previousTaskId);
  const after = rest.findIndex(({ id }) => id === move.nextTaskId);
  const index = before >= 0 ? before + 1 : after >= 0 ? after : rest.length;
  return rest.toSpliced(index, 0, { ...moved, columnId: move.columnId });
}

/**
 * `index` counts the visible cards of the destination without the moved one. Hidden cards stay next
 * to the visible one above them, so a filtered move never jumps over more than what is seen.
 */
export function moveToIndex(
  taskId: string,
  columnId: string,
  column: readonly TaskCard[],
  visible: readonly TaskCard[],
  index: number,
): Move {
  const others = column.filter(({ id }) => id !== taskId);
  const shown = visible.filter(({ id }) => id !== taskId);
  const above = shown[index - 1];
  const below = shown[index];
  const at = above
    ? others.findIndex(({ id }) => id === above.id) + 1
    : below
      ? others.findIndex(({ id }) => id === below.id)
      : others.length;
  return {
    taskId,
    columnId,
    previousTaskId: others[at - 1]?.id ?? null,
    nextTaskId: others[at]?.id ?? null,
  };
}

/** True when the card is already there, so there is nothing to send. */
export function isInPlace(tasks: readonly TaskCard[], move: Move): boolean {
  const current = tasks.find(({ id }) => id === move.taskId);
  if (!current || current.columnId !== move.columnId) return false;
  const column = tasks.filter(({ columnId }) => columnId === move.columnId);
  const at = column.indexOf(current);
  return (
    (column[at - 1]?.id ?? null) === move.previousTaskId &&
    (column[at + 1]?.id ?? null) === move.nextTaskId
  );
}

/** Same rule as the API, to explain it beforehand. The API decides. */
export const canReach = (from: TaskState, to: TaskState): boolean =>
  from === to || canTransitionTask(from, to);

/** Puts the answer of a change in the board without waiting for the reload. */
export function withTask(board: BoardSnapshot, task: Task): BoardSnapshot {
  if (task.projectId !== board.project.id) return board;
  const card = TaskCardSchema.parse(task);
  return {
    ...board,
    tasks: board.tasks.some(({ id }) => id === card.id)
      ? board.tasks.map((current) => (current.id === card.id ? card : current))
      : [...board.tasks, card],
  };
}

// --- Filters ---

export interface Filters {
  search: string;
  /** User id, `none` for tasks without assignee, or null for any. */
  assignee: string | null;
  priority: TaskPriority | null;
  state: TaskState | null;
}

export const NOBODY = 'none';
export const NO_FILTERS: Filters = { search: '', assignee: null, priority: null, state: null };

const oneOf = <T extends string>(values: readonly T[], value: string | null): T | null =>
  values.find((candidate) => candidate === value) ?? null;

/** From the address, which anyone can write: what is not understood is ignored. */
export function parseFilters(params: Pick<URLSearchParams, 'get'>): Filters {
  return {
    search: params.get('q') ?? '',
    assignee: params.get('assignee') || null,
    priority: oneOf(TASK_PRIORITIES, params.get('priority')),
    state: oneOf(TASK_STATES, params.get('state')),
  };
}

/** Keeps the parameters that are not filters. */
export function writeFilters(current: string, filters: Filters): string {
  const params = new URLSearchParams(current);
  const values = {
    q: filters.search,
    assignee: filters.assignee,
    priority: filters.priority,
    state: filters.state,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params.toString();
}

export const countFilters = (filters: Filters): number =>
  [filters.search.trim(), filters.assignee, filters.priority, filters.state].filter(Boolean).length;

/** So that "revision" finds "Revisión". */
const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** The state is not checked here: it belongs to the column. */
export function matcher(filters: Filters): (task: TaskCard) => boolean {
  const words = fold(filters.search).split(/\s+/).filter(Boolean);
  return (task) => {
    if (filters.priority && task.priority !== filters.priority) return false;
    if (filters.assignee && (task.assigneeUserId ?? NOBODY) !== filters.assignee) return false;
    if (words.length === 0) return true;
    const title = fold(task.title);
    return words.every((word) => title.includes(word));
  };
}
