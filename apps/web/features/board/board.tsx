'use client';

import { DndContext, type DragMoveEvent, DragOverlay } from '@dnd-kit/core';
import type { BoardSnapshot, Member, Organization, TaskCard } from '@crewboard/protocol';
import { Button, type MenuGroup, Notice, PlusIcon } from '@crewboard/ui';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { canManageProjects } from '../../lib/roles';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { type Arrow, detectSlot, type Slot, useBoardSensors } from './board-dnd';
import { Card, CardGhost, type CardHandlers } from './card';
import { Column } from './column';
import { FilterBar } from './filter-bar';
import { type CardControl, focusCard, restoreCardFocus } from './focus';
import {
  canReach,
  countFilters,
  type Filters,
  groupByColumn,
  matcher,
  moveToIndex,
  NO_FILTERS,
  parseFilters,
  writeFilters,
} from './model';
import { type BoardRuns, type BoardSessions, staleReason } from './sessions';
import { TaskReview } from '../reviews/task-review';
import { TaskRuns } from '../runs/task-runs';
import { linkClass } from '../shell/page';
import { TaskAgent } from './task-agent';
import { CreateTaskSheet, EditTaskSheet } from './task-sheet';
import { useBoardChanges } from './use-board-changes';
import { useNow } from './use-now';

export interface BoardProps {
  organization: Organization;
  board: BoardSnapshot;
  /** When the board was read. */
  loadedAt: number;
  members: readonly Member[] | undefined;
  membersFailed: boolean;
  sessions: BoardSessions;
  runs: BoardRuns;
  /** Where the search, the filters and the new task go, in the top bar. */
  tools: HTMLElement | null;
}

interface Drag {
  /** As the person saw it on picking it up. The board may bring a newer one meanwhile. */
  picked: TaskCard;
  /** Undefined until the person moves it: wherever it is. Null: over nothing. */
  slot: Slot | null | undefined;
  keyboard: boolean;
}

/** The moved card, whose focus the browser loses when it is drawn in another column. */
interface Following {
  taskId: string;
  control: CardControl;
  /** Null if nothing was sent; otherwise, the last load of the board before the answer. */
  since: number | null;
}

type OpenSheet = { taskId: string } | 'create' | null;

export function Board(props: BoardProps) {
  const { organization, board, loadedAt, members, membersFailed, sessions, runs, tools } = props;
  const changes = useBoardChanges(organization.id, board, loadedAt);
  const params = useSearchParams();
  const [filters, setFilters] = useState(() => parseFilters(params));
  const now = Math.max(useNow(30_000), loadedAt, sessions.loadedAt);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [spoken, setSpoken] = useState({ text: '', id: 0 });
  const [created, setCreated] = useState<{ id: string; title: string } | null>(null);
  const following = useRef<Following>(null);
  /** Filters written in the address that `params` may still have to go through. */
  const written = useRef(new Set<string>());

  const say = (message: string) => setSpoken(({ id }) => ({ text: message, id: id + 1 }));

  // The API decides. This only avoids offering what it is going to refuse.
  const readOnlyReason =
    board.project.archivedAt !== null
      ? text.board.readOnlyArchived
      : organization.role === 'viewer'
        ? text.board.readOnlyRole
        : null;
  const readOnly = readOnlyReason !== null;

  const { tasks } = changes;
  const all = groupByColumn(board.columns, tasks);
  const matches = matcher(filters);
  const columns = board.columns.filter(({ kind }) => !filters.state || kind === filters.state);
  const shown = new Map(columns.map(({ id }) => [id, (all.get(id) ?? []).filter(matches)]));
  const visibleCount = [...shown.values()].reduce((sum, cards) => sum + cards.length, 0);
  const columnOf = (id: string) => board.columns.find((column) => column.id === id);
  const taskOf = (id: string) => tasks.find((task) => task.id === id);

  const names = useMemo(
    () => new Map(members?.map(({ userId, displayName }) => [userId, displayName])),
    [members],
  );
  const assigneeOf = ({ assigneeUserId }: TaskCard) => {
    if (assigneeUserId === null) return { assigneeName: null, assigneeKnown: false };
    const name = names.get(assigneeUserId);
    if (name !== undefined) return { assigneeName: name, assigneeKnown: true };
    const loading = !members && !membersFailed;
    return {
      assigneeName: loading ? text.site.loading : text.card.unknownPerson,
      assigneeKnown: false,
    };
  };

  const agentOf = (taskId: string) => {
    const session = sessions.byTask?.get(taskId);
    const reason = session ? staleReason(session, sessions.lost) : null;
    return {
      session,
      staleReason: reason,
      observedAgo: session && reason ? text.agent.lastKnownAgo(session.observedAt, now) : null,
    };
  };

  const changeFilters = (next: Filters) => {
    setFilters(next);
    setCreated(null);
    written.current.add(writeFilters('', next));
    const query = writeFilters(window.location.search, next);
    window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
  };

  // The address also changes from outside: a link to this same project, or going back. `params` lags
  // behind what is typed, so our own steps are not news.
  const address = writeFilters('', parseFilters(params));
  useEffect(() => {
    if (address === writeFilters('', filters)) written.current.clear();
    else if (!written.current.has(address)) setFilters(parseFilters(params));
  }, [address]);

  // Until the board loads after the answer, which may draw the card elsewhere once more. Later, or
  // if the person goes somewhere else, taking the focus back would be stealing it.
  useLayoutEffect(() => {
    const target = following.current;
    if (!target) return;
    const kept = restoreCardFocus(target.taskId, target.control);
    if (kept && target.since !== null && changes.saving.has(target.taskId)) target.since = loadedAt;
    else if (!kept || target.since === null || loadedAt > target.since) following.current = null;
  });
  useEffect(() => {
    const stop = () => {
      following.current = null;
    };
    document.addEventListener('pointerdown', stop, true);
    return () => document.removeEventListener('pointerdown', stop, true);
  }, []);

  // --- Moving ---

  /** Visible cards of a column without the one that moves. */
  const othersIn = (columnId: string, taskId: string) =>
    (shown.get(columnId) ?? []).filter(({ id }) => id !== taskId);

  const slotOf = (task: TaskCard): Slot => ({
    columnId: task.columnId,
    index: Math.max((shown.get(task.columnId) ?? []).indexOf(task), 0),
  });

  const isAt = (task: TaskCard, { columnId, index }: Slot) => {
    const current = slotOf(task);
    return columnId === current.columnId && index === current.index;
  };

  const allows = (task: TaskCard, columnId: string) => {
    const from = columnOf(task.columnId);
    const to = columnOf(columnId);
    return from !== undefined && to !== undefined && canReach(from.kind, to.kind);
  };

  const place = (task: TaskCard, { columnId, index }: Slot) => {
    const total = othersIn(columnId, task.id).length + 1;
    return [columnOf(columnId)?.name ?? '', index + 1, total] as const;
  };

  const dragged = drag ? taskOf(drag.picked.id) : undefined;
  const draggedFrom = dragged && columnOf(dragged.columnId);
  const heldSlot = drag && dragged ? (drag.slot === undefined ? slotOf(dragged) : drag.slot) : null;

  const moveTo = (task: TaskCard, slot: Slot, control: CardControl) => {
    // Compared with what is seen: next to a hidden card, the same place has other neighbours.
    if (isAt(task, slot)) {
      following.current = { taskId: task.id, control, since: null };
      say(text.drag.unchanged(task.title));
      return;
    }
    const move = moveToIndex(
      task.id,
      slot.columnId,
      all.get(slot.columnId) ?? [],
      shown.get(slot.columnId) ?? [],
      slot.index,
    );
    following.current = { taskId: task.id, control, since: loadedAt };
    changes.move({ ...move, title: task.title, expectedVersion: task.version });
    say(text.drag.dropped(task.title, ...place(task, slot)));
  };

  const onArrow = (arrow: Arrow) => {
    const task = dragged;
    if (!drag || !task || !heldSlot) return;
    const { columnId, index } = heldSlot;
    let next: Slot | undefined;
    if (arrow === 'up' || arrow === 'down') {
      const last = othersIn(columnId, task.id).length;
      next = { columnId, index: Math.min(Math.max(index + (arrow === 'up' ? -1 : 1), 0), last) };
    } else {
      const from = columns.findIndex(({ id }) => id === columnId);
      const candidates =
        arrow === 'right' ? columns.slice(from + 1) : columns.slice(0, from).toReversed();
      const target = candidates.find(({ id }) => allows(task, id));
      if (target) {
        const last = othersIn(target.id, task.id).length;
        next = { columnId: target.id, index: Math.min(index, last) };
      }
    }
    if (!next || (next.columnId === columnId && next.index === index)) return;
    setDrag({ ...drag, slot: next });
    say(text.drag.over(...place(task, next)));
  };

  const followPointer = ({ collisions }: Pick<DragMoveEvent, 'collisions'>) => {
    if (!drag || drag.keyboard) return;
    const slot = (collisions?.[0]?.data as { slot: Slot } | undefined)?.slot ?? null;
    if (slot?.columnId === heldSlot?.columnId && slot?.index === heldSlot?.index) return;
    setDrag({ ...drag, slot });
  };

  const drop = () => {
    setDrag(null);
    if (!drag) return;
    const { picked } = drag;
    const task = dragged;
    if (!task) {
      changes.refuseMove(picked.title, text.error.byCode('not_found'));
    } else if (!heldSlot) {
      say(text.drag.cancelled(task.title));
    } else if (
      !isAt(task, heldSlot) &&
      (task.version !== picked.version || task.columnId !== picked.columnId)
    ) {
      // Sending the version of now would hide from the person that someone else got in between.
      changes.refuseMove(picked.title, text.change.changedWhileMoving);
    } else if (!allows(task, heldSlot.columnId)) {
      const [from, to] = [columnOf(task.columnId), columnOf(heldSlot.columnId)];
      if (from && to) say(text.board.cannotReach(from.name, to.name));
    } else {
      moveTo(task, heldSlot, 'grip');
    }
  };

  const sensors = useBoardSensors(onArrow);

  const menuOf = (task: TaskCard): MenuGroup[] => {
    const open = {
      label: readOnly ? text.menu.view : text.menu.edit,
      onSelect: () => setSheet({ taskId: task.id }),
    };
    if (readOnly) return [{ items: [open] }];
    const { columnId, index } = slotOf(task);
    const last = othersIn(columnId, task.id).length;
    const busy = changes.saving.has(task.id)
      ? text.card.saving
      : changes.isUncertain(task.id)
        ? text.card.uncertain
        : undefined;
    const go = (label: string, target: number, blocked: boolean) => ({
      label,
      unavailable: busy ?? blocked,
      onSelect: () => moveTo(task, { columnId, index: target }, 'menu'),
    });
    const first = index === 0;
    const end = index >= last;
    const elsewhere = board.columns.filter(({ id }) => id !== columnId);
    const reachable = elsewhere.filter(({ id }) => allows(task, id));
    const unreachable = elsewhere.filter(({ id }) => !allows(task, id));
    return [
      { items: [open] },
      {
        label: text.menu.order,
        items: [
          go(text.menu.first, 0, first),
          go(text.menu.up, index - 1, first),
          go(text.menu.down, index + 1, end),
          go(text.menu.last, last, end),
        ],
      },
      {
        label: text.menu.moveTo,
        items: reachable.map((column) => ({
          label: column.name,
          unavailable: busy,
          onSelect: () =>
            moveTo(
              task,
              { columnId: column.id, index: othersIn(column.id, task.id).length },
              'menu',
            ),
        })),
      },
      {
        label: text.menu.unreachable(columnOf(columnId)?.name ?? ''),
        items: unreachable.map(({ name }) => ({
          label: name,
          unavailable: true,
          onSelect: () => undefined,
        })),
      },
    ].filter(({ items }) => items.length > 0);
  };

  const latestHandlers = useRef<CardHandlers>(null);
  useLayoutEffect(() => {
    latestHandlers.current = {
      menu: (taskId) => {
        const task = taskOf(taskId);
        return task ? menuOf(task) : [];
      },
      open: (taskId) => setSheet({ taskId }),
      menuClosed: (taskId) => {
        if (!sheet) focusCard(taskId, 'menu');
      },
    };
  });
  const [cardHandlers] = useState<CardHandlers>(() => ({
    menu: (taskId) => latestHandlers.current?.menu(taskId) ?? [],
    open: (taskId) => latestHandlers.current?.open(taskId),
    menuClosed: (taskId) => latestHandlers.current?.menuClosed(taskId),
  }));

  const hiddenCreated =
    created && taskOf(created.id) && ![...shown.values()].flat().some(({ id }) => id === created.id)
      ? created
      : null;

  return (
    <>
      {tools
        ? createPortal(
            <FilterBar
              filters={filters}
              onChange={changeFilters}
              members={members ?? []}
              action={
                readOnly ? null : (
                  <Button variant="primary" onClick={() => setSheet('create')}>
                    <PlusIcon />
                    {text.board.newTask}
                  </Button>
                )
              }
            />,
            tools,
          )
        : null}
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 px-4 pt-3 pb-2 sm:pt-4 sm:pb-3 xl:px-6">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h1 className="text-lg font-semibold sm:text-xl">{board.project.name}</h1>
          {board.project.description ? (
            <p className="line-clamp-1 text-muted sm:line-clamp-2">{board.project.description}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {readOnlyReason ? <p className="text-muted">{readOnlyReason}</p> : null}
          <p role="status" className="text-muted tabular-nums">
            {text.filters.count(visibleCount, tasks.length)}
          </p>
          {countFilters(filters) > 0 ? (
            <Button variant="quiet" onClick={() => changeFilters(NO_FILTERS)} className="px-0">
              {text.filters.clear}
            </Button>
          ) : null}
          {canManageProjects(organization.role) ? (
            <Link
              href={paths.projectSettings(organization.slug, board.project.id)}
              className={linkClass}
            >
              {text.projects.settings}
            </Link>
          ) : null}
        </div>
      </header>

      <div className="grid gap-2 px-4 empty:hidden">
        {hiddenCreated ? (
          <Notice
            actions={
              <Button onClick={() => changeFilters(NO_FILTERS)}>{text.filters.clear}</Button>
            }
          >
            <p>{text.change.hidden(hiddenCreated.title)}</p>
          </Notice>
        ) : null}
        {tasks.length === 0 ? (
          <Notice title={text.board.emptyTitle}>
            <p>{readOnly ? text.board.emptyReadOnly : text.board.emptyBody}</p>
          </Notice>
        ) : visibleCount === 0 && countFilters(filters) > 0 ? (
          <Notice>
            <p>{text.filters.noMatches}</p>
          </Notice>
        ) : null}
        {board.columns.length === 0 ? <Notice title={text.board.noColumns} /> : null}
      </div>

      <DndContext
        id="board"
        sensors={sensors}
        collisionDetection={detectSlot}
        onDragStart={({ active, activatorEvent }) => {
          const task = taskOf(String(active.id));
          if (!task) return;
          const keyboard = activatorEvent instanceof KeyboardEvent;
          setDrag({ picked: task, slot: undefined, keyboard });
          if (keyboard) say(text.drag.picked(task.title, ...place(task, slotOf(task))));
        }}
        onDragMove={followPointer}
        onDragOver={followPointer}
        onDragEnd={drop}
        onDragCancel={() => {
          if (dragged) {
            following.current = { taskId: dragged.id, control: 'grip', since: null };
            say(text.drag.cancelled(dragged.title));
          }
          setDrag(null);
        }}
        accessibility={{
          // Announced below: dnd-kit only knows the column, not the position.
          announcements: {
            onDragStart: () => undefined,
            onDragOver: () => undefined,
            onDragEnd: () => undefined,
            onDragCancel: () => undefined,
          },
          screenReaderInstructions: { draggable: text.drag.instructions },
          restoreFocus: false,
        }}
      >
        <section
          aria-label={text.board.label}
          data-dragging={drag ? '' : undefined}
          className="flex min-h-0 flex-1 snap-x snap-proximity scroll-px-4 gap-1.5 overflow-x-auto px-3 pt-1 pb-3 data-dragging:snap-none sm:snap-none"
        >
          {columns.map((column) => (
            <Column
              key={column.id}
              column={column}
              total={all.get(column.id)?.length ?? 0}
              draggedId={drag?.picked.id ?? null}
              followDrop={drag?.keyboard ?? false}
              reach={draggedFrom ? { allowed: canReach(draggedFrom.kind, column.kind) } : null}
              refusal={
                draggedFrom &&
                heldSlot?.columnId === column.id &&
                !canReach(draggedFrom.kind, column.kind)
                  ? text.board.cannotReach(draggedFrom.name, column.name)
                  : null
              }
              dropIndex={
                dragged && heldSlot?.columnId === column.id && allows(dragged, column.id)
                  ? heldSlot.index
                  : null
              }
              cards={(shown.get(column.id) ?? []).map((task) => ({
                id: task.id,
                element: (
                  <Card
                    task={task}
                    {...assigneeOf(task)}
                    {...agentOf(task.id)}
                    run={runs.byTask?.get(task.id)}
                    runsLost={runs.lost}
                    saving={changes.saving.has(task.id)}
                    uncertain={changes.isUncertain(task.id)}
                    readOnly={readOnly}
                    dragging={task.id === drag?.picked.id}
                    updatedAgo={text.card.ago(task.updatedAt, now)}
                    handlers={cardHandlers}
                  />
                ),
              }))}
            />
          ))}
        </section>
        <DragOverlay dropAnimation={null}>
          {dragged && !drag?.keyboard ? (
            <CardGhost task={dragged} {...assigneeOf(dragged)} />
          ) : null}
        </DragOverlay>
      </DndContext>

      {drag?.keyboard ? (
        <p
          aria-hidden="true"
          className="fixed bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-sm bg-accent px-3 py-1.5 text-sm text-ground"
        >
          {text.drag.hint}
        </p>
      ) : null}
      <div aria-live="assertive" className="sr-only" data-announcer="">
        <p key={spoken.id}>{spoken.text}</p>
      </div>

      {sheet === 'create' ? (
        <CreateTaskSheet
          orgId={organization.id}
          board={board}
          loadedAt={loadedAt}
          members={members}
          membersFailed={membersFailed}
          onReload={changes.reload}
          onClose={() => setSheet(null)}
          onCreated={async (task) => {
            await changes.applyAnswer(task);
            setCreated({ id: task.id, title: task.title });
            setSheet(null);
            say(text.change.created(task.title));
          }}
        />
      ) : sheet ? (
        <EditTaskSheet
          key={sheet.taskId}
          orgId={organization.id}
          taskId={sheet.taskId}
          readOnly={readOnly}
          agent={
            <>
              <TaskReview
                organization={organization}
                board={board}
                tasks={tasks}
                taskId={sheet.taskId}
                readOnly={readOnly}
                now={now}
                onMoved={changes.applyAnswer}
                onReload={changes.reload}
              />
              <TaskAgent
                organization={organization}
                taskId={sheet.taskId}
                project={board.project}
                sessions={sessions}
                members={members}
                now={now}
              />
              <TaskRuns
                organization={organization}
                taskId={sheet.taskId}
                project={board.project}
                members={members}
                now={now}
              />
            </>
          }
          members={members}
          membersFailed={membersFailed}
          onReload={changes.reload}
          onClose={() => {
            setSheet(null);
            focusCard(sheet.taskId, 'open');
          }}
          onSaved={async (task) => {
            await changes.applyAnswer(task);
            setSheet(null);
            focusCard(task.id, 'open');
            say(text.change.saved(task.title));
          }}
        />
      ) : null}
    </>
  );
}
