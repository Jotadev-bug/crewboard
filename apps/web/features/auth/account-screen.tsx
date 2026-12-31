'use client';

import { ChangePasswordRequestSchema, PROTOCOL_VERSION } from '@crewboard/protocol';
import { Button, Notice } from '@crewboard/ui';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { hasCode, isSignedOut } from '../../lib/api/errors';
import { useMe } from '../../lib/api/queries';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { invalidFields } from '../shell/errors';
import { ChangeProblem, Loaded, PageBody, Section } from '../shell/page';
import { SiteHeader } from '../shell/site-header';
import { PasswordField } from './fields';
import { orUncertain } from './reset-screen';

export function AccountScreen() {
  const me = useMe();
  return (
    <>
      <SiteHeader />
      <PageBody title={text.account.title}>
        <Loaded query={me}>
          {({ displayName, email }) => (
            <>
              <p>
                <strong className="font-semibold">{displayName}</strong>
                <br />
                {email}
              </p>
              <ChangePassword />
              <Sessions />
            </>
          )}
        </Loaded>
      </PageBody>
    </>
  );
}

const EMPTY = { currentPassword: '', newPassword: '' };

function ChangePassword() {
  const api = useApi();
  const [draft, setDraft] = useState(EMPTY);
  const [checked, setChecked] = useState(false);
  const body = { schemaVersion: PROTOCOL_VERSION, ...draft };
  const invalid = invalidFields(ChangePasswordRequestSchema, body, {
    currentPassword: text.auth.passwordEmpty,
    newPassword: text.auth.newPasswordInvalid,
  });
  const change = useMutation({
    mutationFn: () => api.changePassword(ChangePasswordRequestSchema.parse(body)),
    onSuccess: () => {
      setDraft(EMPTY);
      setChecked(false);
    },
  });
  const wrong = hasCode(change.error, 'invalid_credentials');
  const errors = {
    ...(checked ? invalid : {}),
    ...(wrong ? { currentPassword: text.account.currentWrong } : {}),
  };
  const set = (part: Partial<typeof EMPTY>) => {
    setDraft((current) => ({ ...current, ...part }));
    if (!change.isPending) change.reset();
  };
  return (
    <Section title={text.account.passwordTitle}>
      <p>{text.account.passwordBody}</p>
      <form
        noValidate
        className="grid max-w-sm gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!change.isPending && Object.keys(invalid).length === 0) change.mutate();
        }}
      >
        <PasswordField
          label={text.account.current}
          value={draft.currentPassword}
          error={errors.currentPassword}
          onChange={(currentPassword) => set({ currentPassword })}
        />
        <PasswordField
          isNew
          label={text.auth.newPassword}
          value={draft.newPassword}
          error={errors.newPassword}
          onChange={(newPassword) => set({ newPassword })}
        />
        <ChangeProblem
          error={wrong ? null : orUncertain(change.error)}
          uncertain={text.account.uncertain}
        />
        {change.isSuccess ? (
          <Notice>
            <p>{text.account.done}</p>
          </Notice>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          disabled={change.isPending}
          className="justify-self-start"
        >
          {change.isPending ? text.account.submitting : text.account.submit}
        </Button>
      </form>
    </Section>
  );
}

function Sessions() {
  const api = useApi();
  const [asking, setAsking] = useState(false);
  const end = useMutation({
    mutationFn: async (all: boolean) => {
      try {
        await (all ? api.revokeSessions() : api.signOut());
      } catch (error) {
        // It had already ended: that is what was asked for.
        if (!isSignedOut(error)) throw error;
      }
    },
    // Loading the page again forgets everything about the person.
    onSuccess: () => window.location.replace(paths.login),
  });
  const busy = end.isPending || end.isSuccess;
  return (
    <Section title={text.account.sessionsTitle}>
      <p>{text.account.sessionsBody}</p>
      <ChangeProblem error={end.error} uncertain={text.account.signOutUncertain} />
      {asking ? (
        <Notice
          tone="warning"
          role="alert"
          title={text.account.revokeConfirm}
          actions={
            <>
              <Button disabled={busy} onClick={() => setAsking(false)}>
                {text.form.cancel}
              </Button>
              <Button autoFocus variant="primary" disabled={busy} onClick={() => end.mutate(true)}>
                {text.account.revoke}
              </Button>
            </>
          }
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => end.mutate(false)}>
            {text.account.signOut}
          </Button>
          <Button disabled={busy} onClick={() => setAsking(true)}>
            {text.account.revoke}
          </Button>
        </div>
      )}
    </Section>
  );
}
