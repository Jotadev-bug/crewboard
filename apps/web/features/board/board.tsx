'use client';

import { DndContext, type DragMoveEvent, DragOverlay } from '@dnd-kit/core';
import type { BoardSnapshot, Member, Organization, TaskCard } from '@crewboard/protocol';
import { Button, type MenuGroup, Notice, PlusIcon } from '@crewboard/ui';
import { useSearchParams } from 'next/navigation';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  isInPlace,
  matcher,
  moveToIndex,
  NO_FILTERS,
  parseFilters,
  writeFilters,
} from './model';
import { CreateTaskSheet, EditTaskSheet } from './task-sheet';
import { useBoardChanges } from './use-board-changes';

export interface BoardProps {
  organization: Organization;
  board: BoardSnapshot;
  /** When the board was read. */
  loadedAt: number;
  members: readonly Member[] | undefined;
  membersFailed: boolean;
}

interface Drag {
  taskId: string;
  slot: Slot | null;
  keyboard: boolean;
}

type OpenSheet = { taskId: string } | 'create' | null;

export function Board({ organization, board, loadedAt, members, membersFailed }: BoardProps) {
  const changes = useBoardChanges(organization.id, board, loadedAt);
  const params = useSearchParams();
  const [filters, setFilters] = useState(() => parseFilters(params));
  const [drag, setDrag] = useState<Drag | null>(null);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [spoken, setSpoken] = useState({ text: '', id: 0 });
  const [created, setCreated] = useState<{ id: string; title: string } | null>(null);
  const following = useRef<{ taskId: string; control: CardControl } | null>(null);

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

  const changeFilters = (next: Filters) => {
    setFilters(next);
    setCreated(null);
    const query = writeFilters(window.location.search, next);
    window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
  };

  useLayoutEffect(() => {
    const target = following.current;
    if (target && !restoreCardFocus(target.taskId, target.control)) following.current = null;
  });

  // --- Moving ---

  /** Visible cards of a column without the one that moves. */
  const othersIn = (columnId: string, taskId: string) =>
    (shown.get(columnId) ?? []).filter(({ id }) => id !== taskId);

  const slotOf = (task: TaskCard): Slot => ({
    columnId: task.columnId,
    index: Math.max((shown.get(task.columnId) ?? []).indexOf(task), 0),
  });

  const allows = (task: TaskCard, columnId: string) => {
    const from = columnOf(task.columnId);
    const to = columnOf(columnId);
    return from !== undefined && to !== undefined && canReach(from.kind, to.kind);
  };

  const place = (task: TaskCard, { columnId, index }: Slot) => {
    const total = othersIn(columnId, task.id).length + 1;
    return [columnOf(columnId)?.name ?? '', index + 1, total] as const;
  };

  const moveTo = (task: TaskCard, slot: Slot, control: CardControl) => {
    const move = moveToIndex(
      task.id,
      slot.columnId,
      all.get(slot.columnId) ?? [],
      shown.get(slot.columnId) ?? [],
      slot.index,
    );
    following.current = { taskId: task.id, control };
    if (isInPlace(tasks, move)) {
      say(text.drag.unchanged(task.title));
      return;
    }
    changes.move({ ...move, title: task.title, expectedVersion: task.version });
    say(text.drag.dropped(task.title, ...place(task, slot)));
  };

  const onArrow = (arrow: Arrow) => {
    const task = drag && taskOf(drag.taskId);
    if (!task || !drag.slot) return;
    const { columnId, index } = drag.slot;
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
    if (slot?.columnId === drag.slot?.columnId && slot?.index === drag.slot?.index) return;
    setDrag({ ...drag, slot });
  };

  const drop = () => {
    const task = drag && taskOf(drag.taskId);
    setDrag(null);
    if (!task) return;
    if (!drag.slot) {
      say(text.drag.cancelled(task.title));
    } else if (!allows(task, drag.slot.columnId)) {
      const [from, to] = [columnOf(task.columnId), columnOf(drag.slot.columnId)];
      if (from && to) say(text.board.cannotReach(from.name, to.name));
    } else {
      moveTo(task, drag.slot, 'grip');
    }
  };

  const sensors = useBoardSensors(onArrow);
  const dragged = drag ? taskOf(drag.taskId) : undefined;
  const draggedFrom = dragged && columnOf(dragged.columnId);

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
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-3 pb-2">
        <h1 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">
          {board.project.name}
        </h1>
        {readOnlyReason ? (
          <p className="text-sm text-muted">{readOnlyReason}</p>
        ) : (
          <Button variant="primary" onClick={() => setSheet('create')}>
            <PlusIcon />
            {text.board.newTask}
          </Button>
        )}
      </header>
      <FilterBar
        filters={filters}
        onChange={changeFilters}
        members={members ?? []}
        visible={visibleCount}
        total={tasks.length}
      />

      <div className="grid gap-2 px-4 empty:hidden">
        {changes.problems.map((problem) => (
          <Notice
            key={problem.id}
            tone="error"
            role="alert"
            title={problem.title}
            actions={
              <Button onClick={() => changes.dismiss(problem.id)}>{text.error.dismiss}</Button>
            }
          >
            <p>
              {problem.detail}{' '}
              {problem.needsReload
                ? loadedAt > problem.loadedAt
                  ? text.change.reloaded
                  : text.change.reloading
                : null}
            </p>
          </Notice>
        ))}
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
          const slot = slotOf(task);
          const keyboard = activatorEvent instanceof KeyboardEvent;
          setDrag({ taskId: task.id, slot, keyboard });
          if (keyboard) say(text.drag.picked(task.title, ...place(task, slot)));
        }}
        onDragMove={followPointer}
        onDragOver={followPointer}
        onDragEnd={drop}
        onDragCancel={() => {
          if (dragged) {
            following.current = { taskId: dragged.id, control: 'grip' };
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
          className="flex min-h-0 flex-1 snap-x snap-proximity scroll-px-4 overflow-x-auto px-2 pt-1 data-dragging:snap-none sm:snap-none"
        >
          {columns.map((column) => (
            <Column
              key={column.id}
              column={column}
              total={all.get(column.id)?.length ?? 0}
              draggedId={drag?.taskId ?? null}
              followDrop={drag?.keyboard ?? false}
              reach={draggedFrom ? { allowed: canReach(draggedFrom.kind, column.kind) } : null}
              refusal={
                draggedFrom &&
                drag?.slot?.columnId === column.id &&
                !canReach(draggedFrom.kind, column.kind)
                  ? text.board.cannotReach(draggedFrom.name, column.name)
                  : null
              }
              dropIndex={
                dragged && drag?.slot?.columnId === column.id && allows(dragged, column.id)
                  ? drag.slot.index
                  : null
              }
              cards={(shown.get(column.id) ?? []).map((task) => ({
                id: task.id,
                element: (
                  <Card
                    task={task}
                    {...assigneeOf(task)}
                    saving={changes.saving.has(task.id)}
                    uncertain={changes.isUncertain(task.id)}
                    readOnly={readOnly}
                    dragging={task.id === drag?.taskId}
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
          className="fixed bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-sm bg-ink px-3 py-1.5 text-sm text-white"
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
