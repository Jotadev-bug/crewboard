'use client';

import type { Host, Member, Organization } from '@crewboard/protocol';
import { Button, HostIcon, Notice } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { useFollow } from '../../lib/api/live';
import { queryKeys, useHosts, useMe, useMembers } from '../../lib/api/queries';
import { canPairHosts, canRevokeHost } from '../../lib/roles';
import { text } from '../../lib/text';
import { useNow } from '../board/use-now';
import { AppShell } from '../shell/app-shell';
import { OrganizationGate } from '../shell/organization-gate';
import { ChangeProblem, Loaded, PageBody } from '../shell/page';
import { SimulatedTag } from '../board/task-agent';
import { HostControl } from './host-control';
import { HostStatusLine } from './host-status';
import { PairHost } from './pair-host';

export function HostsScreen({ slug }: { slug: string }) {
  return (
    <OrganizationGate slug={slug}>
      {(organization) => (
        <AppShell organization={organization} section="hosts">
          <PageBody title={text.hosts.title}>
            <Hosts organization={organization} />
          </PageBody>
        </AppShell>
      )}
    </OrganizationGate>
  );
}

function Hosts({ organization }: { organization: Organization }) {
  const { id: orgId, role } = organization;
  useFollow(orgId);
  const hosts = useHosts(orgId);
  const members = useMembers(orgId);
  const me = useMe();
  const now = useNow(15_000);
  const pairs = canPairHosts(role);
  return (
    <>
      <div className="grid gap-1 text-sm text-muted">
        <p>{text.hosts.body}</p>
        {pairs ? null : <p>{text.hosts.viewer}</p>}
        {role === 'member' ? <p>{text.hosts.ownOnly}</p> : null}
      </div>
      <Loaded query={hosts}>
        {(all) =>
          all.length === 0 ? (
            <p>
              {text.hosts.empty} {pairs ? text.hosts.emptyPair : null}
            </p>
          ) : (
            <ul className="grid gap-3.5">
              {all.map((host) => (
                <Row
                  key={host.id}
                  organization={organization}
                  host={host}
                  members={members.data}
                  own={host.ownerUserId === me.data?.id}
                  now={now}
                />
              ))}
            </ul>
          )
        }
      </Loaded>
      {pairs ? <PairHost organization={organization} /> : null}
      <p className="text-sm text-muted">{text.hosts.passwords}</p>
    </>
  );
}

function Row({
  organization: { id: orgId, role },
  host,
  members,
  own,
  now,
}: {
  organization: Organization;
  host: Host;
  members: readonly Member[] | undefined;
  own: boolean;
  now: number;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const { id, label, status, lastSeenAt, mode, adapters, control } = host;
  const online = status === 'online';
  const owner = members?.find(({ userId }) => userId === host.ownerUserId)?.displayName;
  const revoke = useMutation({
    mutationFn: () => api.revokeHost(orgId, id),
    // Pending until the list is loaded again: a revoked host is no longer in it.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.hosts(orgId) });
      setAsking(false);
    },
  });
  return (
    <li className="grid gap-3 rounded-md border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 className="flex items-center gap-2.5 text-lg font-semibold">
            <HostIcon />
            {label}
          </h2>
          <HostStatusLine host={host} now={now} />
          <p className="text-sm text-muted">
            {owner ? text.hosts.owner(owner) : null} {text.hosts.detail(host)}
          </p>
        </div>
        {canRevokeHost(role, own) && !asking ? (
          <Button aria-label={text.hosts.revokeOf(label)} onClick={() => setAsking(true)}>
            {text.hosts.revoke}
          </Button>
        ) : null}
      </div>
      {/* Before the first signal nothing is known, which is not the same as having nothing. */}
      {lastSeenAt === null ? null : (
        <div className="grid gap-1 border-t border-line pt-3 text-sm text-muted [overflow-wrap:anywhere]">
          {online ? null : <p>{text.hosts.offlineHint}</p>}
          {mode ? <p>{text.hosts.mode(mode)}</p> : null}
          {adapters.length === 0 ? <p>{text.hosts.noAdapters}</p> : null}
          {adapters.map((adapter) => (
            <p key={adapter.adapterType}>
              {adapter.simulated ? (
                <>
                  <SimulatedTag />{' '}
                </>
              ) : null}
              {text.hosts.adapter(adapter)}
            </p>
          ))}
          {mode === 'control' && !control?.length ? <p>{text.hosts.noControl}</p> : null}
          {control?.map((entry) => (
            <p key={entry.repositoryRef}>
              {text.hosts.control(entry)} {own ? null : text.hosts.allowedToMe(entry.allowedToMe)}
            </p>
          ))}
        </div>
      )}
      <HostControl
        orgId={orgId}
        role={role}
        host={host}
        own={own}
        owner={owner}
        members={members}
      />
      {asking ? (
        <Notice
          tone="warning"
          role="alert"
          title={text.hosts.revokeConfirm(label)}
          actions={
            <>
              <Button autoFocus disabled={revoke.isPending} onClick={() => setAsking(false)}>
                {text.form.cancel}
              </Button>
              <Button variant="primary" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
                {revoke.isPending ? text.hosts.revoking : text.hosts.revoke}
              </Button>
            </>
          }
        >
          <p>{text.hosts.revokeBody}</p>
        </Notice>
      ) : null}
      {revoke.isPending ? null : (
        <ChangeProblem error={revoke.error} uncertain={text.hosts.revokeUncertain} />
      )}
    </li>
  );
}
