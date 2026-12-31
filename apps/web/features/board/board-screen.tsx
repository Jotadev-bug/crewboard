'use client';

import type { AgentSession, Organization, Run } from '@crewboard/protocol';
import { Notice } from '@crewboard/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { isSignedOut } from '../../lib/api/errors';
import { useFollow } from '../../lib/api/live';
import {
  queryProblem,
  useBoard,
  useConnectionLost,
  useMembers,
  useProjectRuns,
  useProjectSessions,
} from '../../lib/api/queries';
import { text } from '../../lib/text';
import { AppShell } from '../shell/app-shell';
import { OrganizationGate } from '../shell/organization-gate';
import { describeError } from '../shell/errors';
import { keepsData, LoadFailure, RetryButton, SignInElsewhere, StaleNotice } from '../shell/page';
import { Board } from './board';
import { HostsPanel } from './hosts-panel';
import { ProblemList } from './notices';
import type { BoardRuns, BoardSessions } from './sessions';
import { useNow } from './use-now';

export interface BoardScreenProps {
  slug: string;
  projectId: string;
}

export function BoardScreen({ slug, projectId }: BoardScreenProps) {
  return (
    <OrganizationGate
      slug={slug}
      loading={<BoardSkeleton />}
      notices={
        <Notices>
          <ProblemList board={null} />
        </Notices>
      }
    >
      {(organization) => <Workspace organization={organization} projectId={projectId} />}
    </OrganizationGate>
  );
}

function Workspace({ organization, projectId }: { organization: Organization; projectId: string }) {
  const { id: orgId } = organization;
  const board = useBoard(orgId, projectId);
  useFollow(orgId, board.data?.cursor ?? null);
  const settled = !board.isPending;
  const members = useMembers(orgId, settled);
  const sessionList = useProjectSessions(orgId, projectId, settled);
  const sessions = useBoardSessions(sessionList);
  const runList = useProjectRuns(orgId, projectId, settled);
  const runs = useBoardRuns(runList);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const now = useNow(15_000);
  const problem = queryProblem(board);
  const lost = useConnectionLost(board);
  const signedOut = problem !== null && isSignedOut(problem);
  const shown = problem === null || keepsData(problem) ? board.data : undefined;
  const projectName = board.data?.project.name;

  useEffect(() => {
    if (projectName) document.title = `${projectName} | ${text.site.name}`;
  }, [projectName]);

  return (
    <AppShell
      organization={organization}
      section="board"
      project={{ id: projectId, name: projectName ?? '' }}
      ready={settled}
      tools={
        <div
          ref={setTools}
          className="order-last w-full empty:hidden xl:order-none xl:w-auto xl:min-w-0 xl:flex-1"
        />
      }
    >
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Notices>
          {shown ? <StaleNotice query={board} /> : null}
          {/* When everything fails, one notice is enough. */}
          {shown && !lost && !signedOut ? (
            <>
              <PartNotice
                query={sessionList}
                title={text.agent.failedTitle}
                empty={text.agent.failedEmpty}
              />
              <PartNotice
                query={runList}
                title={text.run.failedTitle}
                empty={text.run.failedEmpty}
              />
            </>
          ) : null}
          <ProblemList board={shown ? { projectId, loadedAt: board.dataUpdatedAt } : null} />
        </Notices>
        {problem && !shown ? (
          <LoadFailure query={board} problem={problem} project />
        ) : shown ? (
          <div data-stale={lost || signedOut || undefined} className="flex min-h-0 flex-1 flex-col">
            <Board
              key={projectId}
              organization={organization}
              board={shown}
              loadedAt={board.dataUpdatedAt}
              members={members.data}
              membersFailed={queryProblem(members) !== null}
              sessions={sessions}
              runs={runs}
              tools={tools}
            />
          </div>
        ) : (
          <BoardSkeleton />
        )}
      </main>
      {shown ? (
        <HostsPanel
          organization={organization}
          members={members.data}
          sessions={sessions}
          enabled={settled}
          boardOld={lost || signedOut}
          now={now}
        />
      ) : null}
    </AppShell>
  );
}

function useBoardSessions(query: UseQueryResult<AgentSession[]>): BoardSessions {
  const lost = useConnectionLost(query);
  const problem = queryProblem(query);
  const list = problem === null || keepsData(problem) ? query.data : undefined;
  const byTask = useMemo(
    () =>
      list &&
      new Map(list.flatMap((session) => (session.task ? [[session.task.id, session]] : []))),
    [list],
  );
  return {
    byTask,
    loadedAt: query.dataUpdatedAt,
    failed: problem !== null,
    lost: lost || problem !== null,
  };
}

function useBoardRuns(query: UseQueryResult<Run[]>): BoardRuns {
  const lost = useConnectionLost(query);
  const problem = queryProblem(query);
  const list = problem === null || keepsData(problem) ? query.data : undefined;
  const byTask = useMemo(() => list && new Map(list.map((run) => [run.taskId, run])), [list]);
  return { byTask, lost: lost || problem !== null };
}

/** Without it, a board without agents or runs would look like nobody is working. */
function PartNotice({
  query,
  title,
  empty,
}: {
  query: UseQueryResult<unknown>;
  title: string;
  empty: string;
}) {
  const problem = queryProblem(query);
  if (!problem) return null;
  const kept = query.data !== undefined && keepsData(problem);
  return (
    <Notice
      tone="warning"
      title={title}
      actions={
        <>
          {isSignedOut(problem) ? <SignInElsewhere /> : null}
          <RetryButton query={query} />
        </>
      }
    >
      <p>
        {describeError(problem)} {kept ? text.agent.failedStale(query.dataUpdatedAt) : empty}
      </p>
    </Notice>
  );
}

const Notices = ({ children }: { children: ReactNode }) => (
  <div className="mx-4 mt-3 grid gap-2 empty:hidden">{children}</div>
);

/** Same shape as the board, without inventing content. */
function BoardSkeleton() {
  return (
    <div role="status" className="flex flex-1 gap-3 overflow-hidden px-6 pt-6">
      <span className="sr-only">{text.site.loading}</span>
      {[3, 2, 2, 1].map((cards, column) => (
        <div key={column} aria-hidden="true" className="w-39 shrink-0 animate-pulse">
          <div className="mb-4 h-5 w-2/3 rounded-xs bg-well" />
          {Array.from({ length: cards }, (_, card) => (
            <div key={card} className="mb-2.5 h-36 rounded-md bg-well" />
          ))}
        </div>
      ))}
    </div>
  );
}
