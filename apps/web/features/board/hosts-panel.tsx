'use client';

import {
  type AgentSession,
  type Host,
  isSessionCurrent,
  type Member,
  type Organization,
} from '@crewboard/protocol';
import { Avatar, cx, HostIcon, Notice } from '@crewboard/ui';
import Link from 'next/link';
import { queryProblem, useConnectionLost, useHosts } from '../../lib/api/queries';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { describeError } from '../shell/errors';
import { HostStatusLine } from '../hosts/host-status';
import { keepsData, RetryButton } from '../shell/page';
import { type BoardSessions, needsAttention } from './sessions';
import { SimulatedTag } from './task-agent';

export interface HostsPanelProps {
  organization: Organization;
  members: readonly Member[] | undefined;
  sessions: BoardSessions;
  /** After the board (rest.md, loading order). */
  enabled: boolean;
  /** The board already says that the page is old. */
  boardOld: boolean;
  now: number;
}

/** Beside the board, where there is room. The page of the hosts has everything about them. */
export function HostsPanel({
  organization,
  members,
  sessions,
  enabled,
  boardOld,
  now,
}: HostsPanelProps) {
  const hosts = useHosts(organization.id, enabled);
  const problem = queryProblem(hosts);
  const lost = useConnectionLost(hosts) || problem !== null;
  const shown = problem === null || keepsData(problem) ? hosts.data : undefined;
  return (
    <aside
      aria-labelledby="hosts-panel-title"
      data-stale={lost || undefined}
      className="hidden w-76 shrink-0 content-start gap-3.5 overflow-y-auto border-l border-line p-3 pt-6 min-[85rem]:grid"
    >
      <h2 id="hosts-panel-title" className="px-2 pb-2 text-lg font-semibold">
        <Link href={paths.hosts(organization.slug)} className="hover:underline">
          {text.hosts.title}
        </Link>
      </h2>
      {problem && !(boardOld && shown) ? (
        <Notice tone="warning" actions={<RetryButton query={hosts} />}>
          <p>
            {text.hosts.panelFailed} {describeError(problem)}
          </p>
        </Notice>
      ) : null}
      {!shown ? (
        problem ? null : (
          <p role="status" className="px-2 text-sm text-muted">
            {text.site.loading}
          </p>
        )
      ) : shown.length === 0 ? (
        <p className="px-2 text-sm text-muted">{text.hosts.empty}</p>
      ) : (
        <ul className="grid gap-3.5">
          {shown.map((host) => (
            <PanelHost
              key={host.id}
              host={host}
              owner={members?.find(({ userId }) => userId === host.ownerUserId)?.displayName}
              agents={
                sessions.byTask &&
                [...sessions.byTask.values()].filter((session) => session.host.id === host.id)
              }
              lost={lost}
              agentsLost={sessions.lost}
              now={now}
            />
          ))}
        </ul>
      )}
    </aside>
  );
}

function PanelHost({
  host,
  owner,
  agents,
  lost,
  agentsLost,
  now,
}: {
  host: Host;
  owner: string | undefined;
  /** Undefined: it is not known, which is not the same as having none. */
  agents: AgentSession[] | undefined;
  lost: boolean;
  agentsLost: boolean;
  now: number;
}) {
  return (
    <li className="rounded-md border border-line bg-surface p-4 [overflow-wrap:anywhere] in-data-stale:grayscale">
      <h3 className="flex items-center gap-3 font-semibold">
        <span className="grid w-9 shrink-0 place-items-center">
          <HostIcon />
        </span>
        {host.label}
      </h3>
      <div className="mt-2 flex items-center gap-3">
        <Avatar large name={owner ?? null} />
        <div className="min-w-0 text-sm">
          {owner ? <p>{owner}</p> : null}
          <HostStatusLine host={host} now={now} lost={lost} short />
        </div>
      </div>
      <div className="mt-3 grid gap-1 border-t border-line pt-3 text-sm">
        {!agents ? (
          <p className="text-muted">{text.hosts.agentsUnknown}</p>
        ) : agents.length === 0 ? (
          <p className="text-muted">{text.hosts.noAgentsHere}</p>
        ) : (
          agents.map((session) => (
            <p key={session.id} title={session.task?.title}>
              {text.agent.name(session.agentType)} ·{' '}
              <span className={cx(needsAttention(session) ? 'text-alarm' : 'text-muted')}>
                {agentsLost || !isSessionCurrent(session) ? `${text.agent.lastKnown} ` : null}
                {text.agent.state(session)}
              </span>{' '}
              {session.adapter.simulated ? <SimulatedTag /> : null}
            </p>
          ))
        )}
      </div>
    </li>
  );
}
