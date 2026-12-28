import type { TaskCard } from '@crewboard/protocol';
import { describe, expect, it } from 'vitest';
import {
  applyMove,
  canReach,
  countFilters,
  groupByColumn,
  isInPlace,
  matcher,
  moveToIndex,
  NO_FILTERS,
  parseFilters,
  writeFilters,
} from './model';

const card = (id: string, columnId = 'x', rest: Partial<TaskCard> = {}): TaskCard => ({
  id,
  columnId,
  title: id,
  priority: 'medium',
  assigneeUserId: null,
  version: 1,
  updatedAt: '2026-12-28T10:00:00.000Z',
  ...rest,
});
const ids = (tasks: readonly TaskCard[] | undefined) => (tasks ?? []).map(({ id }) => id).join('');

describe('moving cards', () => {
  const [a, b, c, d] = [card('a'), card('b'), card('c'), card('d')];
  const column = [a, b, c, d];

  it.each([
    ['first', 0, null, 'a'],
    ['between two', 2, 'b', 'c'],
    ['last', 4, 'd', null],
  ])('names the neighbours when it goes %s', (_name, index, previousTaskId, nextTaskId) => {
    expect(moveToIndex('z', 'x', column, column, index)).toEqual({
      taskId: 'z',
      columnId: 'x',
      previousTaskId,
      nextTaskId,
    });
  });

  it('does not count the moved card in its own column', () => {
    expect(moveToIndex('b', 'x', column, column, 2)).toMatchObject({
      previousTaskId: 'c',
      nextTaskId: 'd',
    });
  });

  it('uses the whole column when a filter hides cards', () => {
    // Only a and d are seen; b and c are between them.
    expect(moveToIndex('z', 'x', column, [a, d], 1)).toMatchObject({
      previousTaskId: 'a',
      nextTaskId: 'b',
    });
    expect(moveToIndex('z', 'x', column, [d], 0)).toMatchObject({
      previousTaskId: 'c',
      nextTaskId: 'd',
    });
    expect(moveToIndex('z', 'x', column, [], 0)).toMatchObject({
      previousTaskId: 'd',
      nextTaskId: null,
    });
  });

  it('sends two nulls for an empty column', () => {
    expect(moveToIndex('z', 'y', [], [], 0)).toMatchObject({
      previousTaskId: null,
      nextTaskId: null,
    });
  });

  it('draws the move, and drawing it again changes nothing', () => {
    const move = moveToIndex('z', 'x', column, column, 2);
    const once = applyMove([...column, card('z', 'y')], move);
    expect(ids(groupByColumn([{ id: 'x', name: 'X', kind: 'Todo' }], once).get('x'))).toBe('abzcd');
    expect(applyMove(once, move)).toEqual(once);
  });

  it('puts the card last if its neighbours are gone, and ignores a card that is gone', () => {
    const move = { taskId: 'a', columnId: 'x', previousTaskId: 'gone', nextTaskId: 'gone2' };
    expect(ids(applyMove(column, move))).toBe('bcda');
    expect(ids(applyMove(column, { ...move, taskId: 'gone3' }))).toBe('abcd');
  });

  it('knows when there is nothing to send', () => {
    expect(isInPlace(column, moveToIndex('b', 'x', column, column, 1))).toBe(true);
    expect(isInPlace(column, moveToIndex('b', 'x', column, column, 0))).toBe(false);
    expect(isInPlace(column, moveToIndex('b', 'y', [], [], 0))).toBe(false);
  });

  it('allows another column of the same state and the transitions of the protocol', () => {
    expect(canReach('Todo', 'Todo')).toBe(true);
    expect(canReach('Todo', 'Ready')).toBe(true);
    expect(canReach('Todo', 'Done')).toBe(false);
  });
});

describe('filters', () => {
  const tasks = [
    card('1', 'x', { title: 'Revisión del muelle', priority: 'high', assigneeUserId: 'u1' }),
    card('2', 'x', { title: 'Pintar el muelle' }),
  ];
  const found = (filters: object) => ids(tasks.filter(matcher({ ...NO_FILTERS, ...filters })));

  it('looks for every word, without accents or case', () => {
    expect(found({ search: 'MUELLE revision' })).toBe('1');
    expect(found({ search: '  ' })).toBe('12');
  });

  it('combines assignee and priority', () => {
    expect(found({ assignee: 'none' })).toBe('2');
    expect(found({ assignee: 'u1', priority: 'high' })).toBe('1');
    expect(found({ assignee: 'u1', priority: 'low' })).toBe('');
  });

  it('survives a round trip through the address and keeps other parameters', () => {
    const filters = { search: 'a&b', assignee: 'u1', priority: 'high', state: 'Done' } as const;
    const query = writeFilters('other=1&q=old', filters);
    expect(parseFilters(new URLSearchParams(query))).toEqual(filters);
    expect(writeFilters(query, NO_FILTERS)).toBe('other=1');
    expect(countFilters(filters)).toBe(4);
  });

  it('ignores values it does not know', () => {
    expect(parseFilters(new URLSearchParams('priority=max&state=toString'))).toEqual(NO_FILTERS);
  });
});
