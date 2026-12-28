import {
  CreateTaskRequestSchema,
  LIMITS,
  PROTOCOL_VERSION,
  type Task,
  type TaskPriority,
  type UpdateTaskRequest,
  UpdateTaskRequestSchema,
} from '@crewboard/protocol';
import { text } from '../../lib/text';

export interface TaskDraft {
  title: string;
  description: string;
  priority: TaskPriority;
  assigneeUserId: string | null;
}

export type DraftField = keyof TaskDraft;
export type DraftErrors = Partial<Record<DraftField, string>>;

const FIELDS: readonly DraftField[] = ['title', 'description', 'priority', 'assigneeUserId'];

export const EMPTY_DRAFT: TaskDraft = {
  title: '',
  description: '',
  priority: 'medium',
  assigneeUserId: null,
};

export const draftOf = (task: Task): TaskDraft => ({
  title: task.title,
  description: task.description,
  priority: task.priority,
  assigneeUserId: task.assigneeUserId,
});

export const changedFields = (from: TaskDraft, to: TaskDraft): DraftField[] =>
  FIELDS.filter((field) => from[field] !== to[field]);

/** The protocol decides what is valid; here it only gets a text. */
export function validateDraft(draft: TaskDraft): DraftErrors {
  const result = CreateTaskRequestSchema.safeParse({ schemaVersion: PROTOCOL_VERSION, ...draft });
  if (result.success) return {};
  const errors: DraftErrors = {};
  for (const { path, code } of result.error.issues) {
    if (path[0] === 'title') {
      errors.title ??=
        code === 'too_small'
          ? text.form.titleEmpty
          : code === 'too_big'
            ? text.form.titleTooLong(LIMITS.taskTitle)
            : text.form.titleInvalid;
    } else if (path[0] === 'description') {
      errors.description ??= text.form.descriptionInvalid(LIMITS.taskInstructions);
    }
  }
  return errors;
}

/** Only what the person touched, so that it does not undo what others did in the rest. */
export function updateRequest(base: Task, draft: TaskDraft): UpdateTaskRequest | null {
  const changed = changedFields(draftOf(base), draft);
  if (changed.length === 0) return null;
  return UpdateTaskRequestSchema.parse({
    schemaVersion: PROTOCOL_VERSION,
    expectedVersion: base.version,
    ...Object.fromEntries(changed.map((field) => [field, draft[field]])),
  });
}

/** Takes the newer task and puts on top the fields that the person had changed. */
export function rebase(base: Task, draft: TaskDraft, latest: Task): TaskDraft {
  const mine = Object.fromEntries(
    changedFields(draftOf(base), draft).map((field) => [field, draft[field]]),
  );
  return { ...draftOf(latest), ...mine };
}
