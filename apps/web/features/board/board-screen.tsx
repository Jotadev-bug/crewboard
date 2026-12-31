'use client';

import type { AgentSession, Organization, Run } from '@crewboard/protocol';
import { Notice, Sheet } from '@crewboard/ui';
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
  useProjects,
  useProjectSessions,
} from '../../lib/api/queries';
import { text } from '../../lib/text';
import { OrganizationGate } from '../shell/organization-gate';
import { describeError } from '../shell/errors';
import {
  keepsData,
  LoadFailure,
  RetryButton,
  SignInElsewhere,
  SiteHeader,
  StaleNotice,
} from '../shell/page';
import { Board } from './board';
import { ProblemList } from './notices';
import { ProjectNav } from './project-nav';
import type { BoardRuns, BoardSessions } from './sessions';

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
  const { id: orgId, slug } = organization;
  const board = useBoard(orgId, projectId);
  useFollow(orgId, board.data?.cursor ?? null);
  const settled = !board.isPending;
  const projects = useProjects(orgId, settled);
  const members = useMembers(orgId, settled);
  const sessionList = useProjectSessions(orgId, projectId, settled);
  const sessions = useBoardSessions(sessionList);
  const runList = useProjectRuns(orgId, projectId, settled);
  const runs = useBoardRuns(runList);
  const [listOpen, setListOpen] = useState(false);
  const problem = queryProblem(board);
  const lost = useConnectionLost(board);
  const signedOut = problem !== null && isSignedOut(problem);
  const shown = problem === null || keepsData(problem) ? board.data : undefined;
  const projectName = board.data?.project.name;

  useEffect(() => {
    if (projectName) document.title = `${projectName} | ${text.site.name}`;
  }, [projectName]);

  return (
    <>
      <SiteHeader
        organization={organization}
        actions={
          <button
            type="button"
            onClick={() => setListOpen(true)}
            className="min-h-8 rounded-sm border border-white/50 px-2.5 text-sm md:hidden"
          >
            {text.projects.title}
          </button>
        }
      />
      <div className="flex min-h-0 flex-1">
        <nav
          aria-labelledby="projects-title"
          className="hidden w-52 shrink-0 overflow-y-auto border-r border-line bg-well py-3 md:block"
        >
          <h2 id="projects-title" className="px-4 pb-1.5 text-sm font-semibold">
            {text.projects.title}
          </h2>
          <ProjectNav slug={slug} currentId={projectId} projects={projects} />
        </nav>
        <main className="flex min-w-0 flex-1 flex-col">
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
            <div
              data-stale={lost || signedOut || undefined}
              className="flex min-h-0 flex-1 flex-col"
            >
              <Board
                key={projectId}
                organization={organization}
                board={shown}
                loadedAt={board.dataUpdatedAt}
                members={members.data}
                membersFailed={queryProblem(members) !== null}
                sessions={sessions}
                runs={runs}
              />
            </div>
          ) : (
            <BoardSkeleton />
          )}
        </main>
      </div>
      {listOpen ? (
        <Sheet
          side="left"
          title={text.projects.title}
          closeLabel={text.projects.close}
          onRequestClose={() => setListOpen(false)}
        >
          <nav aria-label={text.projects.title} className="overflow-y-auto py-3">
            <ProjectNav
              slug={slug}
              currentId={projectId}
              projects={projects}
              onNavigate={() => setListOpen(false)}
            />
          </nav>
        </Sheet>
      ) : null}
    </>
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
    <div role="status" className="flex flex-1 gap-3 overflow-hidden px-4 pt-6">
      <span className="sr-only">{text.site.loading}</span>
      {[3, 2, 2, 1].map((cards, column) => (
        <div key={column} aria-hidden="true" className="w-60 shrink-0 animate-pulse">
          <div className="mb-5 h-0.5 bg-line" />
          {Array.from({ length: cards }, (_, card) => (
            <div key={card} className="mb-1.5 h-16 rounded-sm bg-well" />
          ))}
        </div>
      ))}
    </div>
  );
}
