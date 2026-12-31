import type { ComponentProps } from 'react';
import { cx } from './cx.js';

const VARIANTS = {
  primary: 'bg-accent text-ground hover:bg-accent-soft border-accent',
  secondary: 'bg-surface text-ink border-edge hover:bg-well',
  quiet: 'border-transparent text-ink underline underline-offset-4 hover:decoration-2',
} as const;

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: keyof typeof VARIANTS;
}

export function Button({ variant = 'secondary', className, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-sm border px-3 text-sm font-semibold',
        'disabled:border-line disabled:bg-well disabled:text-muted disabled:no-underline',
        VARIANTS[variant],
        className,
      )}
    />
  );
}

export interface IconButtonProps extends ComponentProps<'button'> {
  /** There is no visible text, so it is required. */
  'aria-label': string;
}

export function IconButton({ className, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-grid size-6 shrink-0 place-items-center rounded-xs text-muted hover:bg-well hover:text-ink',
        'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 disabled:opacity-50',
        className,
      )}
    />
  );
}
