import { z } from 'zod';
import {
  CursorSchema,
  IdSchema,
  LIMITS,
  multiLineText,
  singleLineText,
  TimestampSchema,
} from './primitives.js';
import { TaskPrioritySchema, TaskStateSchema } from './states.js';
import { SchemaVersionSchema } from './version.js';

// Projects, columns, tasks and comments. Routes and permissions: docs/protocol/rest.md.

const VersionSchema = z.int().positive();
const ProjectNameSchema = singleLineText(LIMITS.projectName);
const ProjectDescriptionSchema = multiLineText(LIMITS.projectDescription);
const ColumnNameSchema = singleLineText(LIMITS.columnName);
const TaskTitleSchema = singleLineText(LIMITS.taskTitle);
/** Same limit as the instructions of a launch, which are built from it. */
const TaskDescriptionSchema = multiLineText(LIMITS.taskInstructions);

/** A PATCH carries the version the caller saw and at least one change. */
const patch = <T extends z.ZodRawShape>(changes: T) =>
  z
    .object({ schemaVersion: SchemaVersionSchema, expectedVersion: VersionSchema, ...changes })
    .refine(
      (body) =>
        Object.keys(changes).some((key) => (body as Record<string, unknown>)[key] !== undefined),
      { message: 'at least one change is required' },
    );

// --- Projects and columns ---

export const ProjectSchema = z.object({
  id: IdSchema,
  name: ProjectNameSchema,
  description: ProjectDescriptionSchema,
  /** Covers the project and its columns. Tasks have their own. */
  version: VersionSchema,
  createdAt: TimestampSchema,
  archivedAt: TimestampSchema.nullable(),
});

export const BoardColumnSchema = z.object({
  id: IdSchema,
  name: ColumnNameSchema,
  /** State of every task in this column. Fixed when the column is created. */
  kind: TaskStateSchema,
});

/** In board order. */
const ColumnsSchema = z.array(BoardColumnSchema).max(LIMITS.columnsPerProject);

export const CreateProjectRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  name: ProjectNameSchema,
  description: ProjectDescriptionSchema.default(''),
});

export const UpdateProjectRequestSchema = patch({
  name: ProjectNameSchema.optional(),
  description: ProjectDescriptionSchema.optional(),
  archived: z.boolean().optional(),
});

/** Answer to every change of a project or its columns. */
export const ProjectResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  project: ProjectSchema,
  columns: ColumnsSchema,
});

export const ProjectListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  projects: z.array(ProjectSchema).max(LIMITS.projectsPerOrganization),
});

// `expectedVersion` in the column requests is the version of the project.

/** The column goes last. */
export const CreateColumnRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  expectedVersion: VersionSchema,
  name: ColumnNameSchema,
  kind: TaskStateSchema,
});

export const RenameColumnRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  expectedVersion: VersionSchema,
  name: ColumnNameSchema,
});

export const ReorderColumnsRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  expectedVersion: VersionSchema,
  /** Every column of the project, in the new order. */
  columnIds: z
    .array(IdSchema)
    .min(1)
    .max(LIMITS.columnsPerProject)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'columnIds must be unique' }),
});

export const DeleteColumnRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  expectedVersion: VersionSchema,
});

// --- Tasks ---

/** What a card needs. The description is only in TaskSchema. */
export const TaskCardSchema = z.object({
  id: IdSchema,
  /** Also gives the task its state: the `kind` of the column. */
  columnId: IdSchema,
  title: TaskTitleSchema,
  priority: TaskPrioritySchema,
  assigneeUserId: IdSchema.nullable(),
  version: VersionSchema,
  updatedAt: TimestampSchema,
});

export const TaskSchema = TaskCardSchema.extend({
  projectId: IdSchema,
  description: TaskDescriptionSchema,
  createdAt: TimestampSchema,
  archivedAt: TimestampSchema.nullable(),
});

export const CreateTaskRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  title: TaskTitleSchema,
  description: TaskDescriptionSchema.default(''),
  priority: TaskPrioritySchema.default('medium'),
  assigneeUserId: IdSchema.nullable().default(null),
  /** A `Todo` column. By default, the first one. The task goes last. */
  columnId: IdSchema.optional(),
});

/** The column only changes through MoveTaskRequest. */
export const UpdateTaskRequestSchema = patch({
  title: TaskTitleSchema.optional(),
  description: TaskDescriptionSchema.optional(),
  priority: TaskPrioritySchema.optional(),
  /** Null leaves it unassigned; absent keeps it. */
  assigneeUserId: IdSchema.nullable().optional(),
  archived: z.boolean().optional(),
});

/**
 * Names the cards that end up right before and right after, not a position. Null means there is
 * none on that side. Both are always sent and refer to the whole column, not to a filtered view.
 */
export const MoveTaskRequestSchema = z
  .object({
    schemaVersion: SchemaVersionSchema,
    expectedVersion: VersionSchema,
    columnId: IdSchema,
    previousTaskId: IdSchema.nullable(),
    nextTaskId: IdSchema.nullable(),
  })
  .refine((move) => move.previousTaskId === null || move.previousTaskId !== move.nextTaskId, {
    message: 'previousTaskId and nextTaskId must be different',
  });

export const TaskResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  task: TaskSchema,
});

// --- Board ---

/** Everything read in one transaction together with `cursor` (ADR-003). */
export const BoardSnapshotSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** Open the event stream with `after=<cursor>`. */
  cursor: CursorSchema,
  project: ProjectSchema,
  columns: ColumnsSchema,
  /** Not archived, already sorted within each column. */
  tasks: z.array(TaskCardSchema).max(LIMITS.tasksPerBoard),
});

// --- Comments ---

/** Plain text or Markdown written by a person. The web must escape it and never render raw HTML. */
const CommentBodySchema = multiLineText(LIMITS.comment).trim().min(1);

export const CommentSchema = z.object({
  id: IdSchema,
  /** With the name, because the author may no longer be a member. */
  author: z.object({ userId: IdSchema, displayName: singleLineText(LIMITS.displayName) }),
  body: CommentBodySchema,
  createdAt: TimestampSchema,
});

export const CreateCommentRequestSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  body: CommentBodySchema,
});

export const CommentResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  comment: CommentSchema,
});

/** Query string, so `limit` arrives as text. */
export const CommentListQuerySchema = z.object({
  /** Id of the oldest comment already read. */
  before: IdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.commentsPerPage).default(50),
});

export const CommentListResponseSchema = z.object({
  schemaVersion: SchemaVersionSchema,
  /** Newest first. */
  comments: z.array(CommentSchema).max(LIMITS.commentsPerPage),
  /** Value of `before` for the next page, or null at the end. */
  nextBefore: IdSchema.nullable(),
});

export type Project = z.infer<typeof ProjectSchema>;
export type BoardColumn = z.infer<typeof BoardColumnSchema>;
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>;
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;
export type ProjectResponse = z.infer<typeof ProjectResponseSchema>;
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;
export type CreateColumnRequest = z.infer<typeof CreateColumnRequestSchema>;
export type RenameColumnRequest = z.infer<typeof RenameColumnRequestSchema>;
export type ReorderColumnsRequest = z.infer<typeof ReorderColumnsRequestSchema>;
export type DeleteColumnRequest = z.infer<typeof DeleteColumnRequestSchema>;
export type TaskCard = z.infer<typeof TaskCardSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;
export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;
export type MoveTaskRequest = z.infer<typeof MoveTaskRequestSchema>;
export type TaskResponse = z.infer<typeof TaskResponseSchema>;
export type BoardSnapshot = z.infer<typeof BoardSnapshotSchema>;
export type Comment = z.infer<typeof CommentSchema>;
export type CreateCommentRequest = z.infer<typeof CreateCommentRequestSchema>;
export type CommentResponse = z.infer<typeof CommentResponseSchema>;
export type CommentListQuery = z.infer<typeof CommentListQuerySchema>;
export type CommentListResponse = z.infer<typeof CommentListResponseSchema>;
