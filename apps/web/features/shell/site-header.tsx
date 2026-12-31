'use client';

import type { Organization, Project } from '@crewboard/protocol';
import { Avatar, ChevronDownIcon, LogoMark, Menu, type MenuItem } from '@crewboard/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import Link from 'next/link';
import { type ComponentProps, type ReactNode, useEffect, useRef } from 'react';
import { useResetSession } from '../../lib/api/context';
import { queryProblem, useMe, useOrganizations } from '../../lib/api/queries';
import { boardPath, paths } from '../../lib/routes';
import { text } from '../../lib/text';

export const Logo = () => (
  <span className="flex items-center gap-1.5 text-lg font-semibold tracking-tight">
    <LogoMark />
    {text.site.name}
  </span>
);

export interface SiteHeaderProps {
  organization?: Organization | undefined;
  projects?: UseQueryResult<Project[]> | undefined;
  /** The one on screen. Its name is empty until it is known. */
  project?: { id: string; name: string } | undefined;
  /** What the page adds: the search, the filters and its main action. */
  tools?: ReactNode;
}

/** The top bar. It also notices that someone else signed in, in this or in another tab. */
export function SiteHeader({ organization, projects, project, tools }: SiteHeaderProps) {
  const me = useMe();
  const reset = useResetSession();
  const userId = me.data?.id;
  const previous = useRef(userId);
  useEffect(() => {
    if (!userId) return;
    if (previous.current && previous.current !== userId) reset();
    previous.current = userId;
  }, [userId, reset]);
  const name = me.data?.displayName;

  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2.5 border-b border-line px-4 py-3 xl:min-h-18 xl:px-6">
      <Link href={paths.organizations} className="shrink-0 rounded-xs">
        <Logo />
      </Link>
      {organization ? (
        <>
          <span aria-hidden="true" className="mx-1 h-6 w-px bg-line max-md:hidden" />
          <OrganizationMenu
            organization={organization}
            // On a narrow screen, the project says enough.
            className={project ? 'max-md:hidden' : ''}
          />
          {project && projects ? (
            <ProjectMenu slug={organization.slug} project={project} projects={projects} />
          ) : null}
        </>
      ) : null}
      {tools}
      <div className="ml-auto shrink-0">
        <Menu
          groups={() => [
            {
              ...(name ? { label: name } : {}),
              items: [
                { label: text.header.account, link: <Link href={paths.account} /> },
                { label: text.organizations.title, link: <Link href={paths.organizations} /> },
              ],
            },
          ]}
          trigger={
            <button
              type="button"
              aria-label={text.header.user(name)}
              className="flex min-h-9 items-center gap-1 rounded-sm hover:bg-well"
            >
              <Avatar large name={name ?? null} />
              <ChevronDownIcon />
            </button>
          }
        />
      </div>
    </header>
  );
}

function Switcher({
  label,
  className = '',
  children,
  ...props
}: ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      {...props}
      className={`flex h-9 min-w-0 items-center justify-between gap-2 rounded-sm border border-edge bg-surface pr-2 pl-3 text-sm hover:bg-well ${className}`}
    >
      <span className="sr-only">{label}: </span>
      <span className="truncate">{children}</span>
      <span className="shrink-0">
        <ChevronDownIcon />
      </span>
    </button>
  );
}

function OrganizationMenu({
  organization,
  className,
}: {
  organization: Organization;
  className: string;
}) {
  const organizations = useOrganizations();
  return (
    <Menu
      align="start"
      groups={() => [
        {
          label: text.organizations.title,
          items: (organizations.data ?? [organization]).map(({ id, name, slug }) => ({
            label: name,
            current: id === organization.id,
            link: <Link href={paths.projects(slug)} />,
          })),
        },
      ]}
      trigger={
        <Switcher label={text.header.organization} className={`max-w-44 xl:min-w-32 ${className}`}>
          {organization.name}
        </Switcher>
      }
    />
  );
}

function ProjectMenu({
  slug,
  project,
  projects,
}: {
  slug: string;
  project: { id: string; name: string };
  projects: UseQueryResult<Project[]>;
}) {
  const item = ({ id, name }: Project): MenuItem => ({
    label: name,
    current: id === project.id,
    link: <Link href={boardPath(slug, id)} />,
  });
  const nothing = (label: string) => [{ label, unavailable: true }];
  return (
    <Menu
      align="start"
      groups={() => {
        const all = projects.data;
        const archived = all?.filter(({ archivedAt }) => archivedAt !== null) ?? [];
        return [
          {
            label: text.projects.title,
            items: !all
              ? nothing(queryProblem(projects) ? text.projects.failed : text.site.loading)
              : all.length === 0
                ? nothing(text.projects.empty)
                : all.filter(({ archivedAt }) => archivedAt === null).map(item),
          },
          { label: text.projects.archived, items: archived.map(item) },
          { items: [{ label: text.projects.all, link: <Link href={paths.projects(slug)} /> }] },
        ].filter(({ items }) => items.length > 0);
      }}
      trigger={
        <Switcher label={text.header.project} className="max-w-60 flex-1 xl:max-w-52 xl:flex-none">
          {project.name || text.projects.title}
        </Switcher>
      }
    />
  );
}
