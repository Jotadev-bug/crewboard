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

/** A prompt waiting for text: an agent. */
export const AgentIcon = () => (
  <Icon>
    <path d="m3 4.5 3.5 3.5L3 11.5M8.5 11.5H13" />
  </Icon>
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
