import { describe, expect, it } from 'vitest';
import { placeAt, SPACING } from './position.js';

const cards = (...positions: number[]) =>
  positions.map((position, i) => ({ id: String.fromCharCode(97 + i), position }));

describe('placeAt', () => {
  it('leaves room at both ends and goes in the middle of two cards', () => {
    expect(placeAt([], 0)).toEqual({ position: SPACING, moved: [] });
    const three = cards(1024, 2048, 2051);
    expect(placeAt(three, 0)).toEqual({ position: 0, moved: [] });
    expect(placeAt(three, 1)).toEqual({ position: 1536, moved: [] });
    expect(placeAt(three, 2)).toEqual({ position: 2049, moved: [] });
    expect(placeAt(three, 3)).toEqual({ position: 3075, moved: [] });
    expect(placeAt(cards(-3, 0), 1)).toEqual({ position: -2, moved: [] });
  });

  it.each([
    ['there is no integer between them', cards(7, 8, 9)],
    ['they share the position', cards(7, 7, 9)],
  ])('spreads the column when %s', (_, column) => {
    expect(placeAt(column, 1)).toEqual({
      position: 2048,
      moved: [
        { id: 'a', position: 1024 },
        { id: 'b', position: 3072 },
        { id: 'c', position: 4096 },
      ],
    });
  });

  it('spreads the column instead of leaving the range of a PostgreSQL integer', () => {
    expect(placeAt(cards(0, 2 ** 31 - 1000), 2)).toEqual({
      position: 3072,
      moved: [
        { id: 'a', position: 1024 },
        { id: 'b', position: 2048 },
      ],
    });
    expect(placeAt(cards(1000 - 2 ** 31), 0)).toEqual({
      position: 1024,
      moved: [{ id: 'a', position: 2048 }],
    });
  });
});
