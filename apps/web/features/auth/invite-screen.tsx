'use client';

import {
  type InvitationPreviewResponse,
  InvitationTokenSchema,
  PROTOCOL_VERSION,
  RegisterRequestSchema,
  SignInRequestSchema,
} from '@crewboard/protocol';
import { Button, Field, Notice, TextInput } from '@crewboard/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useApi, useResetSession } from '../../lib/api/context';
import { hasCode, isSignedOut } from '../../lib/api/errors';
import { queryKeys, queryProblem, useMe } from '../../lib/api/queries';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { invalidFields, type Says } from '../shell/errors';
import { ChangeProblem, linkClass, LoadFailure, Loading, Message, PageBody } from '../shell/page';
import { EmailField, PasswordField } from './fields';
import { useLinkToken } from './use-link-token';

const SAYS: Says = {
  email_taken: text.invite.emailTaken,
  limit_reached: text.invite.limit,
  invitation_invalid: text.invite.invalidBody,
};

export function InviteScreen() {
  const { token, forget } = useLinkToken('/invite');
  if (token === undefined) return <Waiting />;
  if (token === null) {
    return <Message title={text.invite.noTokenTitle}>{text.invite.noTokenBody}</Message>;
  }
  if (!InvitationTokenSchema.safeParse(token).success) return <Invalid />;
  return <Invitation key={token} token={token} onAccepted={forget} />;
}

const Invalid = () => <Message title={text.invite.invalidTitle}>{text.invite.invalidBody}</Message>;

const Waiting = () => (
  <PageBody narrow title={text.invite.title}>
    <Loading />
  </PageBody>
);

function Invitation({ token, onAccepted }: { token: string; onAccepted: () => void }) {
  const api = useApi();
  const preview = useQuery({
    queryKey: queryKeys.invitation(token),
    queryFn: ({ signal }) =>
      api.previewInvitation({ schemaVersion: PROTOCOL_VERSION, token }, signal),
    // It does not change, and asking has a low limit.
    staleTime: Infinity,
  });
  const me = useMe();
  const problem = queryProblem(preview);
  if (hasCode(problem, 'invitation_invalid')) return <Invalid />;
  if (!preview.data) {
    return problem ? <LoadFailure query={preview} problem={problem} /> : <Waiting />;
  }
  const meProblem = queryProblem(me);
  const signedOut = meProblem !== null && isSignedOut(meProblem);
  if (!me.data && !signedOut) {
    return meProblem ? <LoadFailure query={me} problem={meProblem} /> : <Waiting />;
  }
  const { organizationName, email, role, expiresAt } = preview.data;
  return (
    <PageBody narrow title={text.invite.joinTitle(organizationName)}>
      <p>{text.invite.detail(email, role, expiresAt)}</p>
      <Join
        token={token}
        invitation={preview.data}
        mine={signedOut ? null : (me.data?.email ?? null)}
        onAccepted={onAccepted}
      />
    </PageBody>
  );
}

interface JoinProps {
  token: string;
  invitation: InvitationPreviewResponse;
  /** Email of whoever is signed in. */
  mine: string | null;
  onAccepted: () => void;
}

function Join({ token, invitation, mine, onAccepted }: JoinProps) {
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const resetSession = useResetSession();
  const [hasAccount, setHasAccount] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [checked, setChecked] = useState(false);
  const { email } = invitation;

  const credentials = { schemaVersion: PROTOCOL_VERSION, email, password };
  const registration = { ...credentials, displayName, invitationToken: token };
  const invalid: { displayName?: string; password?: string } = mine
    ? {}
    : hasAccount
      ? invalidFields(SignInRequestSchema, credentials, { password: text.auth.passwordEmpty })
      : invalidFields(RegisterRequestSchema, registration, {
          displayName: text.auth.nameInvalid,
          password: text.auth.newPasswordInvalid,
        });
  const errors = checked ? invalid : {};

  const join = useMutation({
    mutationFn: async () => {
      if (!mine) {
        const me = await (hasAccount
          ? api.signIn(SignInRequestSchema.parse(credentials))
          : api.register(RegisterRequestSchema.parse(registration)));
        // From here on there is an account, even if accepting fails.
        queryClient.setQueryData(queryKeys.me, me);
      }
      return api.acceptInvitation({ schemaVersion: PROTOCOL_VERSION, token });
    },
    onSuccess: ({ organization }) => {
      onAccepted();
      queryClient.removeQueries({ queryKey: queryKeys.organizations });
      router.replace(paths.projects(organization.slug));
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.me }),
  });

  const leave = useMutation({
    mutationFn: () => api.signOut(),
    onSuccess: resetSession,
  });

  if (hasCode(join.error, 'already_member')) {
    return (
      <Notice role="alert">
        <p>
          {text.invite.alreadyMember}{' '}
          <Link href={paths.organizations} className={linkClass}>
            {text.organizations.title}
          </Link>
        </p>
      </Notice>
    );
  }
  if (mine && mine !== email) {
    return (
      <>
        <Notice
          tone="warning"
          actions={
            <Button disabled={leave.isPending} onClick={() => leave.mutate()}>
              {text.account.signOut}
            </Button>
          }
        >
          <p>{text.invite.otherAccount(mine, email)}</p>
        </Notice>
        <ChangeProblem error={leave.error} uncertain={text.account.signOutUncertain} />
      </>
    );
  }
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (!join.isPending && Object.keys(invalid).length === 0) join.mutate();
      }}
    >
      {mine ? (
        <p>{text.invite.signedInAs(mine)}</p>
      ) : (
        <>
          <EmailField readOnly value={email} />
          {hasAccount ? null : (
            <Field label={text.auth.name} hint={text.auth.nameHint} error={errors.displayName}>
              {(control) => (
                <TextInput
                  {...control}
                  autoComplete="name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              )}
            </Field>
          )}
          <PasswordField
            key={String(hasAccount)}
            isNew={!hasAccount}
            value={password}
            error={errors.password}
            onChange={setPassword}
          />
        </>
      )}
      <ChangeProblem error={join.error} says={SAYS} uncertain={text.invite.uncertain} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" variant="primary" disabled={join.isPending || join.isSuccess}>
          {join.isPending
            ? text.invite.joining
            : mine
              ? text.invite.join
              : hasAccount
                ? text.invite.signIn
                : text.invite.register}
        </Button>
        {mine ? null : (
          <Button
            variant="quiet"
            disabled={join.isPending}
            className="px-1"
            onClick={() => {
              setHasAccount(!hasAccount);
              setChecked(false);
              join.reset();
            }}
          >
            {hasAccount ? text.invite.needAccount : text.invite.haveAccount}
          </Button>
        )}
      </div>
    </form>
  );
}
