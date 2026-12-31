'use client';

import { useDraggable } from '@dnd-kit/core';
import type { AgentSession, Run, TaskCard, TaskPriority } from '@crewboard/protocol';
import {
  Avatar,
  cx,
  FlagIcon,
  GripIcon,
  HostIcon,
  IconButton,
  Menu,
  type MenuGroup,
  MoreIcon,
} from '@crewboard/ui';
import { memo } from 'react';
import { text } from '../../lib/text';
import { needsAttention, type StaleReason } from './sessions';
import { isRunStateOld } from '../../lib/runs';
import { SimulatedTag } from './task-agent';

function Priority({ level }: { level: TaskPriority }) {
  return (
    <span className="flex items-center gap-1.5 text-xs">
      <span className="shrink-0">
        <FlagIcon level={level} />
      </span>
      {text.priorityLabel(level)}
    </span>
  );
}

function Assignee({ name, known }: { name: string | null; known: boolean }) {
  const shown = name ?? text.card.nobody;
  return (
    <span className="flex items-center gap-2 text-xs">
      <Avatar name={known ? name : null} />
      <span className={cx('min-w-0 [overflow-wrap:anywhere]', !known && 'text-muted')}>
        <span className="sr-only">{name === null ? '' : text.card.assignee('')}</span>
        {shown}
      </span>
    </span>
  );
}

export interface CardAgent {
  session: AgentSession;
  /** Null: the state is the present one. */
  staleReason: StaleReason | null;
  /** How long ago the state was read, if it is not the present one. */
  observedAgo: string | null;
}

/** Apart from the state of the task, which is the column. */
function Agent({ session, staleReason, observedAgo }: CardAgent) {
  const { agentType, host, adapter } = session;
  return (
    <div
      role="group"
      aria-label={text.agent.label}
      data-agent=""
      className="mt-2.5 flex gap-2 border-t border-line pt-2.5 text-xs"
    >
      <span className="mt-px shrink-0">
        <HostIcon />
      </span>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p>{text.agent.at(agentType, host.label)}</p>
        <p className="mt-0.5">
          {staleReason ? <span className="text-muted">{text.agent.lastKnown} </span> : null}
          <span className={needsAttention(session) ? 'font-semibold text-alarm' : 'text-muted'}>
            {text.agent.state(session)}
          </span>{' '}
          {adapter.simulated ? <SimulatedTag /> : null}
        </p>
        {staleReason ? (
          <p className="text-muted">
            {text.agent.lastKnownWhy(staleReason)}, {observedAgo}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** The one that has not ended. Apart from the agent: it may be uncertain, or not have one yet. */
function ActiveRun({ run, lost }: { run: Run; lost: boolean }) {
  const { state, adapter, host } = run;
  const attention = state === 'UNKNOWN' || state === 'WAITING_INPUT';
  return (
    <div
      role="group"
      aria-label={text.run.label}
      className="mt-2.5 border-t border-line pt-2.5 text-xs"
    >
      <p className="[overflow-wrap:anywhere]">
        <span className="text-muted">
          {text.run.label}. {lost || isRunStateOld(run) ? `${text.agent.lastKnown} ` : null}
        </span>
        <span className={cx('font-semibold', attention && 'text-alarm')}>
          {text.run.state(state)}
        </span>{' '}
        {adapter.simulated ? <SimulatedTag /> : null}
      </p>
      <p className="truncate text-muted" title={host.label}>
        {host.label}
      </p>
    </div>
  );
}

// Relative: it holds the texts for screen readers, which would otherwise widen the page.
const SURFACE = 'relative rounded-md border bg-surface px-2.5 pt-3 pb-1';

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
  /** How long ago it changed. A text, so that a new minute only draws the cards it affects. */
  updatedAgo: string;
  /** False if `assigneeName` is a text that says why there is no name. */
  assigneeKnown: boolean;
  saving: boolean;
  uncertain: boolean;
  readOnly: boolean;
  dragging: boolean;
  /** Undefined: none is linked, or it is not known. The board says which. */
  session: AgentSession | undefined;
  staleReason: StaleReason | null;
  observedAgo: string | null;
  /** Undefined: none without a final state, or it is not known. The board says which. */
  run: Run | undefined;
  /** The runs could not be refreshed. */
  runsLost: boolean;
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
        'group mb-2.5 select-none [-webkit-touch-callout:none]',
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
  updatedAgo,
  saving,
  uncertain,
  readOnly,
  session,
  staleReason,
  observedAgo,
  run,
  runsLost,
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
        className="block w-full text-left leading-snug font-semibold [overflow-wrap:anywhere] underline-offset-2 hover:underline"
      >
        {task.title}
      </button>
      {uncertain ? (
        <p className="mt-1.5 text-xs text-alarm">
          <strong className="font-semibold">{text.card.uncertain}.</strong>{' '}
          {text.card.uncertainDetail}
        </p>
      ) : null}
      <div className="mt-3 grid gap-2">
        <Priority level={task.priority} />
        <Assignee name={assigneeName} known={assigneeKnown} />
      </div>
      {session ? (
        <Agent session={session} staleReason={staleReason} observedAgo={observedAgo} />
      ) : null}
      {run ? <ActiveRun run={run} lost={runsLost} /> : null}
      <div className="mt-1 flex min-h-7 items-center text-xs text-muted">
        <span className="min-w-0 flex-1">
          {saving ? (
            text.card.saving
          ) : (
            <time dateTime={task.updatedAt}>
              <span className="sr-only">{text.card.updated} </span>
              {updatedAgo}
            </time>
          )}
        </span>
        {readOnly ? null : (
          <IconButton
            ref={gripRef}
            data-control="grip"
            aria-label={text.card.drag(task.title)}
            aria-describedby={gripHelpId}
            aria-disabled={saving || uncertain || undefined}
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden"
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
        'rotate-1 cursor-grabbing border-accent pb-3 shadow-[0_12px_28px_rgb(0_0_0/0.7)]',
      )}
    >
      <p className="leading-snug font-semibold [overflow-wrap:anywhere]">{task.title}</p>
      <div className="mt-3 grid gap-2">
        <Priority level={task.priority} />
        <Assignee name={assigneeName} known={assigneeKnown} />
      </div>
    </div>
  );
}
