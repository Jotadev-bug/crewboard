'use client';

import { useDroppable } from '@dnd-kit/core';
import type { BoardColumn } from '@crewboard/protocol';
import { cx } from '@crewboard/ui';
import { Fragment, type ReactNode, useEffect, useId, useRef } from 'react';
import { text } from '../../lib/text';

export interface ColumnProps {
  column: BoardColumn;
  /** One per visible card, in order. */
  cards: { id: string; element: ReactNode }[];
  /** Cards of the column, also the ones a filter hides. */
  total: number;
  /** While a card is held: whether it can come here. */
  reach: { allowed: boolean } | null;
  /** Why the card held right above cannot be dropped here. */
  refusal: string | null;
  /** Where the held card would go, not counting it. */
  dropIndex: number | null;
  draggedId: string | null;
  followDrop: boolean;
}

export function Column({
  column,
  cards,
  total,
  reach,
  refusal,
  dropIndex,
  draggedId,
  followDrop,
}: ColumnProps) {
  const { setNodeRef } = useDroppable({ id: column.id });
  const headingId = useId();
  const others = cards.filter(({ id }) => id !== draggedId);
  const dropBefore = dropIndex === null ? undefined : others[dropIndex]?.id;
  const needsPerson = total > 0 && (column.kind === 'NeedsInput' || column.kind === 'Blocked');
  const line = <DropLine follow={followDrop} />;
  return (
    <section
      aria-labelledby={headingId}
      className={cx(
        'relative flex min-h-0 w-[82vw] max-w-72 shrink-0 snap-start flex-col rounded-md border bg-surface/50 transition-colors sm:w-39 sm:max-w-80 sm:grow',
        reach?.allowed ? 'border-signal' : 'border-line',
      )}
    >
      <header className="relative px-3.5 pt-3.5 pb-2.5">
        <h2
          id={headingId}
          className="text-base leading-snug font-semibold [overflow-wrap:anywhere] in-data-stale:grayscale"
        >
          {column.name}{' '}
          <span
            className={cx(
              'ml-1 font-normal tabular-nums',
              needsPerson ? 'text-alarm' : 'text-muted',
            )}
          >
            <span aria-hidden="true">
              {cards.length === total ? total : `${cards.length}/${total}`}
            </span>
            <span className="sr-only">{text.filters.count(cards.length, total)}</span>
          </span>
        </h2>
        {refusal ? (
          <p className="absolute inset-x-1.5 top-full z-10 rounded-sm border border-alarm bg-alarm-wash px-2 py-1.5 text-xs">
            {refusal}
          </p>
        ) : null}
      </header>
      <div
        className={cx(
          'min-h-0 flex-1 overflow-y-auto overscroll-y-contain rounded-b-md px-1 pt-1 pb-6',
          dropIndex !== null && 'bg-signal-wash',
          reach && !reach.allowed && 'opacity-45',
        )}
      >
        <ol ref={setNodeRef} className="min-h-full">
          {cards.map(({ id, element }) => (
            <Fragment key={id}>
              {id === dropBefore ? line : null}
              {element}
            </Fragment>
          ))}
          {dropIndex !== null && dropBefore === undefined ? line : null}
        </ol>
      </div>
    </section>
  );
}

/** Takes no height, so the cards stay still while choosing the place. */
function DropLine({ follow }: { follow: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (follow) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [follow]);
  return (
    <li ref={ref} aria-hidden="true" data-drop-line="" className="relative h-0 scroll-m-16">
      <span className="absolute inset-x-0 -top-[5px] h-1 rounded-full bg-ink ring-2 ring-signal" />
    </li>
  );
}
