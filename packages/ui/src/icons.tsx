import type { ReactNode } from 'react';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const GripIcon = () => (
  <Icon>
    <path d="M6 4v.01M10 4v.01M6 8v.01M10 8v.01M6 12v.01M10 12v.01" strokeWidth="2" />
  </Icon>
);

export const MoreIcon = () => (
  <Icon>
    <path d="M3.5 8v.01M8 8v.01M12.5 8v.01" strokeWidth="2" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Icon>
);

export const PlusIcon = () => (
  <Icon>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);

export const ChevronDownIcon = () => (
  <Icon>
    <path d="m4 6 4 4 4-4" />
  </Icon>
);

export const SearchIcon = () => (
  <Icon>
    <path d="M12 7A5 5 0 1 1 2 7a5 5 0 0 1 10 0ZM10.7 10.7 14 14" />
  </Icon>
);

export const BoardIcon = () => (
  <Icon>
    <path d="M3 2.5h10a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1ZM8 2.5v11M4.5 5.5h1M10.5 5.5h1" />
  </Icon>
);

/** A computer paired with the organization. */
export const HostIcon = () => (
  <Icon>
    <path d="M4 3h8a1 1 0 0 1 1 1v6.5H3V4a1 1 0 0 1 1-1ZM1.5 13h13" />
  </Icon>
);

export const PeopleIcon = () => (
  <Icon>
    <path d="M8.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM1.5 13.5v-1a3 3 0 0 1 3-3h3a3 3 0 0 1 3 3v1M10.5 2.7a2.5 2.5 0 0 1 0 4.6M12.5 9.8a3 3 0 0 1 2 2.7v1" />
  </Icon>
);

/** Two cards that go forward together. */
export const LogoMark = () => (
  <svg aria-hidden="true" width="28" height="28" viewBox="0 0 28 28" fill="currentColor">
    <g transform="rotate(-42 14 14)">
      <rect x="4.5" y="6" width="16" height="7" rx="2" />
      <rect x="7.5" y="15" width="16" height="7" rx="2" />
    </g>
  </svg>
);

export type FlagLevel = 'low' | 'medium' | 'high' | 'urgent';

/** Signal flag: the more it is filled, the higher the priority. The urgent one also changes shape. */
export function FlagIcon({ level }: { level: FlagLevel }) {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinejoin="round"
      className={level === 'urgent' ? 'text-alarm' : 'text-ink'}
    >
      <path d="M2.5 1v12.5" strokeLinecap="round" />
      {level === 'urgent' ? (
        <path d="M2.5 1.75h10L9.75 5l2.75 3.25h-10z" fill="currentColor" />
      ) : (
        <>
          <path d="M2.5 1.75 12 5 2.5 8.25z" fill={level === 'high' ? 'currentColor' : 'none'} />
          {level === 'medium' ? (
            <path d="M2.5 1.75 5 2.6v4.8l-2.5.85z" fill="currentColor" />
          ) : null}
        </>
      )}
    </svg>
  );
}
