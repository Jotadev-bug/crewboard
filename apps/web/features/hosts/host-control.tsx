'use client';

import {
  type CommandKind,
  CommandKindSchema,
  type Host,
  type HostGrant,
  type HostGrantListResponse,
  type Member,
  type MemberRole,
  PROTOCOL_VERSION,
} from '@crewboard/protocol';
import { Button, Field, Notice, Select } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useApi } from '../../lib/api/context';
import { queryKeys, useHostGrants } from '../../lib/api/queries';
import { canGrantControl, canRemoveGrants } from '../../lib/roles';
import { text } from '../../lib/text';
import { FormSheet } from '../shell/form-sheet';
import { ChangeProblem, Loaded } from '../shell/page';

type PersonGrant = HostGrantListResponse['grants'][number];

interface HostControlProps {
  orgId: string;
  role: MemberRole;
  host: Host;
  own: boolean;
  owner: string | undefined;
  members: readonly Member[] | undefined;
}

/** Who else can ask for something in a host. Read only when it is opened: there may be many hosts. */
export function HostControl(props: HostControlProps) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="text-sm [overflow-wrap:anywhere]"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="w-fit cursor-pointer font-semibold text-ink">{text.grants.title}</summary>
      {open ? <Grants {...props} /> : null}
    </details>
  );
}

function Grants(props: HostControlProps) {
  const { orgId, role, host, own, owner, members } = props;
  const grants = useHostGrants(orgId, host.id);
  /** The person whose grants are being changed. `null`: still to be chosen. */
  const [editing, setEditing] = useState<{ userId: string | null } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const gives = canGrantControl(role, own);
  const candidates = members?.filter(
    (member) => member.role !== 'viewer' && member.userId !== host.ownerUserId,
  );
  return (
    <div ref={container} tabIndex={-1} className="grid gap-2 pt-2">
      <p className="text-muted">{text.grants.policy}</p>
      {gives ? null : <p className="text-muted">{text.grants.owner(owner)}</p>}
      <Loaded query={grants}>
        {(all) => {
          const people = new Map<string, PersonGrant[]>();
          for (const grant of all) {
            people.set(grant.userId, [...(people.get(grant.userId) ?? []), grant]);
          }
          return (
            <>
              {people.size === 0 ? (
                <p>{text.grants.empty}</p>
              ) : (
                <ul className="divide-y divide-line rounded-md border border-line bg-surface px-4">
                  {[...people].map(([userId, list]) => (
                    <Person
                      key={userId}
                      orgId={orgId}
                      hostId={host.id}
                      grants={list}
                      onChange={
                        gives && candidates?.some((member) => member.userId === userId)
                          ? () => setEditing({ userId })
                          : null
                      }
                      removable={canRemoveGrants(role, own)}
                      onRemoved={() => container.current?.focus()}
                    />
                  ))}
                </ul>
              )}
              {!gives ? null : !host.control?.length ? (
                <p className="text-muted">{text.grants.noRepositories}</p>
              ) : candidates?.length === 0 ? (
                <p className="text-muted">{text.grants.nobody}</p>
              ) : (
                <Button
                  className="justify-self-start"
                  aria-label={text.grants.giveOf(host.label)}
                  disabled={!candidates}
                  onClick={() => setEditing({ userId: null })}
                >
                  {text.grants.give}
                </Button>
              )}
              {editing && candidates ? (
                <GrantSheet
                  orgId={orgId}
                  host={host}
                  candidates={candidates}
                  grants={all}
                  initialUserId={editing.userId}
                  onClose={() => {
                    setEditing(null);
                    container.current?.focus();
                  }}
                />
              ) : null}
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

const SAYS = {
  forbidden: text.grants.forbidden,
  limit_reached: text.grants.limit,
};

/** Sends every grant of one person: an empty list takes them away. */
function useSetGrants(orgId: string, hostId: string, onSuccess: () => void) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, grants }: { userId: string; grants: HostGrant[] }) =>
      api.setHostGrants(orgId, hostId, userId, { schemaVersion: PROTOCOL_VERSION, grants }),
    // Pending until the list is loaded again.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.hostGrants(orgId, hostId) }),
    onSuccess,
  });
}

function Person({
  orgId,
  hostId,
  grants,
  onChange,
  removable,
  onRemoved,
}: {
  orgId: string;
  hostId: string;
  grants: readonly PersonGrant[];
  onChange: (() => void) | null;
  removable: boolean;
  onRemoved: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const { userId, displayName } = grants[0]!;
  const remove = useSetGrants(orgId, hostId, onRemoved);
  return (
    <li className="grid gap-2 py-2">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="font-semibold">{displayName}</p>
          {grants.map(({ repositoryRef, allowed }) => (
            <p key={repositoryRef}>{text.grants.item(repositoryRef, allowed)}</p>
          ))}
        </div>
        {asking ? null : (
          <div className="flex gap-2">
            {onChange ? (
              <Button aria-label={text.grants.changeOf(displayName)} onClick={onChange}>
                {text.grants.change}
              </Button>
            ) : null}
            {removable ? (
              <Button
                aria-label={text.grants.removeOf(displayName)}
                onClick={() => {
                  remove.reset();
                  setAsking(true);
                }}
              >
                {text.grants.remove}
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {asking ? (
        <Notice
          tone="warning"
          role="alert"
          title={text.grants.removeConfirm(displayName)}
          actions={
            <>
              <Button autoFocus disabled={remove.isPending} onClick={() => setAsking(false)}>
                {text.form.cancel}
              </Button>
              <Button
                variant="primary"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate({ userId, grants: [] }, { onSettled: () => setAsking(false) })
                }
              >
                {remove.isPending ? text.grants.removing : text.grants.remove}
              </Button>
            </>
          }
        >
          <p>{text.grants.removeBody}</p>
        </Notice>
      ) : null}
      {remove.isPending ? null : (
        <ChangeProblem error={remove.error} says={SAYS} uncertain={text.grants.uncertain} />
      )}
    </li>
  );
}

/** `repository kind`. A repository name has no spaces. */
const keyOf = (repositoryRef: string, kind: CommandKind) => `${repositoryRef} ${kind}`;

const chosenOf = (grants: readonly PersonGrant[], userId: string | null): ReadonlySet<string> =>
  new Set(
    grants
      .filter((grant) => grant.userId === userId)
      .flatMap(({ repositoryRef, allowed }) => allowed.map((kind) => keyOf(repositoryRef, kind))),
  );

const toggled = (keys: ReadonlySet<string>, key: string): ReadonlySet<string> =>
  new Set(keys.has(key) ? [...keys].filter((other) => other !== key) : [...keys, key]);

function GrantSheet({
  orgId,
  host,
  candidates,
  grants,
  initialUserId,
  onClose,
}: {
  orgId: string;
  host: Host;
  candidates: readonly Member[];
  grants: readonly PersonGrant[];
  initialUserId: string | null;
  onClose: () => void;
}) {
  const [userId, setUserId] = useState(initialUserId);
  // As it was on opening: the list is read again meanwhile, and what is chosen has to stay.
  const [before, setBefore] = useState(() => chosenOf(grants, initialUserId));
  const [chosen, setChosen] = useState(before);
  const [checked, setChecked] = useState(false);
  const save = useSetGrants(orgId, host.id, onClose);
  const control = host.control ?? [];
  // Also the ones that the machine no longer allows, or they would be lost without saying so.
  const repositories = [
    ...new Set([
      ...control.map(({ repositoryRef }) => repositoryRef),
      ...[...before].map((key) => key.split(' ')[0]!),
    ]),
  ];
  const dirty = chosen.size !== before.size || [...chosen].some((key) => !before.has(key));
  const nothing = chosen.size === 0 && before.size === 0;
  return (
    <FormSheet
      title={text.grants.giveOf(host.label)}
      dirty={dirty}
      busy={save.isPending}
      onClose={onClose}
      onSubmit={() => {
        setChecked(true);
        if (userId === null || nothing) return;
        if (!dirty) return onClose();
        save.mutate({
          userId,
          grants: repositories.flatMap((repositoryRef) => {
            const allowed = CommandKindSchema.options.filter((kind) =>
              chosen.has(keyOf(repositoryRef, kind)),
            );
            return allowed.length > 0 ? [{ repositoryRef, allowed }] : [];
          }),
        });
      }}
      notice={
        <>
          <Notice tone="warning" title={text.grants.warningTitle}>
            <p>{text.grants.warning}</p>
          </Notice>
          {save.isPending ? null : (
            <ChangeProblem error={save.error} says={SAYS} uncertain={text.grants.uncertain} />
          )}
        </>
      }
      submit={
        <Button type="submit" variant="primary" disabled={save.isPending}>
          {save.isPending ? text.grants.saving : text.grants.save}
        </Button>
      }
    >
      <Field
        label={text.grants.person}
        error={checked && userId === null ? text.grants.personMissing : undefined}
      >
        {(field) => (
          <Select
            {...field}
            data-autofocus=""
            value={userId ?? ''}
            disabled={save.isPending}
            onChange={(event) => {
              const next = event.target.value || null;
              const current = chosenOf(grants, next);
              save.reset();
              setUserId(next);
              setBefore(current);
              setChosen(current);
            }}
          >
            <option value="">{text.grants.choosePerson}</option>
            {candidates.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {repositories.map((repositoryRef) => {
        const policy = control.find((entry) => entry.repositoryRef === repositoryRef);
        return (
          <fieldset key={repositoryRef} disabled={save.isPending} className="grid min-w-0 gap-1">
            <legend className="mb-1 text-sm font-semibold [overflow-wrap:anywhere]">
              {repositoryRef}
            </legend>
            {CommandKindSchema.options.map((kind) => {
              const key = keyOf(repositoryRef, kind);
              return (
                <label key={kind} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={chosen.has(key)}
                    onChange={() => setChosen(toggled(chosen, key))}
                    className="mt-[3px] shrink-0 accent-accent"
                  />
                  <span>
                    {text.grants.kind(kind)}
                    {policy?.allowed.includes(kind) ? null : (
                      <span className="text-muted"> ({text.grants.notAllowedNow})</span>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>
        );
      })}
      {checked && nothing ? (
        <p role="alert" className="text-sm text-alarm">
          {text.grants.nothingChosen}
        </p>
      ) : null}
    </FormSheet>
  );
}
