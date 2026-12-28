'use client';

import { type Member, TASK_PRIORITIES, TASK_STATES } from '@crewboard/protocol';
import { Button, cx, Select, TextInput } from '@crewboard/ui';
import { useId, useState } from 'react';
import { text } from '../../lib/text';
import { countFilters, type Filters, NO_FILTERS, NOBODY } from './model';

export interface FilterBarProps {
  filters: Filters;
  onChange: (filters: Filters) => void;
  members: readonly Member[];
  visible: number;
  total: number;
}

export function FilterBar({ filters, onChange, members, visible, total }: FilterBarProps) {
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
      className="flex flex-wrap items-center gap-2 px-4 pb-2 text-sm"
    >
      <Button
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className="sm:hidden"
      >
        {text.filters.toggle(active)}
      </Button>
      <div
        id={panelId}
        className={cx(
          'order-last grid w-full gap-2 sm:order-none sm:flex sm:w-auto',
          !open && 'max-sm:hidden',
        )}
      >
        <TextInput
          type="search"
          aria-label={text.filters.search}
          placeholder={text.filters.search}
          value={filters.search}
          onChange={(event) => set({ search: event.target.value })}
          className="placeholder:text-muted sm:w-48"
        />
        <Select
          aria-label={text.filters.assignee}
          value={filters.assignee ?? ''}
          onChange={(event) => set({ assignee: event.target.value || null })}
          className="sm:w-44"
        >
          <option value="">{text.filters.anyAssignee}</option>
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
          className="sm:w-40"
        >
          <option value="">{text.filters.anyPriority}</option>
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
          className="sm:w-40"
        >
          <option value="">{text.filters.anyState}</option>
          {TASK_STATES.map((state) => (
            <option key={state} value={state}>
              {text.state(state)}
            </option>
          ))}
        </Select>
      </div>
      <p role="status" className="text-muted tabular-nums">
        {text.filters.count(visible, total)}
      </p>
      {active > 0 ? (
        <Button variant="quiet" onClick={() => onChange(NO_FILTERS)} className="px-1">
          {text.filters.clear}
        </Button>
      ) : null}
    </search>
  );
}
