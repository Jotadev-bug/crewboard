'use client';

import {
  type BoardSnapshot,
  CreateTaskReferenceRequestSchema,
  type CreateTaskReferenceRequest,
  LIMITS,
  type Organization,
  parsePullRequestUrl,
  PROTOCOL_VERSION,
  type Repository,
  type ReviewDecision,
  type Task,
  TASK_REFERENCE_KINDS,
  type TaskCard,
  type TaskReference,
  type TaskReferenceKind,
  taskReferenceUrl,
} from '@crewboard/protocol';
import { Button, Field, Select, TextInput } from '@crewboard/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { useApi } from '../../lib/api/context';
import { hasCode, isUncertain } from '../../lib/api/errors';
import {
  queryKeys,
  queryProblem,
  useConnectionLost,
  useRepositories,
  useTaskReview,
} from '../../lib/api/queries';
import { canManageProjects } from '../../lib/roles';
import { paths } from '../../lib/routes';
import { text } from '../../lib/text';
import { groupByColumn, type Move, moveToIndex } from '../board/model';
import { useBoardNotices } from '../board/notices';
import { ListProblem, Loading } from '../board/task-agent';
import { describeError } from '../shell/errors';
import { ChangeProblem, keepsData, linkClass } from '../shell/page';

const TARGETS = {
  accepted: 'Done',
  changes_requested: 'InProgress',
} as const satisfies Record<ReviewDecision, string>;

const valueOf = (reference: TaskReference): string =>
  reference.kind === 'branch'
    ? reference.branch
    : reference.kind === 'commit'
      ? reference.commitSha.slice(0, 12)
      : `#${reference.number}`;

export interface TaskReviewProps {
  organization: Organization;
  board: BoardSnapshot;
  /** In board order, as the person sees them. */
  tasks: readonly TaskCard[];
  taskId: string;
  readOnly: boolean;
  now: number;
  /** The answer of a move, for the board. */
  onMoved: (task: Task, move: Move) => Promise<void>;
  onReload: () => void;
}

/**
 * Where the work of a task is in Git, and what a person decided about it. Nothing here is proof that
 * a reference exists, and what GitHub says never accepts the task.
 */
export function TaskReview(props: TaskReviewProps) {
  const { organization, board, tasks, taskId, readOnly, now, onMoved, onReload } = props;
  const { id: orgId } = organization;
  const { project } = board;
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useTaskReview(orgId, taskId);
  const lost = useConnectionLost(query);
  const problem = queryProblem(query);
  const review = problem && !keepsData(problem) ? undefined : query.data;
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [done, setDone] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { report } = useBoardNotices();

  const card = tasks.find(({ id }) => id === taskId);
  /** The version on opening the task: deciding on another one has to be noticed. */
  const [seen, setSeen] = useState(card?.version);

  const reload = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.taskReview(orgId, taskId) });
  const options = {
    onMutate: () => setDone(null),
    onError: (error: Error) => {
      void reload();
      // The panel was closed meanwhile: there is nowhere else to say it.
      if (heading.current) return;
      const uncertain = isUncertain(error);
      report({
        project,
        title: uncertain ? text.review.awayUncertain : text.review.awayFailed,
        detail: uncertain ? text.agent.awayCheck : describeError(error),
        needsReload: false,
        loadedAt: query.dataUpdatedAt,
      });
    },
  };
  /** The button that was used is gone, and the focus with it. */
  const finish = async (message: string) => {
    await reload();
    setDone(message);
    heading.current?.focus();
  };

  const add = useMutation({
    ...options,
    // What was typed is not kept.
    gcTime: 0,
    mutationFn: (body: CreateTaskReferenceRequest) => api.createTaskReference(orgId, taskId, body),
    onSuccess: async () => {
      await finish(text.review.added);
      setAdding(false);
    },
  });
  const remove = useMutation({
    ...options,
    mutationFn: (referenceId: string) => api.deleteTaskReference(orgId, taskId, referenceId),
    onSuccess: () => finish(text.review.removed),
  });
  const decide = useMutation({
    ...options,
    // One at a time with the moves of the board, whose neighbours count on each other.
    scope: { id: `move-${project.id}` },
    mutationFn: async (decision: ReviewDecision) => {
      const target = board.columns.find(({ kind }) => kind === TARGETS[decision]);
      if (!target || seen === undefined) throw new Error('The task or the column is gone');
      const cards = groupByColumn(board.columns, tasks).get(target.id) ?? [];
      const move = moveToIndex(taskId, target.id, cards, cards, cards.length);
      const { columnId, previousTaskId, nextTaskId } = move;
      const { task } = await api.moveTask(orgId, taskId, {
        schemaVersion: PROTOCOL_VERSION,
        expectedVersion: seen,
        columnId,
        previousTaskId,
        nextTaskId,
      });
      return { task, move };
    },
    onSuccess: async ({ task, move }, decision) => {
      setSeen(task.version);
      await onMoved(task, move);
      await finish(text.review.decided(decision));
    },
    onError: async (error) => {
      options.onError(error);
      onReload();
      if (!hasCode(error, 'version_conflict')) return;
      // Shown in the form too, unless something is being written there.
      const { task } = await queryClient.fetchQuery({
        queryKey: queryKeys.task(orgId, taskId),
        queryFn: ({ signal }) => api.getTask(orgId, taskId, signal),
        staleTime: 0,
      });
      setSeen(task.version);
    },
  });

  const busy = add.isPending || remove.isPending || decide.isPending;
  const inReview = board.columns.find(({ id }) => id === card?.columnId)?.kind === 'InReview';
  const last = review?.lastDecision;
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-2 border-t border-line pt-4 text-sm [overflow-wrap:anywhere]"
    >
      <h3 id={titleId} ref={heading} tabIndex={-1} className="font-semibold">
        {text.review.title}
      </h3>
      <p role="status" className="sr-only">
        {done}
      </p>
      {last ? (
        <p>
          {text.review.last(last.decision, last.reviewer.displayName)}{' '}
          <span className="text-muted">{text.review.at(last.decidedAt)}</span>
        </p>
      ) : review ? (
        <p className="text-muted">{text.review.noDecision}</p>
      ) : null}
      {inReview && !readOnly ? (
        <div className="grid gap-2">
          <p className="text-muted">{text.review.decideBody}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={() => decide.mutate('accepted')}>
              {decide.isPending && decide.variables === 'accepted'
                ? text.review.deciding
                : text.review.accept}
            </Button>
            <Button disabled={busy} onClick={() => decide.mutate('changes_requested')}>
              {decide.isPending && decide.variables === 'changes_requested'
                ? text.review.deciding
                : text.review.requestChanges}
            </Button>
          </div>
        </div>
      ) : null}
      {decide.isPending ? null : (
        <ChangeProblem
          error={decide.error}
          says={{
            version_conflict: text.review.taskChanged,
            stale_neighbors: text.review.boardChanged,
            invalid_transition: text.review.notInReview,
          }}
          uncertain={text.review.decideUncertain}
        />
      )}

      <ListProblem problem={problem} />
      {!review ? (
        problem ? null : (
          <Loading />
        )
      ) : (
        <>
          {lost ? <p className="text-muted">{text.run.pageOld}</p> : null}
          {review.references.length === 0 ? (
            <p>{text.review.none}</p>
          ) : (
            <ul className="divide-y divide-line rounded-md border border-line bg-surface px-4">
              {review.references.map((reference) => (
                <li key={reference.id} className="flex items-start justify-between gap-3 py-1.5">
                  <Reference reference={reference} now={now} />
                  {readOnly ? null : (
                    <Button
                      variant="quiet"
                      disabled={busy}
                      aria-label={text.review.removeOf(valueOf(reference))}
                      onClick={() => remove.mutate(reference.id)}
                    >
                      {remove.isPending && remove.variables === reference.id
                        ? text.review.removing
                        : text.review.remove}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {remove.isPending ? null : (
            <ChangeProblem error={remove.error} uncertain={text.review.removeUncertain} />
          )}
          {readOnly ? null : review.references.length >= LIMITS.referencesPerTask ? (
            <p className="text-muted">{text.review.limit}</p>
          ) : adding ? (
            <AddReference
              organization={organization}
              projectId={project.id}
              busy={busy}
              pending={add.isPending}
              error={add.isPending ? null : add.error}
              onAdd={add.mutate}
              onCancel={() => {
                add.reset();
                setAdding(false);
              }}
            />
          ) : (
            <Button className="justify-self-start" onClick={() => setAdding(true)}>
              {text.review.add}
            </Button>
          )}
        </>
      )}
    </section>
  );
}

function Reference({ reference, now }: { reference: TaskReference; now: number }) {
  const { canonicalRemote, url } = reference;
  const label = `${canonicalRemote} ${valueOf(reference)}`;
  return (
    <div className="min-w-0">
      <p>
        <span className="text-muted">{text.review.kind(reference.kind)}</span>{' '}
        {/* What is read is where it goes: otherwise, it is not a link. */}
        {url.startsWith(`https://${canonicalRemote}/`) ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className={linkClass}>
            {label}
            <span className="sr-only"> {text.review.newTab}</span>
          </a>
        ) : (
          label
        )}
      </p>
      {reference.kind === 'pull_request' ? (
        <p className="text-muted">
          {reference.reported
            ? text.review.reported(reference.reported.state, reference.reported.updatedAt, now)
            : text.review.notReported}
        </p>
      ) : null}
    </div>
  );
}

function AddReference({
  organization,
  projectId,
  busy,
  pending,
  error,
  onAdd,
  onCancel,
}: {
  organization: Organization;
  projectId: string;
  busy: boolean;
  pending: boolean;
  error: Error | null;
  onAdd: (body: CreateTaskReferenceRequest) => void;
  onCancel: () => void;
}) {
  const query = useRepositories(organization.id, projectId);
  const problem = queryProblem(query);
  const repositories = problem && !keepsData(problem) ? undefined : query.data;
  const [kind, setKind] = useState<TaskReferenceKind>('pull_request');
  const [repositoryId, setRepositoryId] = useState('');
  const [value, setValue] = useState('');
  const [checked, setChecked] = useState(false);

  const cancel = (
    <Button disabled={pending} onClick={onCancel}>
      {text.form.cancel}
    </Button>
  );
  if (!repositories || repositories.length === 0) {
    return (
      <div className="grid gap-3 rounded-sm border border-line bg-ground p-3">
        <ListProblem problem={problem} />
        {repositories ? (
          <p>
            {text.review.noRepositories}{' '}
            {canManageProjects(organization.role) ? (
              <Link
                href={paths.projectSettings(organization.slug, projectId)}
                className={linkClass}
              >
                {text.review.toSettings}
              </Link>
            ) : (
              text.review.askAdmin
            )}
          </p>
        ) : problem ? null : (
          <Loading />
        )}
        <div className="flex justify-end">{cancel}</div>
      </div>
    );
  }

  const repository = repositories.find(({ id }) => id === repositoryId) ?? repositories[0]!;
  const link = kind === 'pull_request' ? parsePullRequestUrl(value) : null;
  const body = requestOf(kind, repository, value);
  const known =
    !link || repositories.some((one) => one.canonicalRemote.toLowerCase() === link.canonicalRemote);
  const invalid = !body
    ? text.review.invalid(kind)
    : known
      ? undefined
      : text.review.notInProject(link!.canonicalRemote);
  const submit = () => {
    setChecked(true);
    if (body && !invalid && !busy) onAdd(body);
  };
  return (
    <div
      className="grid gap-3 rounded-sm border border-line bg-ground p-3"
      onKeyDown={(event) => {
        // It would send the form of the task.
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        submit();
      }}
    >
      <ListProblem problem={problem} />
      <Field label={text.review.kindLabel}>
        {(control) => (
          <Select
            {...control}
            autoFocus
            value={kind}
            onChange={(event) => {
              const next = TASK_REFERENCE_KINDS.find((one) => one === event.target.value);
              if (!next) return;
              setKind(next);
              setValue('');
              setChecked(false);
            }}
          >
            {TASK_REFERENCE_KINDS.toReversed().map((one) => (
              <option key={one} value={one}>
                {text.review.kind(one)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {kind === 'pull_request' ? null : (
        <Field label={text.agent.repository}>
          {(control) => (
            <Select
              {...control}
              value={repository.id}
              onChange={(event) => setRepositoryId(event.target.value)}
            >
              {repositories.map(({ id, canonicalRemote }) => (
                <option key={id} value={id}>
                  {canonicalRemote}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <Field
        label={text.review.value(kind)}
        hint={
          link && known
            ? text.review.kept(`${link.canonicalRemote} #${link.number}`)
            : text.review.hint(kind)
        }
        error={checked ? invalid : undefined}
      >
        {(control) => (
          <TextInput
            {...control}
            autoComplete="off"
            spellCheck={false}
            value={value}
            readOnly={pending}
            onChange={(event) => {
              setValue(event.target.value);
              setChecked(false);
            }}
          />
        )}
      </Field>
      <ChangeProblem
        error={error}
        says={{
          not_found: text.review.repositoryGone,
          repository_not_in_project: text.review.repositoryGone,
          validation_failed: text.review.invalid(kind),
          limit_reached: text.review.limit,
        }}
        uncertain={text.review.addUncertain}
      />
      <div className="flex justify-end gap-2">
        {cancel}
        <Button variant="primary" disabled={busy} onClick={submit}>
          {pending ? text.review.adding : text.review.addSubmit}
        </Button>
      </div>
    </div>
  );
}

/** Null if it is not valid. Of a link, only what is kept leaves the browser: the rest may be a token. */
function requestOf(
  kind: TaskReferenceKind,
  { id: repositoryId }: Repository,
  typed: string,
): CreateTaskReferenceRequest | null {
  const common = { schemaVersion: PROTOCOL_VERSION, kind, repositoryId };
  const value = typed.trim();
  const link = parsePullRequestUrl(value);
  const result = CreateTaskReferenceRequestSchema.safeParse(
    kind === 'branch'
      ? { ...common, branch: value }
      : kind === 'commit'
        ? { ...common, commitSha: value }
        : {
            schemaVersion: PROTOCOL_VERSION,
            kind,
            url: link && taskReferenceUrl(link.canonicalRemote, { kind, number: link.number }),
          },
  );
  return result.success ? result.data : null;
}
