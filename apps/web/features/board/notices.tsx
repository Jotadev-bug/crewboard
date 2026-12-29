'use client';

import type { Project } from '@crewboard/protocol';
import { Button, Notice } from '@crewboard/ui';
import { createContext, type ReactNode, use, useMemo, useState } from 'react';
import { text } from '../../lib/text';

// What went wrong with a change outlives the board where it was made: the answer may arrive when the
// person is already in another project, or the board may stop being available for the same reason.

export interface Problem {
  id: number;
  project: Pick<Project, 'id' | 'name'>;
  title: string;
  detail: string;
  /** The board has to be loaded again to know how things are. */
  needsReload: boolean;
  /** `dataUpdatedAt` of the board when it happened. */
  loadedAt: number;
}

interface BoardNotices {
  problems: readonly Problem[];
  report: (problem: Omit<Problem, 'id'>) => void;
  dismiss: (id: number) => void;
  /** Task id -> `dataUpdatedAt` of its board when the answer to its change was lost. */
  uncertain: ReadonlyMap<string, number>;
  markUncertain: (taskId: string, loadedAt: number) => void;
}

const NoticesContext = createContext<BoardNotices | null>(null);

export function useBoardNotices(): BoardNotices {
  const notices = use(NoticesContext);
  if (!notices) throw new Error('useBoardNotices needs a BoardNoticesProvider');
  return notices;
}

export function BoardNoticesProvider({ children }: { children: ReactNode }) {
  const [problems, setProblems] = useState<Problem[]>([]);
  const [uncertain, setUncertain] = useState<ReadonlyMap<string, number>>(new Map());
  const value = useMemo<BoardNotices>(
    () => ({
      problems,
      report: (problem) =>
        setProblems((current) => [
          ...current.slice(-2),
          { ...problem, id: (current.at(-1)?.id ?? 0) + 1 },
        ]),
      dismiss: (id) => setProblems((current) => current.filter((problem) => problem.id !== id)),
      uncertain,
      markUncertain: (taskId, loadedAt) =>
        setUncertain((current) => new Map(current).set(taskId, loadedAt)),
    }),
    [problems, uncertain],
  );
  return <NoticesContext value={value}>{children}</NoticesContext>;
}

/** The board on screen, or null if there is none. */
export function ProblemList({ board }: { board: { projectId: string; loadedAt: number } | null }) {
  const { problems, dismiss } = useBoardNotices();
  const next = ({ project, needsReload, loadedAt }: Problem) => {
    if (project.id !== board?.projectId) return text.change.elsewhere(project.name);
    if (!needsReload) return null;
    return board.loadedAt > loadedAt ? text.change.reloaded : text.change.reloading;
  };
  return problems.map((problem) => (
    <Notice
      key={problem.id}
      tone="error"
      role="alert"
      title={problem.title}
      actions={<Button onClick={() => dismiss(problem.id)}>{text.error.dismiss}</Button>}
    >
      <p>
        {problem.detail} {next(problem)}
      </p>
    </Notice>
  ));
}
