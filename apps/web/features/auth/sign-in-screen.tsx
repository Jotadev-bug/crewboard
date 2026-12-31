'use client';

import { PROTOCOL_VERSION, SignInRequestSchema } from '@crewboard/protocol';
import { Button } from '@crewboard/ui';
import { useMutation } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApi, useResetSession } from '../../lib/api/context';
import { nextPath } from '../../lib/routes';
import { text } from '../../lib/text';
import { invalidFields } from '../shell/errors';
import { ChangeProblem, PageBody } from '../shell/page';
import { EmailField, PasswordField } from './fields';

export function SignInScreen() {
  const api = useApi();
  const router = useRouter();
  const params = useSearchParams();
  const resetSession = useResetSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [checked, setChecked] = useState(false);
  // Opened from a page that keeps something unsaved: whoever comes in goes back there.
  const fromAnotherTab = params.has('tab');

  const body = { schemaVersion: PROTOCOL_VERSION, email, password };
  const invalid = invalidFields(SignInRequestSchema, body, {
    email: text.auth.emailInvalid,
    password: text.auth.passwordEmpty,
  });
  const errors = checked ? invalid : {};

  const signIn = useMutation({
    mutationFn: () => api.signIn(SignInRequestSchema.parse(body)),
    onSuccess: () => {
      if (fromAnotherTab) return;
      resetSession();
      router.replace(nextPath(params.get('next')));
    },
  });

  if (fromAnotherTab && signIn.isSuccess) {
    return (
      <PageBody narrow title={text.auth.signInTitle}>
        <p role="status">{text.auth.signedInElsewhere}</p>
      </PageBody>
    );
  }
  return (
    <PageBody narrow title={text.auth.signInTitle}>
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!signIn.isPending && Object.keys(invalid).length === 0) signIn.mutate();
        }}
      >
        <EmailField value={email} error={errors.email} onChange={setEmail} />
        <PasswordField value={password} error={errors.password} onChange={setPassword} />
        <ChangeProblem error={signIn.error} uncertain={text.auth.signInUncertain} />
        <Button type="submit" variant="primary" disabled={signIn.isPending}>
          {signIn.isPending ? text.auth.signingIn : text.auth.signIn}
        </Button>
      </form>
      <p className="text-sm text-muted">{text.auth.noAccount}</p>
    </PageBody>
  );
}
