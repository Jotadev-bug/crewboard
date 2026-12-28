import { cx } from './cx.js';

/** First letter of the first and last word. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const ends = words.length > 1 ? [words[0], words.at(-1)] : [words[0]];
  return ends
    .map((word) => [...(word ?? '')][0] ?? '')
    .join('')
    .toUpperCase();
}

/** Decorative: the name is always written next to it. Without a name, an empty seat. */
export function Avatar({ name }: { name: string | null }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-grid size-5 shrink-0 place-items-center rounded-full text-[0.625rem] leading-none font-semibold',
        name === null ? 'border border-dashed border-edge' : 'bg-petrol text-white',
      )}
    >
      {name === null ? null : initials(name)}
    </span>
  );
}
