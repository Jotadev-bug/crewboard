'use client';

import { type Member, TASK_PRIORITIES, TASK_STATES } from '@crewboard/protocol';
import { Button, cx, SearchIcon, Select, TextInput } from '@crewboard/ui';
import { type ReactNode, useId, useState } from 'react';
import { text } from '../../lib/text';
import { countFilters, type Filters, NOBODY } from './model';

export interface FilterBarProps {
  filters: Filters;
  onChange: (filters: Filters) => void;
  members: readonly Member[];
  /** The main action of the board, beside them. */
  action: ReactNode;
}

/** Closed, each one says what it filters by, or what it is filtering. */
const SELECT = 'sm:w-27 sm:shrink-0 2xl:w-31';

export function FilterBar({ filters, onChange, members, action }: FilterBarProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const active = countFilters(filters);
  const set = (change: Partial<Filters>) => onChange({ ...filters, ...change });
  const knownAssignee =
    filters.assignee === null ||
    filters.assignee === NOBODY ||
    members.some(({ userId }) => userId === filters.assignee);

  return (
    <search
      aria-label={text.filters.title}
      className="flex flex-wrap items-center gap-2 text-sm sm:flex-nowrap"
    >
      <Button
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className="flex-1 sm:hidden"
      >
        {text.filters.toggle(active)}
      </Button>
      <div
        id={panelId}
        className={cx(
          'order-last grid w-full gap-2 sm:order-none sm:flex sm:min-w-0 sm:flex-1',
          !open && 'max-sm:hidden',
        )}
      >
        <span className="relative block sm:max-w-72 sm:min-w-28 sm:flex-1">
          <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center">
            <SearchIcon />
          </span>
          <TextInput
            type="search"
            aria-label={text.filters.search}
            placeholder={text.filters.searchHint}
            value={filters.search}
            onChange={(event) => set({ search: event.target.value })}
            className="pl-9"
          />
        </span>
        <span
          aria-hidden="true"
          className="mr-1 ml-auto h-6 w-px self-center bg-line max-2xl:hidden"
        />
        <Select
          aria-label={text.filters.assignee}
          value={filters.assignee ?? ''}
          onChange={(event) => set({ assignee: event.target.value || null })}
          className={SELECT}
        >
          <option value="">
            {filters.assignee ? text.filters.anyAssignee : text.filters.assignee}
          </option>
          <option value={NOBODY}>{text.filters.nobody}</option>
          {members.map(({ userId, displayName }) => (
            <option key={userId} value={userId}>
              {displayName}
            </option>
          ))}
          {knownAssignee ? null : (
            <option value={filters.assignee ?? ''}>{text.card.unknownPerson}</option>
          )}
        </Select>
        <Select
          aria-label={text.filters.priority}
          value={filters.priority ?? ''}
          onChange={(event) =>
            set({ priority: TASK_PRIORITIES.find((value) => value === event.target.value) ?? null })
          }
          className={SELECT}
        >
          <option value="">
            {filters.priority ? text.filters.anyPriority : text.filters.priority}
          </option>
          {TASK_PRIORITIES.toReversed().map((priority) => (
            <option key={priority} value={priority}>
              {text.priority(priority)}
            </option>
          ))}
        </Select>
        <Select
          aria-label={text.filters.state}
          value={filters.state ?? ''}
          onChange={(event) =>
            set({ state: TASK_STATES.find((value) => value === event.target.value) ?? null })
          }
          className={SELECT}
        >
          <option value="">{filters.state ? text.filters.anyState : text.filters.state}</option>
          {TASK_STATES.map((state) => (
            <option key={state} value={state}>
              {text.state(state)}
            </option>
          ))}
        </Select>
      </div>
      {action}
    </search>
  );
}
