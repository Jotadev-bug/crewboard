'use client';

import type { Organization } from '@crewboard/protocol';
import { BoardIcon, cx, HostIcon, PeopleIcon } from '@crewboard/ui';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';
import { useProjects } from '../../lib/api/queries';
import { boardPath, paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { SiteHeader, type SiteHeaderProps } from './site-header';

export type ShellSection = 'board' | 'projects' | 'hosts' | 'members';

export interface AppShellProps extends Pick<SiteHeaderProps, 'project' | 'tools'> {
  organization: Organization;
  section?: ShellSection;
  /** False while the board of the page loads: the rest goes after it (rest.md, loading order). */
  ready?: boolean;
  children: ReactNode;
}

/** What every page of an organization has around: the top bar and the sections. */
export function AppShell(props: AppShellProps) {
  const { organization, project, section, ready = true, tools, children } = props;
  const { id: orgId, slug } = organization;
  const projects = useProjects(orgId, ready);
  const last = useLastProject(orgId, project?.id);
  // Only one that can still be opened.
  const target = project?.id ?? projects.data?.find(({ id }) => id === last)?.id;
  const sections = [
    target
      ? {
          key: 'board',
          href: boardPath(slug, target),
          label: text.header.board,
          icon: <BoardIcon />,
        }
      : {
          key: 'projects',
          href: paths.projects(slug),
          label: text.projects.title,
          icon: <BoardIcon />,
        },
    { key: 'hosts', href: paths.hosts(slug), label: text.header.hosts, icon: <HostIcon /> },
    { key: 'members', href: paths.members(slug), label: text.header.members, icon: <PeopleIcon /> },
  ];
  return (
    <>
      <SiteHeader organization={organization} projects={projects} project={project} tools={tools} />
      {/* On a narrow screen the sections go below, near the thumb. */}
      <div className="flex min-h-0 flex-1 flex-col-reverse md:flex-row">
        <nav
          aria-label={text.header.label}
          className="shrink-0 border-t border-line bg-surface md:w-46 md:border-t-0 md:border-r md:px-2.5 md:py-6"
        >
          <ul className="flex md:grid md:gap-2">
            {sections.map(({ key, href, label, icon }) => (
              <li key={key} className="flex-1">
                <Link
                  href={href}
                  aria-current={key === section ? 'page' : undefined}
                  className={cx(
                    'flex items-center gap-x-3.5 rounded-sm px-3 py-2.5 [&>svg]:shrink-0 max-md:h-full max-md:flex-col max-md:justify-center max-md:gap-1 max-md:px-1 max-md:py-2 max-md:text-center max-md:text-xs',
                    key === section ? 'bg-well font-semibold' : 'hover:bg-well/60',
                  )}
                >
                  {icon}
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {children}
      </div>
    </>
  );
}

/** So that "Tablero" goes back to the board the person came from. */
function useLastProject(orgId: string, current: string | undefined): string | null {
  const key = `crewboard:last-project:${orgId}`;
  const [last] = useState(() => sessionStorage.getItem(key));
  useEffect(() => {
    if (current) sessionStorage.setItem(key, current);
  }, [key, current]);
  return current ?? last;
}
