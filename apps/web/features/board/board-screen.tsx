'use client';

import type { Organization } from '@crewboard/protocol';
import { Button, Notice, Sheet } from '@crewboard/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { ApiError, isSignedOut, isTemporary } from '../../lib/api/errors';
import {
  queryProblem,
  useBoard,
  useConnectionLost,
  useMembers,
  useOrganizations,
  useProjects,
} from '../../lib/api/queries';
import { text } from '../../lib/text';
import { Board } from './board';
import { ProblemList } from './notices';
import { ProjectNav } from './project-nav';
import { describeError } from './use-board-changes';

export interface BoardScreenProps {
  slug: string;
  projectId: string;
}

/** The data on screen is still worth showing, as old. */
const keepsData = (problem: Error) => isTemporary(problem) || isSignedOut(problem);

export function BoardScreen({ slug, projectId }: BoardScreenProps) {
  const organizations = useOrganizations();
  const problem = queryProblem(organizations);
  const organization = organizations.data?.find((candidate) => candidate.slug === slug);

  if (organization && (!problem || keepsData(problem))) {
    return <Workspace organization={organization} projectId={projectId} />;
  }
  return (
    <TopBar>
      <main className="flex min-h-0 flex-1 flex-col">
        <Notices>
          <ProblemList board={null} />
        </Notices>
        {problem && (!organizations.data || !isTemporary(problem)) ? (
          <LoadFailure query={organizations} problem={problem} />
        ) : !organizations.data ? (
          <BoardSkeleton />
        ) : organizations.data.length === 0 ? (
          <Message title={text.load.noOrganizationsTitle}>{text.load.noOrganizationsBody}</Message>
        ) : (
          <Message title={text.load.organizationMissingTitle}>
            {text.load.organizationMissingBody}
          </Message>
        )}
      </main>
    </TopBar>
  );
}

function Workspace({ organization, projectId }: { organization: Organization; projectId: string }) {
  const { id: orgId, slug } = organization;
  const board = useBoard(orgId, projectId);
  const settled = !board.isPending;
  const projects = useProjects(orgId, settled);
  const members = useMembers(orgId, settled);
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
    <TopBar
      organization={organization.name}
      actions={
        <button
          type="button"
          onClick={() => setListOpen(true)}
          className="min-h-8 rounded-sm border border-white/50 px-2.5 text-sm md:hidden"
        >
          {text.projects.title}
        </button>
      }
    >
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
            {shown && (signedOut || lost) ? (
              <Notice
                tone="warning"
                title={signedOut ? text.load.signedOutTitle : text.connection.title}
                actions={<RetryButton query={board} />}
              >
                <p>
                  {signedOut
                    ? text.load.signedOutStale(board.dataUpdatedAt)
                    : text.connection.stale(board.dataUpdatedAt)}
                </p>
              </Notice>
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
    </TopBar>
  );
}

function TopBar({
  organization,
  actions,
  children,
}: {
  organization?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <header className="on-petrol flex min-h-11 items-center justify-between gap-4 bg-petrol px-4 text-white">
        <p className="flex min-w-0 items-baseline gap-3">
          <span className="font-semibold tracking-tight">{text.site.name}</span>
          <span className="truncate text-sm text-white/80">{organization}</span>
        </p>
        {actions}
      </header>
      {children}
    </>
  );
}

const Notices = ({ children }: { children: ReactNode }) => (
  <div className="mx-4 mt-3 grid gap-2 empty:hidden">{children}</div>
);

function RetryButton({ query }: { query: UseQueryResult<unknown> }) {
  return (
    <Button onClick={() => void query.refetch({ cancelRefetch: true })}>{text.error.retry}</Button>
  );
}

function LoadFailure({
  query,
  problem,
  project = false,
}: {
  query: UseQueryResult<unknown>;
  problem: Error;
  project?: boolean;
}) {
  const code = problem instanceof ApiError ? problem.code : null;
  if (isSignedOut(problem)) {
    return <Message title={text.load.signedOutTitle}>{text.load.signedOutBody}</Message>;
  }
  if (code === 'not_found' && project) {
    return <Message title={text.load.projectMissingTitle}>{text.load.projectMissingBody}</Message>;
  }
  return (
    <Message title={text.load.failedTitle} alert action={<RetryButton query={query} />}>
      {describeError(problem)} {isTemporary(problem) ? text.load.retrying : null}{' '}
      {problem instanceof ApiError && problem.requestId
        ? text.error.reference(problem.requestId)
        : null}
    </Message>
  );
}

function Message({
  title,
  alert = false,
  action,
  children,
}: {
  title: string;
  alert?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div role={alert ? 'alert' : undefined} className="grid max-w-xl justify-items-start gap-3 p-6">
      <h1 className="text-lg font-semibold">{title}</h1>
      <p>{children}</p>
      {action}
    </div>
  );
}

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
