'use client';

import { type ComponentProps, type ReactNode, useId } from 'react';
import { cx } from './cx.js';
import { ChevronDownIcon } from './icons.js';

const CONTROL =
  'w-full rounded-sm border border-edge bg-ground px-2.5 text-ink disabled:border-line disabled:bg-well disabled:text-muted aria-invalid:border-alarm';

export const inputClass = (className?: string) => cx(CONTROL, 'h-9', className);

interface ControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
}

export interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  children: (control: ControlProps) => ReactNode;
}

/** Visible label plus hint and error, tied to the control. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      {children({
        id,
        ...(hint || error ? { 'aria-describedby': noteId } : {}),
        ...(error ? { 'aria-invalid': true as const } : {}),
      })}
      {hint || error ? (
        <p id={noteId} className={cx('text-xs', error ? 'text-alarm' : 'text-muted')}>
          {error ?? hint}
        </p>
      ) : null}
    </div>
  );
}

export function TextInput({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      {...props}
      className={inputClass(cx('read-only:border-line read-only:bg-well', className))}
    />
  );
}

export function TextArea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      {...props}
      className={cx(CONTROL, 'py-1.5 read-only:border-line read-only:bg-well', className)}
    />
  );
}

/** `className` goes to the box, which gives the width. */
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <span className={cx('relative block', className)}>
      <select {...props} className={inputClass('appearance-none truncate pr-8')} />
      <span className="pointer-events-none absolute inset-y-0 right-2 grid place-items-center">
        <ChevronDownIcon />
      </span>
    </span>
  );
}
