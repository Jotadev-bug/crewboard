'use client';

import {
  CreateInvitationRequestSchema,
  type CreateInvitationResponse,
  type Invitation,
  MANAGEABLE_ROLES,
  type MemberRole,
  type Organization,
  PROTOCOL_VERSION,
} from '@crewboard/protocol';
import { Button, Field, Notice, Select, TextInput } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { queryKeys, useInvitations } from '../../lib/api/queries';
import { text } from '../../lib/text';
import { useNow } from '../board/use-now';
import { EmailField } from '../auth/fields';
import { invalidFields } from '../shell/errors';
import { ChangeProblem, Loaded, Section } from '../shell/page';

export function Invitations({ organization }: { organization: Organization }) {
  const invitations = useInvitations(organization.id, true);
  return (
    <>
      <Invite organization={organization} />
      <Section title={text.invitations.title}>
        <Loaded query={invitations}>
          {(all) =>
            all.length === 0 ? (
              <p className="text-sm text-muted">{text.invitations.empty}</p>
            ) : (
              <ul className="divide-y divide-line rounded-md border border-line bg-surface px-4">
                {all.map((invitation) => (
                  <Row key={invitation.id} organization={organization} invitation={invitation} />
                ))}
              </ul>
            )
          }
        </Loaded>
      </Section>
    </>
  );
}

function Invite({ organization }: { organization: Organization }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<MemberRole>('member');
  const [checked, setChecked] = useState(false);
  const body = { schemaVersion: PROTOCOL_VERSION, email, role };
  const invalid = invalidFields(CreateInvitationRequestSchema, body, {
    email: text.auth.emailInvalid,
  });
  const invite = useMutation({
    mutationFn: () =>
      api.createInvitation(organization.id, CreateInvitationRequestSchema.parse(body)),
    onSuccess: () => {
      setEmail('');
      setChecked(false);
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.invitations(organization.id) }),
  });
  return (
    <Section title={text.invitations.inviteTitle}>
      <p>{text.invitations.inviteBody}</p>
      <form
        noValidate
        className="grid items-start gap-3 sm:grid-cols-[1fr_12rem_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!invite.isPending && Object.keys(invalid).length === 0) invite.mutate();
        }}
      >
        <EmailField
          guest
          value={email}
          error={checked ? invalid.email : undefined}
          onChange={setEmail}
        />
        <Field label={text.members.role} hint={text.roleHint(role)}>
          {(control) => (
            <Select
              {...control}
              value={role}
              onChange={(event) => {
                const next = MANAGEABLE_ROLES[organization.role].find(
                  (candidate) => candidate === event.target.value,
                );
                if (next) setRole(next);
              }}
            >
              {MANAGEABLE_ROLES[organization.role].map((candidate) => (
                <option key={candidate} value={candidate}>
                  {text.role(candidate)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button
          type="submit"
          variant="primary"
          disabled={invite.isPending}
          className="justify-self-start sm:mt-6"
        >
          {invite.isPending ? text.invitations.inviting : text.invitations.invite}
        </Button>
      </form>
      <ChangeProblem
        error={invite.error}
        says={{ limit_reached: text.invitations.limit }}
        uncertain={text.invitations.uncertain}
      />
      {invite.data ? <InviteLink key={invite.data.invitation.id} created={invite.data} /> : null}
    </Section>
  );
}

/** Shown once: the API only keeps its hash. */
function InviteLink({ created }: { created: CreateInvitationResponse }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      // Undefined without https, except on localhost.
      await navigator.clipboard.writeText(created.acceptUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Notice
      title={text.invitations.linkTitle(created.invitation.email)}
      actions={
        <Button onClick={() => void copy()}>
          {copied ? text.invitations.copied : text.invitations.copy}
        </Button>
      }
    >
      <p>{text.invitations.linkBody}</p>
      <TextInput
        readOnly
        aria-label={text.invitations.link}
        value={created.acceptUrl}
        onFocus={(event) => event.target.select()}
        className="my-1"
      />
      {copied === false ? <p className="text-alarm">{text.invitations.copyFailed}</p> : null}
    </Notice>
  );
}

function Row({ organization, invitation }: { organization: Organization; invitation: Invitation }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const { id, email, role, expiresAt } = invitation;
  const revoke = useMutation({
    mutationFn: () => api.revokeInvitation(organization.id, id),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.invitations(organization.id) }),
  });
  return (
    <li className="grid gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p>{email}</p>
          <p className="text-sm text-muted">
            {text.invitations.detail(role, expiresAt, Date.parse(expiresAt) <= now)}
          </p>
        </div>
        {MANAGEABLE_ROLES[organization.role].includes(role) ? (
          <Button
            aria-label={text.invitations.revokeOf(email)}
            disabled={revoke.isPending}
            onClick={() => revoke.mutate()}
          >
            {text.invitations.revoke}
          </Button>
        ) : (
          <span className="text-sm text-muted">{text.members.ownersOnly}</span>
        )}
      </div>
      <ChangeProblem error={revoke.error} uncertain={text.members.changeUncertain} />
    </li>
  );
}
