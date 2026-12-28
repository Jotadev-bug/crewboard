'use client';

import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';
import { IconButton } from './button.js';
import { CloseIcon } from './icons.js';
import { cx } from './cx.js';

export interface SheetProps {
  title: string;
  closeLabel: string;
  side?: 'left' | 'right';
  /** Asked with Escape, the backdrop or the close button. The owner decides whether to unmount it. */
  onRequestClose: () => void;
  children: ReactNode;
}

/**
 * Modal panel at one side. Mounting it opens it; the browser keeps the focus inside. It starts in the
 * element with `data-autofocus`, because React's `autoFocus` runs before the panel opens.
 */
export function Sheet({ title, closeLabel, side = 'right', onRequestClose, children }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // Layout effect: on unmount it closes before leaving the page, and the focus goes back.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog?.open) dialog?.showModal();
    dialog?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Also fired by a file input inside; there is none.
        event.preventDefault();
        onRequestClose();
      }}
      onKeyDown={(event) => {
        // Chrome skips `cancel` on a second Escape and closes the dialog anyway.
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        onRequestClose();
      }}
      onMouseDown={(event) => {
        if (event.target === ref.current) onRequestClose();
      }}
      className={cx(
        'fixed inset-y-0 m-0 h-dvh max-h-none w-full max-w-md bg-white text-ink backdrop:bg-ink/40',
        side === 'right' ? 'right-0 left-auto' : 'right-auto left-0 max-w-72',
      )}
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          <IconButton aria-label={closeLabel} onClick={onRequestClose} className="size-8">
            <CloseIcon />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  );
}
