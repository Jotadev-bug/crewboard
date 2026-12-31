'use client';

import {
  type BoardColumn,
  type BoardSnapshot,
  CreateColumnRequestSchema,
  LIMITS,
  type Organization,
  type Project,
  type ProjectResponse,
  PROTOCOL_VERSION,
  RenameColumnRequestSchema,
  TASK_STATES,
  type TaskState,
  UpdateProjectRequestSchema,
} from '@crewboard/protocol';
import { Button, Field, Notice, Select, TextInput } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import type { CrewboardApi } from '../../lib/api/client';
import { useApi } from '../../lib/api/context';
import { useFollow } from '../../lib/api/live';
import { queryKeys, queryProblem, useBoard } from '../../lib/api/queries';
import { canManageProjects } from '../../lib/roles';
import { boardPath } from '../../lib/routes';
import { text } from '../../lib/text';
import { invalidFields, type Says } from '../shell/errors';
import { AppShell } from '../shell/app-shell';
import { OrganizationGate } from '../shell/organization-gate';
import {
  ChangeProblem,
  keepsData,
  linkClass,
  LoadFailure,
  Loading,
  PageBody,
  Section,
  StaleNotice,
} from '../shell/page';
import { checkProject, ProjectFields } from './project-form';
import { Repositories } from './repositories';

export interface ProjectSettingsScreenProps {
  slug: string;
  projectId: string;
}

export function ProjectSettingsScreen({ slug, projectId }: ProjectSettingsScreenProps) {
  return (
    <OrganizationGate slug={slug}>
      {(organization) => (
        <Settings key={projectId} organization={organization} projectId={projectId} />
      )}
    </OrganizationGate>
  );
}

const SAYS: Says = {
  version_conflict: text.settings.conflict,
  resource_archived: text.settings.archivedBody,
  limit_reached: text.settings.columnLimit,
};

type Change = (
  api: CrewboardApi,
  /** The version on screen: protects the project and its columns. */
  common: { schemaVersion: typeof PROTOCOL_VERSION; expectedVersion: number },
) => Promise<ProjectResponse>;

/** One change at a time, because each one gives the project another version. */
function useProjectChange(orgId: string, project: Project) {
  const api = useApi();
  const queryClient = useQueryClient();
  const boardKey = queryKeys.board(orgId, project.id);
  return useMutation({
    mutationFn: (change: Change) =>
      change(api, { schemaVersion: PROTOCOL_VERSION, expectedVersion: project.version }),
    onSuccess: async ({ project: saved, columns }) => {
      await queryClient.cancelQueries({ queryKey: boardKey });
      queryClient.setQueryData<BoardSnapshot>(
        boardKey,
        (current) => current && { ...current, project: saved, columns },
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: boardKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects(orgId) });
    },
  });
}

type ProjectChange = ReturnType<typeof useProjectChange>;

function Settings({ organization, projectId }: { organization: Organization; projectId: string }) {
  // The only answer that has the columns.
  const board = useBoard(organization.id, projectId);
  useFollow(organization.id, board.data?.cursor ?? null);
  return (
    <AppShell
      organization={organization}
      project={{ id: projectId, name: board.data?.project.name ?? '' }}
      ready={!board.isPending}
    >
      <SettingsBody organization={organization} projectId={projectId} board={board} />
    </AppShell>
  );
}

function SettingsBody({
  organization,
  projectId,
  board,
}: {
  organization: Organization;
  projectId: string;
  board: ReturnType<typeof useBoard>;
}) {
  const problem = queryProblem(board);
  if (problem && (!board.data || !keepsData(problem))) {
    return (
      <main className="min-h-0 flex-1 overflow-y-auto">
        <LoadFailure query={board} problem={problem} project />
      </main>
    );
  }
  const back = (
    <Link href={boardPath(organization.slug, projectId)} className={linkClass}>
      {text.settings.board}
    </Link>
  );
  return (
    <PageBody title={text.settings.title} actions={back}>
      {!board.data ? (
        <Loading />
      ) : !canManageProjects(organization.role) ? (
        <p>{text.projects.adminsOnly}</p>
      ) : (
        <>
          <StaleNotice query={board} />
          <Editable orgId={organization.id} board={board.data} />
        </>
      )}
    </PageBody>
  );
}

function Editable({ orgId, board }: { orgId: string; board: BoardSnapshot }) {
  const { project } = board;
  const details = useProjectChange(orgId, project);
  const columns = useProjectChange(orgId, project);
  const archive = useProjectChange(orgId, project);
  const busy = details.isPending || columns.isPending || archive.isPending;
  const setArchived = (archived: boolean) =>
    archive.mutate((api, common) => api.updateProject(orgId, project.id, { ...common, archived }));
  const archiveProblem = (
    <ChangeProblem error={archive.error} says={SAYS} uncertain={text.settings.uncertain} />
  );

  if (project.archivedAt !== null) {
    return (
      <>
        <p className="font-semibold [overflow-wrap:anywhere]">{project.name}</p>
        <Notice
          actions={
            <Button disabled={busy} onClick={() => setArchived(false)}>
              {text.settings.unarchive}
            </Button>
          }
        >
          <p>{text.settings.archivedBody}</p>
        </Notice>
        {archiveProblem}
      </>
    );
  }
  return (
    <>
      <Details orgId={orgId} project={project} change={details} busy={busy} />
      <Columns orgId={orgId} board={board} change={columns} busy={busy} />
      <Repositories orgId={orgId} projectId={project.id} />
      <Section title={text.settings.archiveTitle}>
        <p>{text.settings.archiveBody}</p>
        {archiveProblem}
        <Button disabled={busy} onClick={() => setArchived(true)} className="justify-self-start">
          {text.settings.archive}
        </Button>
      </Section>
    </>
  );
}

interface PartProps {
  orgId: string;
  change: ProjectChange;
  busy: boolean;
}

function Details({ orgId, project, change, busy }: PartProps & { project: Project }) {
  const now = { name: project.name, description: project.description };
  const [base, setBase] = useState(now);
  const [draft, setDraft] = useState(now);
  const same = (a: typeof now, b: typeof now) =>
    a.name === b.name && a.description === b.description;
  const dirty = !same(draft, base);
  const changedByOther = !same(now, base);
  // The version also goes up with the columns, so what counts is whether these data are others.
  if (changedByOther && (!dirty || same(draft, now))) {
    setBase(now);
    setDraft(now);
  }
  const invalid = checkProject(draft);
  const save = () => {
    if (busy || Object.keys(invalid).length > 0) return;
    change.mutate((api, common) =>
      api.updateProject(
        orgId,
        project.id,
        UpdateProjectRequestSchema.parse({ ...common, ...draft }),
      ),
    );
  };
  return (
    <Section title={text.settings.details} className="border-0 pt-0">
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !changedByOther) save();
        }}
      >
        <ProjectFields
          draft={draft}
          errors={dirty ? invalid : {}}
          onChange={(part) => {
            setDraft((current) => ({ ...current, ...part }));
            if (!change.isPending) change.reset();
          }}
        />
        {changedByOther && dirty && !change.isPending ? (
          <Notice
            tone="warning"
            role="alert"
            title={text.settings.changedTitle}
            actions={
              <>
                <Button
                  onClick={() => {
                    setBase(now);
                    setDraft(now);
                    change.reset();
                  }}
                >
                  {text.settings.take}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    setBase(now);
                    save();
                  }}
                >
                  {text.settings.keep}
                </Button>
              </>
            }
          >
            <p>{text.settings.changedBody(now.name, now.description)}</p>
          </Notice>
        ) : (
          <ChangeProblem error={change.error} says={SAYS} uncertain={text.settings.uncertain} />
        )}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={busy || !dirty || changedByOther}>
            {change.isPending ? text.settings.saving : text.settings.save}
          </Button>
          <p role="status" className="text-sm text-muted">
            {change.isSuccess && !dirty ? text.settings.saved : null}
          </p>
        </div>
      </form>
    </Section>
  );
}

const checkColumn = (name: string) =>
  invalidFields(
    RenameColumnRequestSchema,
    { schemaVersion: PROTOCOL_VERSION, expectedVersion: 1, name },
    { name: text.settings.columnNameInvalid },
  ).name;

function Columns({ orgId, board, change, busy }: PartProps & { board: BoardSnapshot }) {
  const { project, columns, tasks } = board;
  const [editing, setEditing] = useState<{ id: string; as: 'rename' | 'delete' } | null>(null);
  const full = columns.length >= LIMITS.columnsPerProject;

  const move = (index: number, by: 1 | -1) => {
    const ids = columns.map(({ id }) => id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(index + by, 0, moved);
    change.mutate((api, common) =>
      api.reorderColumns(orgId, project.id, { ...common, columnIds: ids }),
    );
  };

  const row = (column: BoardColumn, index: number): ReactNode => {
    const { id, name, kind } = column;
    if (editing?.id === id && editing.as === 'rename') {
      return (
        <RenameColumn
          name={name}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(next) =>
            change.mutate(
              (api, common) =>
                api.renameColumn(
                  orgId,
                  project.id,
                  id,
                  RenameColumnRequestSchema.parse({ ...common, name: next }),
                ),
              { onSuccess: () => setEditing(null) },
            )
          }
        />
      );
    }
    if (editing?.id === id) {
      return (
        <Notice
          tone="warning"
          role="alert"
          title={text.settings.removeConfirm(name)}
          actions={
            <>
              <Button disabled={busy} onClick={() => setEditing(null)}>
                {text.settings.cancel}
              </Button>
              <Button
                autoFocus
                variant="primary"
                disabled={busy}
                onClick={() =>
                  change.mutate((api, common) => api.deleteColumn(orgId, project.id, id, common), {
                    onSettled: () => setEditing(null),
                  })
                }
              >
                {text.settings.remove}
              </Button>
            </>
          }
        />
      );
    }
    const kept = tasks.some(({ columnId }) => columnId === id)
      ? text.settings.hasTasks
      : columns.filter((other) => other.kind === kind).length === 1
        ? text.settings.lastOfKind
        : null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="font-semibold">{name}</p>
          <p id={`${id}-note`} className="text-sm text-muted">
            {text.settings.kind}: {text.state(kind)}. {kept}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            aria-label={text.settings.upOf(name)}
            disabled={busy || index === 0}
            onClick={() => move(index, -1)}
          >
            {text.settings.up}
          </Button>
          <Button
            aria-label={text.settings.downOf(name)}
            disabled={busy || index === columns.length - 1}
            onClick={() => move(index, 1)}
          >
            {text.settings.down}
          </Button>
          <Button
            aria-label={text.settings.renameOf(name)}
            disabled={busy}
            onClick={() => setEditing({ id, as: 'rename' })}
          >
            {text.settings.rename}
          </Button>
          <Button
            aria-label={text.settings.removeOf(name)}
            aria-describedby={`${id}-note`}
            disabled={busy || kept !== null}
            onClick={() => setEditing({ id, as: 'delete' })}
          >
            {text.settings.remove}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <Section title={text.settings.columns}>
      <p>{text.settings.columnsBody}</p>
      <ChangeProblem error={change.error} says={SAYS} uncertain={text.settings.uncertain} />
      <ol className="divide-y divide-line rounded-md border border-line bg-surface px-4">
        {columns.map((column, index) => (
          <li key={column.id} className="py-3">
            {row(column, index)}
          </li>
        ))}
      </ol>
      {full ? (
        <p className="text-sm text-muted">{text.settings.columnLimit}</p>
      ) : (
        <AddColumn
          busy={busy}
          onAdd={(name, kind, done) =>
            change.mutate(
              (api, common) =>
                api.createColumn(
                  orgId,
                  project.id,
                  CreateColumnRequestSchema.parse({ ...common, name, kind }),
                ),
              { onSuccess: done },
            )
          }
        />
      )}
    </Section>
  );
}

function RenameColumn({
  name,
  busy,
  onSave,
  onCancel,
}: {
  name: string;
  busy: boolean;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const error = checkColumn(draft);
  return (
    <form
      noValidate
      className="flex flex-wrap items-start gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || error) return;
        if (draft.trim() === name) onCancel();
        else onSave(draft);
      }}
    >
      <div className="min-w-48 flex-1">
        <Field label={text.settings.columnName} error={error}>
          {(control) => (
            <TextInput
              {...control}
              autoFocus
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="mt-5.5 flex gap-2">
        <Button disabled={busy} onClick={onCancel}>
          {text.settings.cancel}
        </Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? text.settings.saving : text.settings.save}
        </Button>
      </div>
    </form>
  );
}

function AddColumn({
  busy,
  onAdd,
}: {
  busy: boolean;
  onAdd: (name: string, kind: TaskState, done: () => void) => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TaskState>('Todo');
  const [checked, setChecked] = useState(false);
  const error = checkColumn(name);
  return (
    <form
      noValidate
      className="grid items-start gap-3 sm:grid-cols-[1fr_12rem_auto]"
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (busy || error) return;
        onAdd(name, kind, () => {
          setName('');
          setChecked(false);
        });
      }}
    >
      <Field
        label={text.settings.columnName}
        hint={text.settings.addHint}
        error={checked ? error : undefined}
      >
        {(control) => (
          <TextInput
            {...control}
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <Field label={text.settings.kind}>
        {(control) => (
          <Select
            {...control}
            value={kind}
            onChange={(event) => {
              const next = TASK_STATES.find((state) => state === event.target.value);
              if (next) setKind(next);
            }}
          >
            {TASK_STATES.map((state) => (
              <option key={state} value={state}>
                {text.state(state)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Button type="submit" disabled={busy} className="justify-self-start sm:mt-5.5">
        {text.settings.addColumn}
      </Button>
    </form>
  );
}
