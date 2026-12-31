'use client';

import { Field, TextInput } from '@crewboard/ui';
import { useState } from 'react';
import { text } from '../../lib/text';

// Without `name`: if the page is sent before its script runs, a password must not end up in the
// address.

export function EmailField({
  value,
  error,
  readOnly = false,
  guest = false,
  onChange,
}: {
  value: string;
  error?: string | undefined;
  readOnly?: boolean;
  /** Of someone else: the browser must not offer the own one. */
  guest?: boolean;
  onChange?: (value: string) => void;
}) {
  return (
    <Field label={text.auth.email} error={error}>
      {(control) => (
        <TextInput
          {...control}
          type="email"
          autoComplete={guest ? 'off' : 'username'}
          readOnly={readOnly}
          value={value}
          onChange={(event) => onChange?.(event.target.value)}
        />
      )}
    </Field>
  );
}

export function PasswordField({
  label = text.auth.password,
  isNew = false,
  value,
  error,
  onChange,
}: {
  label?: string;
  /** Someone is choosing it: says the rules, and it can be looked at instead of typed twice. */
  isNew?: boolean;
  value: string;
  error?: string | undefined;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="grid gap-1.5">
      <Field label={label} hint={isNew ? text.auth.newPasswordHint : undefined} error={error}>
        {(control) => (
          <TextInput
            {...control}
            type={shown ? 'text' : 'password'}
            autoComplete={isNew ? 'new-password' : 'current-password'}
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
      </Field>
      {isNew ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={shown}
            onChange={(event) => setShown(event.target.checked)}
          />
          {text.auth.showPassword}
        </label>
      ) : null}
    </div>
  );
}
