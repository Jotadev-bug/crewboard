'use client';

import {
  type BoardSnapshot,
  type Member,
  PROTOCOL_VERSION,
  type Task,
  TASK_PRIORITIES,
} from '@crewboard/protocol';
import { Button, Field, Notice, Select, Sheet, TextArea, TextInput } from '@crewboard/ui';
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useApi } from '../../lib/api/context';
import { ApiError, isSignedOut, NoResponseError } from '../../lib/api/errors';
import { queryProblem, useTask } from '../../lib/api/queries';
import { text } from '../../lib/text';
import {
  changedFields,
  type DraftErrors,
  type DraftField,
  draftOf,
  EMPTY_DRAFT,
  rebase,
  type TaskDraft,
  updateRequest,
  validateDraft,
} from './task-form';
import { describeError } from './use-board-changes';

interface PeopleProps {
  members: readonly Member[] | undefined;
  membersFailed: boolean;
}

interface FieldsProps extends PeopleProps {
  draft: TaskDraft;
  errors: DraftErrors;
  readOnly?: boolean;
  onChange: (change: Partial<TaskDraft>) => void;
}

function TaskFields({ draft, errors, readOnly, members, membersFailed, onChange }: FieldsProps) {
  const { assigneeUserId } = draft;
  const former =
    assigneeUserId !== null && !members?.some(({ userId }) => userId === assigneeUserId);
  return (
    <>
      <Field label={text.form.title} error={errors.title}>
        {(control) => (
          <TextInput
            {...control}
            value={draft.title}
            readOnly={readOnly}
            data-autofocus={readOnly ? undefined : ''}
            autoComplete="off"
            onChange={(event) => onChange({ title: event.target.value })}
          />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={text.form.priority}>
          {(control) => (
            <Select
              {...control}
              value={draft.priority}
              disabled={readOnly}
              onChange={(event) => {
                const priority = TASK_PRIORITIES.find((value) => value === event.target.value);
                if (priority) onChange({ priority });
              }}
            >
              {TASK_PRIORITIES.toReversed().map((priority) => (
                <option key={priority} value={priority}>
                  {text.priority(priority)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={text.form.assignee}
          hint={members ? undefined : membersFailed ? text.form.membersFailed : text.site.loading}
          error={errors.assigneeUserId}
        >
          {(control) => (
            <Select
              {...control}
              value={assigneeUserId ?? ''}
              disabled={readOnly || !members}
              onChange={(event) => onChange({ assigneeUserId: event.target.value || null })}
            >
              <option value="">{text.card.nobody}</option>
              {former ? (
                <option value={assigneeUserId}>
                  {members ? text.form.formerMember : text.card.unknownPerson}
                </option>
              ) : null}
              {members?.map(({ userId, displayName }) => (
                <option key={userId} value={userId}>
                  {displayName}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <Field
        label={text.form.description}
        hint={readOnly ? undefined : text.form.descriptionHint}
        error={errors.description}
      >
        {(control) => (
          <TextArea
            {...control}
            rows={10}
            value={draft.description}
            readOnly={readOnly}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        )}
      </Field>
    </>
  );
}

interface FormSheetProps {
  title: string;
  dirty: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: () => void;
  notice?: ReactNode;
  submit: ReactNode;
  children: ReactNode;
}

/** Closing with something written asks first, in the same panel. */
function FormSheet(props: FormSheetProps) {
  const { title, dirty, busy, onClose, onSubmit, notice, submit, children } = props;
  const [leaving, setLeaving] = useState(false);
  const requestClose = () => {
    if (busy) return;
    if (dirty) setLeaving(true);
    else onClose();
  };
  return (
    <Sheet title={title} closeLabel={text.form.close} onRequestClose={requestClose}>
      <form
        noValidate
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onSubmit();
        }}
      >
        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4">
          {children}
        </div>
        <footer className="grid gap-3 border-t border-line p-4">
          {leaving && dirty ? (
            <Notice
              tone="warning"
              role="alert"
              title={text.form.discardTitle}
              actions={
                <>
                  <Button onClick={onClose}>{text.form.discard}</Button>
                  <Button autoFocus variant="primary" onClick={() => setLeaving(false)}>
                    {text.form.keepEditing}
                  </Button>
                </>
              }
            />
          ) : (
            <>
              {notice}
              <div className="flex justify-end gap-2">
                <Button onClick={requestClose} disabled={busy}>
                  {text.form.cancel}
                </Button>
                {submit}
              </div>
            </>
          )}
        </footer>
      </form>
    </Sheet>
  );
}

const ErrorNotice = ({ children }: { children: ReactNode }) => (
  <Notice tone="error" role="alert">
    <p>{children}</p>
  </Notice>
);

const isAssigneeRefused = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'assignee_not_member';

/** Belongs to its field, and only while the person refused is still the one chosen. */
const assigneeError = (error: unknown, sent: TaskDraft | undefined, now: TaskDraft): DraftErrors =>
  isAssigneeRefused(error) && sent?.assigneeUserId === now.assigneeUserId
    ? { assigneeUserId: text.error.byCode('assignee_not_member') }
    : {};

/** Everything else is about the whole form. */
const FormError = ({ error }: { error: Error | null }) =>
  error && !isAssigneeRefused(error) ? (
    <ErrorNotice>{isSignedOut(error) ? text.form.signedOut : describeError(error)}</ErrorNotice>
  ) : null;

export interface CreateTaskSheetProps extends PeopleProps {
  orgId: string;
  board: BoardSnapshot;
  loadedAt: number;
  onReload: () => void;
  onClose: () => void;
  onCreated: (task: Task) => Promise<void>;
}

export function CreateTaskSheet(props: CreateTaskSheetProps) {
  const { orgId, board, loadedAt, members, membersFailed, onReload, onClose, onCreated } = props;
  const api = useApi();
  const targets = board.columns.filter(({ kind }) => kind === 'Todo');
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [columnId, setColumnId] = useState(targets[0]?.id);
  const [checked, setChecked] = useState(false);
  /** `loadedAt` when the answer was lost: until a newer board arrives, nobody knows. */
  const [lostAt, setLostAt] = useState<number | null>(null);

  const create = useMutation({
    mutationFn: (sent: TaskDraft) =>
      api.createTask(orgId, board.project.id, {
        schemaVersion: PROTOCOL_VERSION,
        ...sent,
        ...(columnId ? { columnId } : {}),
      }),
    onMutate: () => setLostAt(null),
    onSuccess: ({ task }) => onCreated(task),
    onError: (error) => {
      if (error instanceof NoResponseError) setLostAt(loadedAt);
      onReload();
    },
  });

  const errors = {
    ...(checked ? validateDraft(draft) : {}),
    ...assigneeError(create.error, create.variables, draft),
  };
  const unknown = lostAt !== null && loadedAt <= lostAt;
  const exists = board.tasks.some(({ title }) => title === draft.title.trim());

  return (
    <FormSheet
      title={text.form.createTitle}
      dirty={changedFields(EMPTY_DRAFT, draft).length > 0}
      busy={create.isPending}
      onClose={onClose}
      onSubmit={() => {
        setChecked(true);
        if (!unknown && Object.keys(validateDraft(draft)).length === 0) create.mutate(draft);
      }}
      notice={
        lostAt !== null ? (
          <Notice tone="warning" role="alert" title={text.card.uncertain}>
            <p>
              {unknown
                ? text.form.createUncertain
                : exists
                  ? text.form.createUncertainFound
                  : text.form.createUncertainMissing}
            </p>
          </Notice>
        ) : (
          <FormError error={create.error} />
        )
      }
      submit={
        <Button type="submit" variant="primary" disabled={create.isPending || unknown}>
          {create.isPending
            ? text.form.creating
            : lostAt !== null
              ? text.form.createAgain
              : text.form.create}
        </Button>
      }
    >
      <TaskFields
        draft={draft}
        errors={errors}
        members={members}
        membersFailed={membersFailed}
        onChange={(change) => setDraft((current) => ({ ...current, ...change }))}
      />
      {targets.length > 1 ? (
        <Field label={text.form.column}>
          {(control) => (
            <Select
              {...control}
              value={columnId}
              onChange={(event) => setColumnId(event.target.value)}
            >
              {targets.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
    </FormSheet>
  );
}

export interface EditTaskSheetProps extends PeopleProps {
  orgId: string;
  taskId: string;
  readOnly: boolean;
  onReload: () => void;
  onClose: () => void;
  onSaved: (task: Task) => Promise<void>;
}

export function EditTaskSheet(props: EditTaskSheetProps) {
  const query = useTask(props.orgId, props.taskId);
  // A cached task would start the form with an old version.
  const task = query.isFetchedAfterMount ? query.data?.task : undefined;
  if (task) return <EditTaskForm {...props} initial={task} />;
  const problem = queryProblem(query);
  return (
    <Sheet title={text.form.viewTitle} closeLabel={text.form.close} onRequestClose={props.onClose}>
      <div className="p-4">
        {problem ? (
          <ErrorNotice>
            {text.form.loadFailed} {describeError(problem)}
          </ErrorNotice>
        ) : (
          <p role="status" className="text-muted">
            {text.site.loading}
          </p>
        )}
      </div>
    </Sheet>
  );
}

function EditTaskForm(props: EditTaskSheetProps & { initial: Task }) {
  const { orgId, initial, readOnly, members, membersFailed, onReload, onClose, onSaved } = props;
  const api = useApi();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(() => draftOf(initial));
  const [latest, setLatest] = useState<Task | null>(null);

  const save = useMutation({
    mutationFn: async ({ from, to }: { from: Task; to: TaskDraft }) => {
      const body = updateRequest(from, to);
      if (!body) return from;
      try {
        return (await api.updateTask(orgId, from.id, body)).task;
      } catch (error) {
        if (!(error instanceof ApiError && error.code === 'version_conflict')) throw error;
        const { task } = await api.getTask(orgId, from.id);
        // Everything is already as wanted: a previous answer was lost, or someone did the same.
        const wanted = rebase(from, { ...to, title: to.title.trim() }, task);
        if (changedFields(draftOf(task), wanted).length === 0) return task;
        setLatest(task);
        throw error;
      }
    },
    onMutate: () => setLatest(null),
    onSuccess: onSaved,
    onError: onReload,
  });

  const invalid = validateDraft(draft);
  const errors = { ...invalid, ...assigneeError(save.error, save.variables?.to, draft) };
  const dirty = changedFields(draftOf(base), draft).length > 0;
  const submit = (from: Task, to: TaskDraft) => {
    if (Object.keys(validateDraft(to)).length === 0) save.mutate({ from, to });
  };

  if (readOnly) {
    return (
      <Sheet title={text.form.viewTitle} closeLabel={text.form.close} onRequestClose={onClose}>
        <div className="grid content-start gap-4 overflow-y-auto p-4">
          <TaskFields
            readOnly
            draft={draft}
            errors={{}}
            members={members}
            membersFailed={membersFailed}
            onChange={() => undefined}
          />
          <p className="text-xs text-muted">{text.form.updated(base.updatedAt)}</p>
        </div>
      </Sheet>
    );
  }

  return (
    <FormSheet
      title={text.form.editTitle}
      dirty={dirty}
      busy={save.isPending}
      onClose={onClose}
      onSubmit={() => {
        if (!dirty) onClose();
        else if (!latest) submit(base, draft);
      }}
      notice={
        latest ? (
          <Conflict
            base={base}
            latest={latest}
            members={members}
            onKeep={() => {
              const rebased = rebase(base, draft, latest);
              setBase(latest);
              setDraft(rebased);
              submit(latest, rebased);
            }}
            onTake={() => {
              setBase(latest);
              setDraft(draftOf(latest));
              setLatest(null);
              save.reset();
            }}
          />
        ) : save.error instanceof NoResponseError ? (
          <Notice tone="warning" role="alert" title={text.card.uncertain}>
            <p>{text.form.saveUncertain}</p>
          </Notice>
        ) : (
          <FormError error={save.error} />
        )
      }
      submit={
        latest ? null : (
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? text.form.saving : text.form.save}
          </Button>
        )
      }
    >
      <TaskFields
        draft={draft}
        errors={errors}
        members={members}
        membersFailed={membersFailed}
        onChange={(change) => setDraft((current) => ({ ...current, ...change }))}
      />
      <p className="text-xs text-muted">{text.form.updated(base.updatedAt)}</p>
    </FormSheet>
  );
}

const LABELS: Record<DraftField, string> = {
  title: text.form.title,
  description: text.form.description,
  priority: text.form.priority,
  assigneeUserId: text.form.assignee,
};

interface ConflictProps {
  base: Task;
  latest: Task;
  members: readonly Member[] | undefined;
  onKeep: () => void;
  onTake: () => void;
}

/** Says what the other person changed. Which one stays is for the person to decide. */
function Conflict({ base, latest, members, onKeep, onTake }: ConflictProps) {
  const now = draftOf(latest);
  const changed = changedFields(draftOf(base), now);
  const show = (field: DraftField): string => {
    if (field === 'priority') return text.priority(now.priority);
    if (field === 'assigneeUserId') {
      return now.assigneeUserId === null
        ? text.card.nobody
        : (members?.find(({ userId }) => userId === now.assigneeUserId)?.displayName ??
            text.card.unknownPerson);
    }
    return now[field] || '—';
  };
  return (
    <Notice
      tone="warning"
      role="alert"
      title={text.form.conflictTitle}
      actions={
        <>
          <Button onClick={onTake}>{text.form.conflictTake}</Button>
          <Button variant="primary" onClick={onKeep}>
            {text.form.conflictKeep}
          </Button>
        </>
      }
    >
      {changed.length > 0 ? (
        <>
          <p>{text.form.conflictBody}</p>
          <dl className="mt-1 max-h-40 overflow-y-auto">
            {changed.map((field) => (
              <div key={field}>
                <dt className="inline font-semibold">{LABELS[field]}: </dt>
                <dd className="inline whitespace-pre-wrap">{show(field)}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p>{text.form.conflictSame}</p>
      )}
    </Notice>
  );
}
