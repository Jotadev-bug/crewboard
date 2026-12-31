'use client';

import {
  type Member,
  type MemberRole,
  type Organization,
  PROTOCOL_VERSION,
} from '@crewboard/protocol';
import { Button, Field, Notice, Select, Sheet } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { queryKeys } from '../../lib/api/queries';
import { assignableRoles } from '../../lib/roles';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { ChangeProblem } from '../shell/page';

export interface MemberSheetProps {
  organization: Organization;
  member: Member;
  members: readonly Member[];
  self: boolean;
  onClose: () => void;
}

export function MemberSheet({ organization, member, members, self, onClose }: MemberSheetProps) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { id: orgId } = organization;
  const { userId, displayName } = member;
  const roles = assignableRoles(organization.role, member.role, self);
  /** Null until the person chooses: whatever it is now. */
  const [chosen, setChosen] = useState<MemberRole | null>(null);
  const [heir, setHeir] = useState('');
  const role = chosen && roles.includes(chosen) ? chosen : member.role;

  /** Also after a failure: it says that what was on screen was not how things are. */
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.members(orgId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.invitations(orgId) });
    if (self) void queryClient.invalidateQueries({ queryKey: queryKeys.organizations });
  };

  const change = useMutation({
    mutationFn: () =>
      api.updateMember(orgId, userId, {
        schemaVersion: PROTOCOL_VERSION,
        expectedRole: member.role,
        role,
      }),
    onSuccess: onClose,
    // The select goes back to the role of now, which is what the person has to look at.
    onError: () => setChosen(null),
    onSettled: reload,
  });

  const remove = useMutation({
    mutationFn: () =>
      api.removeMember(orgId, userId, {
        schemaVersion: PROTOCOL_VERSION,
        // Whoever leaves does not choose for others (rest.md).
        reassignTasksTo: self ? null : heir || null,
      }),
    onSuccess: () => {
      // Nothing of that organization can stay in memory.
      if (self) window.location.replace(paths.organizations);
      else onClose();
    },
    onSettled: reload,
  });

  const busy = change.isPending || remove.isPending || (self && remove.isSuccess);
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Sheet title={displayName} closeLabel={text.form.close} onRequestClose={close}>
      <div className="grid content-start gap-6 overflow-y-auto p-4">
        {roles.length > 0 ? (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && role !== member.role) change.mutate();
            }}
          >
            <Field label={text.members.role} hint={text.roleHint(role)}>
              {(control) => (
                <Select
                  {...control}
                  value={role}
                  disabled={busy}
                  onChange={(event) => {
                    const next = roles.find((candidate) => candidate === event.target.value);
                    if (next) setChosen(next);
                    change.reset();
                  }}
                >
                  {roles.map((candidate) => (
                    <option key={candidate} value={candidate}>
                      {text.role(candidate)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {self ? <p className="text-sm text-muted">{text.members.ownRole}</p> : null}
            {role === 'viewer' && member.role !== 'viewer' ? (
              <Notice tone="warning">
                <p>{text.members.viewerWarning}</p>
              </Notice>
            ) : null}
            <ChangeProblem
              error={change.error}
              says={{ version_conflict: text.members.roleConflict }}
              uncertain={text.members.changeUncertain}
            />
            <Button
              type="submit"
              variant="primary"
              disabled={busy || role === member.role}
              className="justify-self-start"
            >
              {change.isPending ? text.members.saving : text.members.saveRole}
            </Button>
          </form>
        ) : null}
        <section className="grid gap-3 border-t border-line pt-4 first:border-0 first:pt-0">
          <h3 className="font-semibold">
            {self ? text.members.leaveOf : text.members.removeTitle}
          </h3>
          <p>{self ? text.members.leaveBody : text.members.removeBody}</p>
          {self ? null : (
            <Field label={text.members.reassign}>
              {(control) => (
                <Select
                  {...control}
                  value={heir}
                  disabled={busy}
                  onChange={(event) => setHeir(event.target.value)}
                >
                  <option value="">{text.members.unassigned}</option>
                  {members
                    .filter((other) => other.userId !== userId)
                    .map((other) => (
                      <option key={other.userId} value={other.userId}>
                        {other.displayName}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          )}
          <ChangeProblem error={remove.error} uncertain={text.members.changeUncertain} />
          <Button
            disabled={busy}
            onClick={() => remove.mutate()}
            className="justify-self-start text-alarm"
          >
            {self
              ? remove.isPending
                ? text.members.leaving
                : text.members.confirmLeave
              : remove.isPending
                ? text.members.removing
                : text.members.remove}
          </Button>
        </section>
      </div>
    </Sheet>
  );
}
