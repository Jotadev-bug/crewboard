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
export function Avatar({ name, large = false }: { name: string | null; large?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'inline-grid shrink-0 place-items-center rounded-full leading-none font-semibold',
        large ? 'size-9 text-sm' : 'size-6 text-[0.6875rem]',
        name === null ? 'border border-dashed border-edge' : 'bg-[#5b5b63] text-ink',
      )}
    >
      {name === null ? null : initials(name)}
    </span>
  );
}
