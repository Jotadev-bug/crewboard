'use client';

import { useDraggable } from '@dnd-kit/core';
import type { TaskCard, TaskPriority } from '@crewboard/protocol';
import {
  Avatar,
  cx,
  FlagIcon,
  GripIcon,
  IconButton,
  Menu,
  type MenuGroup,
  MoreIcon,
} from '@crewboard/ui';
import { memo } from 'react';
import { text } from '../../lib/text';

interface CardFaceProps {
  priority: TaskPriority;
  name: string | null;
  known: boolean;
}

function CardFace({ priority, name, known }: CardFaceProps) {
  const shown = name ?? text.card.nobody;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3 text-xs text-muted">
      <span className="inline-flex shrink-0 items-center gap-1">
        <FlagIcon level={priority} />
        <span aria-hidden="true">{text.priority(priority)}</span>
        <span className="sr-only">{text.priorityLabel(priority)}</span>
      </span>
      <span className="inline-flex min-w-0 items-center gap-1.5" title={shown}>
        <Avatar name={known ? name : null} />
        <span className="truncate">
          <span className="sr-only">{name === null ? '' : text.card.assignee('')}</span>
          {shown}
        </span>
      </span>
    </span>
  );
}

const SURFACE = 'rounded-sm border bg-white px-2.5 pt-2 pb-1';

/** The same object in every render, so that a board with many cards only draws the ones that change. */
export interface CardHandlers {
  menu: (taskId: string) => MenuGroup[];
  open: (taskId: string) => void;
  menuClosed: (taskId: string) => void;
}

export interface CardProps {
  task: TaskCard;
  /** Null: nobody. */
  assigneeName: string | null;
  /** False if `assigneeName` is a text that says why there is no name. */
  assigneeKnown: boolean;
  saving: boolean;
  uncertain: boolean;
  readOnly: boolean;
  dragging: boolean;
  handlers: CardHandlers;
}

/** Subscribed to the drag, so it is drawn on each of its changes: the content is apart. */
export const Card = memo(function Card(props: CardProps) {
  const { task, saving, uncertain, readOnly, dragging } = props;
  const { setNodeRef, setActivatorNodeRef, listeners, attributes } = useDraggable({
    id: task.id,
    disabled: readOnly || saving || uncertain,
  });
  return (
    <li
      ref={setNodeRef}
      data-card={task.id}
      {...listeners}
      aria-busy={saving || undefined}
      className={cx(
        SURFACE,
        'group mb-1.5 select-none [-webkit-touch-callout:none]',
        uncertain ? 'border-alarm' : 'border-line hover:border-edge in-data-stale:grayscale',
        saving && 'border-dashed border-edge',
        dragging && 'opacity-40',
      )}
    >
      <CardContent
        {...props}
        gripRef={setActivatorNodeRef}
        gripHelpId={attributes['aria-describedby']}
      />
    </li>
  );
});

interface CardContentProps extends CardProps {
  gripRef: (element: HTMLElement | null) => void;
  gripHelpId: string;
}

const CardContent = memo(function CardContent({
  task,
  assigneeName,
  assigneeKnown,
  saving,
  uncertain,
  readOnly,
  handlers,
  gripRef,
  gripHelpId,
}: CardContentProps) {
  return (
    <>
      <button
        type="button"
        data-control="open"
        onClick={() => handlers.open(task.id)}
        className="block w-full text-left font-medium [overflow-wrap:anywhere] underline-offset-2 hover:underline"
      >
        {task.title}
      </button>
      {uncertain ? (
        <p className="mt-1 text-xs text-alarm">
          <strong className="font-semibold">{text.card.uncertain}.</strong>{' '}
          {text.card.uncertainDetail}
        </p>
      ) : null}
      <div className="relative mt-1.5 flex min-h-6 items-center">
        <CardFace priority={task.priority} name={assigneeName} known={assigneeKnown} />
        {saving ? <span className="px-1 text-xs text-muted">{text.card.saving}</span> : null}
        {readOnly ? null : (
          <IconButton
            ref={gripRef}
            data-control="grip"
            aria-label={text.card.drag(task.title)}
            aria-describedby={gripHelpId}
            aria-disabled={saving || uncertain || undefined}
            className="absolute right-6 bg-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden"
          >
            <GripIcon />
          </IconButton>
        )}
        <Menu
          groups={() => handlers.menu(task.id)}
          onCloseFocus={() => handlers.menuClosed(task.id)}
          trigger={
            <IconButton
              data-control="menu"
              aria-label={text.card.actions(task.title)}
              className="pointer-coarse:size-8"
            >
              <MoreIcon />
            </IconButton>
          }
        />
      </div>
    </>
  );
});

/** What follows the pointer. */
export function CardGhost({
  task,
  assigneeName,
  assigneeKnown,
}: Pick<CardProps, 'task' | 'assigneeName' | 'assigneeKnown'>) {
  return (
    <div
      aria-hidden="true"
      className={cx(
        SURFACE,
        'rotate-1 cursor-grabbing border-petrol shadow-[0_8px_18px_-8px_rgb(20_39_44/0.6)]',
      )}
    >
      <p className="font-medium [overflow-wrap:anywhere]">{task.title}</p>
      <div className="mt-1.5 flex min-h-6 items-center">
        <CardFace priority={task.priority} name={assigneeName} known={assigneeKnown} />
      </div>
    </div>
  );
}
