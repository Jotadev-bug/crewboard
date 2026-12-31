'use client';

import { Button, Notice, Sheet } from '@crewboard/ui';
import { type ReactNode, useState } from 'react';
import { text } from '../../lib/text';

export interface FormSheetProps {
  title: string;
  dirty: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: () => void;
  notice?: ReactNode;
  submit: ReactNode;
  children: ReactNode;
}

/** Closing with something written asks first, in the same panel. */
export function FormSheet(props: FormSheetProps) {
  const { title, dirty, busy, onClose, onSubmit, notice, submit, children } = props;
  const [leaving, setLeaving] = useState(false);
  const requestClose = () => {
    if (busy) return;
    if (dirty) setLeaving(true);
    else onClose();
  };
  return (
    <Sheet title={title} closeLabel={text.form.close} onRequestClose={requestClose}>
      <form
        noValidate
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onSubmit();
        }}
      >
        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4">
          {children}
        </div>
        <footer className="grid gap-3 border-t border-line p-4">
          {leaving && dirty ? (
            <Notice
              tone="warning"
              role="alert"
              title={text.form.discardTitle}
              actions={
                <>
                  <Button onClick={onClose}>{text.form.discard}</Button>
                  <Button autoFocus variant="primary" onClick={() => setLeaving(false)}>
                    {text.form.keepEditing}
                  </Button>
                </>
              }
            />
          ) : (
            <>
              {notice}
              <div className="flex justify-end gap-2">
                <Button onClick={requestClose} disabled={busy}>
                  {text.form.cancel}
                </Button>
                {submit}
              </div>
            </>
          )}
        </footer>
      </form>
    </Sheet>
  );
}
