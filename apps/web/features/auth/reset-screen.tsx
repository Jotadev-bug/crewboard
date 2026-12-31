'use client';

import { PROTOCOL_VERSION, ResetPasswordRequestSchema } from '@crewboard/protocol';
import { Button } from '@crewboard/ui';
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { hasCode, NoResponseError } from '../../lib/api/errors';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { invalidFields } from '../shell/errors';
import { ChangeProblem, linkClass, Loading, EntryPage } from '../shell/page';
import { PasswordField } from './fields';
import { useLinkToken } from './use-link-token';

const SignInLink = () => (
  <Link href={paths.login} className={linkClass}>
    {text.auth.signIn}
  </Link>
);

/** `unavailable` can also mean that the password did change (rest.md, accounts). */
export const orUncertain = (error: Error | null) =>
  hasCode(error, 'unavailable') ? new NoResponseError() : error;

export function ResetScreen() {
  const api = useApi();
  const { token, forget } = useLinkToken('/reset');
  const [newPassword, setNewPassword] = useState('');
  const [checked, setChecked] = useState(false);
  const body = { schemaVersion: PROTOCOL_VERSION, token, newPassword };
  const invalid = invalidFields(ResetPasswordRequestSchema, body, {
    newPassword: text.auth.newPasswordInvalid,
  });

  const change = useMutation({
    mutationFn: () => api.resetPassword(ResetPasswordRequestSchema.parse(body)),
    onSuccess: forget,
  });

  if (change.isSuccess) {
    return (
      <EntryPage title={text.reset.doneTitle}>
        <p>{text.reset.doneBody}</p>
        <SignInLink />
      </EntryPage>
    );
  }
  if (token === undefined) {
    return (
      <EntryPage title={text.reset.title}>
        <Loading />
      </EntryPage>
    );
  }
  if (token === null || token.length > 256) {
    return <EntryPage title={text.reset.noTokenTitle}>{text.reset.noTokenBody}</EntryPage>;
  }
  const error = orUncertain(change.error);
  return (
    <EntryPage title={text.reset.title}>
      <p>{text.reset.body}</p>
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!change.isPending && Object.keys(invalid).length === 0) change.mutate();
        }}
      >
        <PasswordField
          isNew
          label={text.auth.newPassword}
          value={newPassword}
          error={checked ? invalid.newPassword : undefined}
          onChange={setNewPassword}
        />
        <ChangeProblem
          error={error}
          says={{ reset_token_invalid: text.reset.invalid }}
          uncertain={text.reset.uncertain}
        />
        {error instanceof NoResponseError ? <SignInLink /> : null}
        <Button type="submit" variant="primary" disabled={change.isPending}>
          {change.isPending ? text.reset.submitting : text.reset.submit}
        </Button>
      </form>
    </EntryPage>
  );
}
