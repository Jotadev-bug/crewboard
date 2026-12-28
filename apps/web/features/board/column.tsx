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
      className="flex min-h-0 w-[82vw] max-w-72 shrink-0 snap-start flex-col sm:w-60 sm:max-w-80 sm:grow"
    >
      <header className="relative px-2 pt-6 pb-2">
        {/* The route: every state is a stop, and holding a card shows the ones it can go to. */}
        <span aria-hidden="true" className="absolute inset-x-0 top-3 h-0.5 bg-edge" />
        <span
          aria-hidden="true"
          className={cx(
            'absolute top-[7px] left-2 size-3 rounded-full border-2 transition-colors in-data-stale:grayscale',
            reach?.allowed
              ? 'border-ink bg-signal ring-4 ring-signal/40'
              : reach
                ? 'border-edge bg-ground'
                : needsPerson
                  ? 'border-alarm bg-alarm'
                  : column.kind === 'Done'
                    ? 'border-petrol bg-petrol'
                    : 'border-petrol bg-ground',
          )}
        />
        <h2 id={headingId} className="flex items-baseline gap-2 text-sm font-semibold">
          <span className="truncate" title={column.name}>
            {column.name}
          </span>
          <span className="font-normal text-muted tabular-nums">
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
          'min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-1.5 pt-2 pb-6',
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
