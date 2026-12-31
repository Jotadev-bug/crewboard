'use client';

import {
  CreateProjectRequestSchema,
  type Organization,
  type Project,
  PROTOCOL_VERSION,
} from '@crewboard/protocol';
import { Button, PlusIcon } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { useFollow } from '../../lib/api/live';
import { queryKeys, useProjects } from '../../lib/api/queries';
import { canManageProjects } from '../../lib/roles';
import { boardPath, paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { AppShell } from '../shell/app-shell';
import { FormSheet } from '../shell/form-sheet';
import { OrganizationGate } from '../shell/organization-gate';
import { ChangeProblem, linkClass, Loaded, PageBody } from '../shell/page';
import { checkProject, ProjectFields } from './project-form';

export function ProjectsScreen({ slug }: { slug: string }) {
  return (
    <OrganizationGate slug={slug}>
      {(organization) => (
        <AppShell organization={organization} section="projects">
          <Projects organization={organization} />
        </AppShell>
      )}
    </OrganizationGate>
  );
}

function Projects({ organization }: { organization: Organization }) {
  const { id: orgId, slug, role } = organization;
  useFollow(orgId);
  const projects = useProjects(orgId, true);
  const [creating, setCreating] = useState(false);
  const manages = canManageProjects(role);
  const list = (some: Project[]) => (
    <ul className="divide-y divide-line rounded-md border border-line bg-surface px-4">
      {some.map(({ id, name, description }) => (
        <li key={id} className="flex items-start justify-between gap-4 py-3">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <Link href={boardPath(slug, id)} className={linkClass}>
              {name}
            </Link>
            {description ? <p className="line-clamp-2 text-sm text-muted">{description}</p> : null}
          </div>
          {manages ? (
            <Link
              href={paths.projectSettings(slug, id)}
              aria-label={text.projects.settingsOf(name)}
              className="shrink-0 text-sm text-ink hover:underline"
            >
              {text.projects.settings}
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
  return (
    <PageBody
      title={text.projects.title}
      actions={
        manages ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            <PlusIcon />
            {text.projects.create}
          </Button>
        ) : null
      }
    >
      {manages ? null : <p className="text-sm text-muted">{text.projects.adminsOnly}</p>}
      <Loaded query={projects}>
        {(all) => {
          const active = all.filter(({ archivedAt }) => archivedAt === null);
          const archived = all.filter(({ archivedAt }) => archivedAt !== null);
          return (
            <>
              {active.length > 0 ? list(active) : null}
              {all.length === 0 ? <p>{text.projects.empty}</p> : null}
              {archived.length > 0 ? (
                <details>
                  <summary className="pb-2 text-sm text-muted">
                    {text.projects.archived} ({archived.length})
                  </summary>
                  {list(archived)}
                </details>
              ) : null}
            </>
          );
        }}
      </Loaded>
      {creating ? (
        <CreateProjectSheet organization={organization} onClose={() => setCreating(false)} />
      ) : null}
    </PageBody>
  );
}

const EMPTY = { name: '', description: '' };

function CreateProjectSheet({
  organization: { id: orgId, slug },
  onClose,
}: {
  organization: Organization;
  onClose: () => void;
}) {
  const api = useApi();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(EMPTY);
  const [checked, setChecked] = useState(false);
  const invalid = checkProject(draft);
  const create = useMutation({
    mutationFn: () =>
      api.createProject(
        orgId,
        CreateProjectRequestSchema.parse({ schemaVersion: PROTOCOL_VERSION, ...draft }),
      ),
    onSuccess: ({ project }) => {
      onClose();
      router.push(boardPath(slug, project.id));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.projects(orgId) }),
  });
  return (
    <FormSheet
      title={text.projects.create}
      dirty={draft.name !== '' || draft.description !== ''}
      busy={create.isPending}
      onClose={onClose}
      onSubmit={() => {
        setChecked(true);
        if (Object.keys(invalid).length === 0) create.mutate();
      }}
      notice={
        <ChangeProblem
          error={create.error}
          says={{ limit_reached: text.projects.limit }}
          uncertain={text.projects.createUncertain}
        />
      }
      submit={
        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending ? text.projects.creating : text.projects.submit}
        </Button>
      }
    >
      <ProjectFields
        draft={draft}
        errors={checked ? invalid : {}}
        onChange={(change) => setDraft((current) => ({ ...current, ...change }))}
      />
    </FormSheet>
  );
}
