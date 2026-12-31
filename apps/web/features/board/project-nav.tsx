'use client';

import type { Project } from '@crewboard/protocol';
import { cx } from '@crewboard/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import Link from 'next/link';
import { boardPath, paths } from '../../lib/routes';
import { queryProblem } from '../../lib/api/queries';
import { text } from '../../lib/text';

export interface ProjectNavProps {
  slug: string;
  currentId: string;
  projects: UseQueryResult<Project[]>;
  onNavigate?: () => void;
}

export function ProjectNav({ slug, currentId, projects, onNavigate }: ProjectNavProps) {
  const link = (project: Project) => (
    <li key={project.id}>
      <Link
        href={boardPath(slug, project.id)}
        aria-current={project.id === currentId ? 'page' : undefined}
        {...(onNavigate ? { onNavigate } : {})}
        className={cx(
          'block border-l-3 px-3 py-1.5 text-sm [overflow-wrap:anywhere]',
          project.id === currentId
            ? 'border-petrol bg-ground font-semibold'
            : 'border-transparent hover:bg-ground',
        )}
      >
        {project.name}
      </Link>
    </li>
  );

  const all = projects.data;
  if (!all) {
    return queryProblem(projects) ? (
      <p className="px-4 text-sm text-alarm">{text.projects.failed}</p>
    ) : (
      <p className="px-4 text-sm text-muted">{text.site.loading}</p>
    );
  }
  if (all.length === 0) return <p className="px-4 text-sm text-muted">{text.projects.empty}</p>;

  const active = all.filter(({ archivedAt }) => archivedAt === null);
  const archived = all.filter(({ archivedAt }) => archivedAt !== null);
  return (
    <>
      <ul>{active.map(link)}</ul>
      {archived.length > 0 ? (
        <details className="mt-3" open={archived.some(({ id }) => id === currentId) || undefined}>
          <summary className="px-4 py-1 text-sm text-muted">
            {text.projects.archived} ({archived.length})
          </summary>
          <ul>{archived.map(link)}</ul>
        </details>
      ) : null}
      <Link
        href={paths.projects(slug)}
        {...(onNavigate ? { onNavigate } : {})}
        className="mt-3 block px-4 py-1 text-sm text-petrol hover:underline"
      >
        {text.projects.all}
      </Link>
    </>
  );
}
