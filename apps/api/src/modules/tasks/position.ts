/** Room left between two cards, so that most moves only write the card that moves (§6.4). */
export const SPACING = 1024;

// Range of `tasks.position`, a PostgreSQL integer.
const MAX_POSITION = 2 ** 31 - 1;
const MIN_POSITION = -(2 ** 31);

export interface Placed {
  id: string;
  position: number;
}

export interface Place {
  position: number;
  /** Cards that also need another position. Their order does not change. */
  moved: Placed[];
}

/** Null when there is no free integer. */
function between(previous: number | undefined, next: number | undefined): number | null {
  if (previous === undefined && next === undefined) return SPACING;
  if (next === undefined) {
    const position = (previous ?? 0) + SPACING;
    return position <= MAX_POSITION ? position : null;
  }
  if (previous === undefined) {
    const position = next - SPACING;
    return position >= MIN_POSITION ? position : null;
  }
  const position = previous + Math.floor((next - previous) / 2);
  return position > previous ? position : null;
}

/** Where a card goes to be the number `index` of a column, given the others in order. */
export function placeAt(others: readonly Placed[], index: number): Place {
  const position = between(others[index - 1]?.position, others[index]?.position);
  if (position !== null) return { position, moved: [] };
  return {
    position: (index + 1) * SPACING,
    moved: others.map(({ id }, i) => ({ id, position: (i < index ? i + 1 : i + 2) * SPACING })),
  };
}
