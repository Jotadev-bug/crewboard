import type { ReactNode } from 'react';
import { cx } from './cx.js';

export interface NoticeProps {
  tone?: 'info' | 'warning' | 'error';
  title?: string;
  children?: ReactNode;
  actions?: ReactNode;
  /** `alert` interrupts a screen reader; `status` waits. */
  role?: 'alert' | 'status';
  className?: string;
}

export function Notice({
  tone = 'info',
  title,
  children,
  actions,
  role = 'status',
  className,
}: NoticeProps) {
  return (
    <div
      role={role}
      className={cx(
        'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-sm border px-3 py-2.5 text-sm',
        tone === 'info' && 'border-line bg-surface',
        tone === 'warning' && 'border-signal/60 bg-signal-wash',
        tone === 'error' && 'border-alarm/60 bg-alarm-wash',
        className,
      )}
    >
      <div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
