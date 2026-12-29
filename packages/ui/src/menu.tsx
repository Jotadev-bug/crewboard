'use client';

import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { type ReactNode, useState } from 'react';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Why it cannot be used now, or true if it is obvious. The item can still be focused and read. */
  unavailable?: string | boolean | undefined;
}

export interface MenuGroup {
  label?: string;
  items: MenuItem[];
}

export interface MenuProps {
  trigger: ReactNode;
  /**
   * Called once each time the menu opens: a board has one menu per card, and what is offered must
   * not change under the hand of whoever is choosing.
   */
  groups: () => MenuGroup[];
  /** Where the focus goes on closing. By default, the trigger. */
  onCloseFocus?: () => void;
}

export function Menu({ trigger, groups, onCloseFocus }: MenuProps) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            if (!onCloseFocus) return;
            event.preventDefault();
            onCloseFocus();
          }}
          className="z-20 max-h-(--radix-dropdown-menu-content-available-height) w-64 overflow-y-auto rounded-sm border border-edge bg-white py-1 text-sm shadow-[0_6px_20px_-6px_rgb(20_39_44/0.45)]"
        >
          <Groups groups={groups} />
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

function Groups({ groups }: Pick<MenuProps, 'groups'>) {
  const [offered] = useState(groups);
  return offered.map((group, index) => (
    <Dropdown.Group
      key={index}
      className="border-line not-first:mt-1 not-first:border-t not-first:pt-1"
    >
      {group.label ? (
        <Dropdown.Label className="px-3 py-1 text-xs text-muted">{group.label}</Dropdown.Label>
      ) : null}
      {group.items.map((item, position) => (
        <Dropdown.Item
          // Two columns may share a name.
          key={position}
          aria-disabled={Boolean(item.unavailable)}
          onSelect={(event) => {
            if (item.unavailable) event.preventDefault();
            else item.onSelect();
          }}
          className="cursor-pointer px-3 py-1.5 outline-none aria-disabled:cursor-not-allowed aria-disabled:text-muted data-highlighted:bg-ground data-highlighted:shadow-[inset_3px_0_0_var(--color-petrol)]"
        >
          <span className="[overflow-wrap:anywhere]">{item.label}</span>
          {typeof item.unavailable === 'string' ? (
            <span className="block text-xs text-muted">{item.unavailable}</span>
          ) : null}
        </Dropdown.Item>
      ))}
    </Dropdown.Group>
  ));
}
