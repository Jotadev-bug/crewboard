'use client';

import type { Member, Organization } from '@crewboard/protocol';
import { Avatar, Button } from '@crewboard/ui';
import { useState } from 'react';
import { useFollow } from '../../lib/api/live';
import { useMe, useMembers } from '../../lib/api/queries';
import { assignableRoles, canInvite } from '../../lib/roles';
import { text } from '../../lib/text';
import { AppShell } from '../shell/app-shell';
import { OrganizationGate } from '../shell/organization-gate';
import { Loaded, PageBody } from '../shell/page';
import { Invitations } from './invitations';
import { MemberSheet } from './member-sheet';

export function MembersScreen({ slug }: { slug: string }) {
  return (
    <OrganizationGate slug={slug}>
      {(organization) => (
        <AppShell organization={organization} section="members">
          <PageBody title={text.members.title}>
            <Members organization={organization} />
          </PageBody>
        </AppShell>
      )}
    </OrganizationGate>
  );
}

function Members({ organization }: { organization: Organization }) {
  useFollow(organization.id);
  const members = useMembers(organization.id);
  const me = useMe();
  const [openId, setOpenId] = useState<string | null>(null);
  const invites = canInvite(organization.role);
  return (
    <>
      {invites ? null : <p className="text-sm text-muted">{text.members.adminsOnly}</p>}
      <Loaded query={members}>
        {(all) => {
          const open = all.find(({ userId }) => userId === openId);
          return (
            <>
              <ul className="divide-y divide-line rounded-md border border-line bg-surface px-4">
                {all.map((member) => (
                  <Row
                    key={member.userId}
                    member={member}
                    self={member.userId === me.data?.id}
                    actor={organization.role}
                    onOpen={() => setOpenId(member.userId)}
                  />
                ))}
              </ul>
              {open ? (
                <MemberSheet
                  organization={organization}
                  member={open}
                  members={all}
                  self={open.userId === me.data?.id}
                  onClose={() => setOpenId(null)}
                />
              ) : null}
            </>
          );
        }}
      </Loaded>
      {invites ? <Invitations organization={organization} /> : null}
    </>
  );
}

function Row({
  member,
  self,
  actor,
  onOpen,
}: {
  member: Member;
  self: boolean;
  actor: Organization['role'];
  onOpen: () => void;
}) {
  const { displayName, email, role, joinedAt } = member;
  const manages = assignableRoles(actor, role, self).length > 0;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <Avatar large name={displayName} />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p className="font-semibold">
          {displayName} {self ? <span className="font-normal">({text.members.you})</span> : null}
        </p>
        <p className="text-sm text-muted">
          {email ? <>{email}. </> : null}
          {text.members.joined(joinedAt)}
        </p>
      </div>
      <div className="flex items-center gap-3 text-sm">
        <span>{text.role(role)}</span>
        {manages || self ? (
          <Button
            aria-label={manages ? text.members.manageOf(displayName) : text.members.leaveOf}
            onClick={onOpen}
          >
            {manages ? text.members.manage : text.members.leave}
          </Button>
        ) : actor === 'admin' ? (
          <span className="text-muted">{text.members.ownersOnly}</span>
        ) : null}
      </div>
    </li>
  );
}
