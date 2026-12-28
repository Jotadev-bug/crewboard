export type CardControl = 'open' | 'grip' | 'menu';

const find = (taskId: string, control: CardControl) =>
  document.querySelector<HTMLElement>(
    `[data-card="${CSS.escape(taskId)}"] [data-control="${control}"]`,
  );

/** After the next paint, because the card may be about to appear in another column. */
export function focusCard(taskId: string, control: CardControl) {
  requestAnimationFrame(() => find(taskId, control)?.focus());
}

/**
 * A card that changes column is another element, so the browser forgets the focus. Returns it unless
 * the person has already gone elsewhere. False when there is nothing left to follow.
 */
export function restoreCardFocus(taskId: string, control: CardControl): boolean {
  const target = find(taskId, control);
  const active = document.activeElement;
  if (active !== null && active !== document.body) return active === target;
  target?.focus();
  return true;
}
