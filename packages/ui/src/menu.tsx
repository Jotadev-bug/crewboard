'use client';

import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { cloneElement, type ReactElement, type ReactNode, useState } from 'react';

export interface MenuItem {
  label: string;
  onSelect?: () => void;
  /** Goes somewhere: the link that wraps the text. Without it, `onSelect` acts. */
  link?: ReactElement<{ children?: ReactNode }>;
  /** What is on screen now. */
  current?: boolean;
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
  align?: 'start' | 'end';
  /** Where the focus goes on closing. By default, the trigger. */
  onCloseFocus?: () => void;
}

export function Menu({ trigger, groups, align = 'end', onCloseFocus }: MenuProps) {
  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align={align}
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            if (!onCloseFocus) return;
            event.preventDefault();
            onCloseFocus();
          }}
          className="z-20 max-h-(--radix-dropdown-menu-content-available-height) w-64 overflow-y-auto rounded-sm border border-line bg-surface py-1 text-sm shadow-[0_12px_32px_rgb(0_0_0/0.6)]"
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
            else item.onSelect?.();
          }}
          className="block cursor-pointer px-3 py-1.5 outline-none aria-disabled:cursor-not-allowed aria-disabled:text-muted aria-[current]:font-semibold data-highlighted:bg-well data-highlighted:shadow-[inset_3px_0_0_var(--color-accent)]"
          {...(item.current ? { 'aria-current': 'page' as const } : {})}
          asChild={Boolean(item.link)}
        >
          {item.link ? (
            cloneElement(item.link, undefined, <ItemText {...item} />)
          ) : (
            <ItemText {...item} />
          )}
        </Dropdown.Item>
      ))}
    </Dropdown.Group>
  ));
}

const ItemText = ({ label, unavailable }: MenuItem) => (
  <>
    <span className="[overflow-wrap:anywhere]">{label}</span>
    {typeof unavailable === 'string' ? (
      <span className="block text-xs text-muted">{unavailable}</span>
    ) : null}
  </>
);
