import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  type BoardSnapshot,
  BoardSnapshotSchema,
  canManageRole,
  CanonicalRemoteSchema,
  ChangePasswordRequestSchema,
  CommentListQuerySchema,
  CreateColumnRequestSchema,
  CreateCommentRequestSchema,
  CreateInvitationRequestSchema,
  CreateInvitationResponseSchema,
  CreateOrganizationRequestSchema,
  CreateProjectRequestSchema,
  CreateTaskRequestSchema,
  DomainEventSchema,
  InvitationListResponseSchema,
  InvitationTokenRequestSchema,
  LaunchAgentPayloadSchema,
  LIMITS,
  MeResponseSchema,
  MemberListResponseSchema,
  type MemberRole,
  MEMBER_ROLES,
  MoveTaskRequestSchema,
  RegisterRequestSchema,
  RemoveMemberRequestSchema,
  ReorderColumnsRequestSchema,
  ReviewUrlSchema,
  SignInRequestSchema,
  SlugSchema,
  TASK_STATES,
  UpdateMemberRequestSchema,
  UpdateProjectRequestSchema,
  type UpdateTaskRequest,
  UpdateTaskRequestSchema,
} from './index.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-28T12:00:00.000Z';
const v1 = { schemaVersion: 1 } as const;
const TOKEN = 'A'.repeat(43);
const PASSWORD = 'correct horse battery';

const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('shared text rules', () => {
  it.each([
    ['github.com/acme/demo', true],
    ['github.com/acme/.github', true],
    ['git.acme.internal/team/sub-group/demo', true],
    ['https://github.com/acme/demo', false],
    ['git@github.com:acme/demo', false],
    ['token@github.com/acme/demo', false],
    ['user:token@github.com/acme/demo', false],
    ['github.com/acme/demo.git', false],
    ['github.com/acme', false],
    ['github.com/acme/..', false],
    ['github.com/../../etc', false],
    ['github.com/acme/demo?token=x', false],
    ['/home/dev/demo', false],
    ['home/dev/demo', false],
    ['../dev/demo', false],
    ['C:/Users/dev/demo', false],
    ['C:\\Users\\dev\\demo', false],
    ['github.com/acme/demo\n', false],
    [`github.com/acme/${'x'.repeat(300)}`, false],
  ])('canonical remote %j: valid = %s', (value, valid) => {
    expect(accepts(CanonicalRemoteSchema, value)).toBe(valid);
  });

  it.each([
    ['https://github.com/acme/demo/pull/7', true],
    ['https://git.acme.internal:8443/acme/demo/-/merge_requests/7?tab=1#note', true],
    ['http://github.com/acme/demo/pull/7', false],
    ['javascript:alert(1)', false],
    ['data:text/html,x', false],
    ['file:///C:/Users/dev', false],
    ['https://user:token@github.com/acme/demo/pull/7', false],
    ['https://token@github.com/acme/demo/pull/7', false],
    ['https:/user:token@github.com/x', false],
    ['//github.com/acme', false],
    [`https://github.com/${'x'.repeat(2_048)}`, false],
  ])('review url %j: valid = %s', (value, valid) => {
    expect(accepts(ReviewUrlSchema, value)).toBe(valid);
  });

  it.each([
    ['acme', true],
    ['acme-labs-2', true],
    ['ab', false],
    ['Acme', false],
    ['-acme', false],
    ['acme-', false],
    ['ac--me', false],
    ['ac/me', false],
    ['x'.repeat(48), true],
    ['x'.repeat(49), false],
  ])('slug %j: valid = %s', (value, valid) => {
    expect(accepts(SlugSchema, value)).toBe(valid);
  });
});

describe('accounts', () => {
  const register = {
    ...v1,
    email: 'ana@demo.test',
    displayName: 'Ana',
    password: PASSWORD,
    invitationToken: TOKEN,
  };

  it('normalizes the email and the name, but never the password', () => {
    const parsed = RegisterRequestSchema.parse({
      ...register,
      email: '  Ana@Demo.TEST ',
      displayName: ' Ana ',
      password: ` ${PASSWORD} `,
    });
    expect(parsed).toEqual({ ...register, password: ` ${PASSWORD} ` });
  });

  it.each([
    ['email', 'not-an-email'],
    ['email', `${'x'.repeat(250)}@demo.test`],
    ['displayName', '   '],
    ['displayName', 'Ana\nadmin'],
    ['displayName', 'x'.repeat(LIMITS.displayName + 1)],
    ['password', 'x'.repeat(LIMITS.passwordMin - 1)],
    ['password', 'x'.repeat(LIMITS.passwordMax + 1)],
    ['invitationToken', uuid(1)],
    ['invitationToken', ''],
    ['schemaVersion', 2],
  ])('rejects a registration with %s = %j', (field, value) => {
    expect(accepts(RegisterRequestSchema, { ...register, [field]: value })).toBe(false);
  });

  it('accepts a registration without invitation; the API decides if it is allowed', () => {
    expect(accepts(RegisterRequestSchema, { ...register, invitationToken: undefined })).toBe(true);
  });

  it('does not reveal the password rules when signing in, but bounds its length', () => {
    const signIn = { ...v1, email: 'ana@demo.test', password: 'short' };
    expect(accepts(SignInRequestSchema, signIn)).toBe(true);
    expect(accepts(SignInRequestSchema, { ...signIn, password: '' })).toBe(false);
    expect(accepts(SignInRequestSchema, { ...signIn, password: 'x'.repeat(129) })).toBe(false);
  });

  it('applies the rules to the new password only', () => {
    const change = { ...v1, currentPassword: 'old', newPassword: PASSWORD };
    expect(accepts(ChangePasswordRequestSchema, change)).toBe(true);
    expect(accepts(ChangePasswordRequestSchema, { ...change, newPassword: 'short' })).toBe(false);
  });

  it('drops a session token added to a response by mistake', () => {
    const user = { id: uuid(1), email: 'ana@demo.test', displayName: 'Ana' };
    const leaky = { ...v1, token: 'secret', user: { ...user, password: 'secret' } };
    expect(MeResponseSchema.parse(leaky)).toEqual({ ...v1, user });
  });
});

describe('organizations, members and invitations', () => {
  it('requires name and slug, and ignores a role or an owner sent by the client', () => {
    const request = { ...v1, name: 'Acme', slug: 'acme' };
    expect(CreateOrganizationRequestSchema.parse({ ...request, role: 'owner' })).toEqual(request);
    expect(accepts(CreateOrganizationRequestSchema, { ...request, slug: undefined })).toBe(false);
    expect(accepts(CreateOrganizationRequestSchema, { ...request, name: ' ' })).toBe(false);
  });

  it('lets an owner manage every role and an admin everyone but owners', () => {
    const manageable = (actor: MemberRole) =>
      MEMBER_ROLES.filter((role) => canManageRole(actor, role));
    expect(manageable('owner')).toEqual(['owner', 'admin', 'member', 'viewer']);
    expect(manageable('admin')).toEqual(['admin', 'member', 'viewer']);
    expect(manageable('member')).toEqual([]);
    expect(manageable('viewer')).toEqual([]);
  });

  it('changes a role only with the role the caller saw', () => {
    const update = { ...v1, expectedRole: 'member', role: 'admin' };
    expect(accepts(UpdateMemberRequestSchema, update)).toBe(true);
    expect(accepts(UpdateMemberRequestSchema, { ...update, expectedRole: undefined })).toBe(false);
    expect(accepts(UpdateMemberRequestSchema, { ...update, role: 'superadmin' })).toBe(false);
    expect(accepts(UpdateMemberRequestSchema, { ...update, role: 'member,owner' })).toBe(false);
  });

  it('makes the caller say what happens to the tasks of a removed member', () => {
    expect(accepts(RemoveMemberRequestSchema, { ...v1, reassignTasksTo: null })).toBe(true);
    expect(accepts(RemoveMemberRequestSchema, { ...v1, reassignTasksTo: uuid(2) })).toBe(true);
    expect(accepts(RemoveMemberRequestSchema, v1)).toBe(false);
  });

  it('can hide the email of a member, but not omit it silently', () => {
    const member = { userId: uuid(1), displayName: 'Ana', email: null, role: 'viewer' };
    const list = (value: unknown) => ({ ...v1, members: [value] });
    expect(accepts(MemberListResponseSchema, list({ ...member, joinedAt: NOW }))).toBe(true);
    const noEmail = { ...member, joinedAt: NOW, email: undefined };
    expect(accepts(MemberListResponseSchema, list(noEmail))).toBe(false);
  });

  const invitation = {
    id: uuid(3),
    email: 'pablo@demo.test',
    role: 'member',
    invitedByUserId: uuid(1),
    createdAt: NOW,
    expiresAt: NOW,
  };

  it('shows the token only when creating the invitation', () => {
    const acceptUrl = `http://localhost:3000/invite#${TOKEN}`;
    const created = { ...v1, invitation, acceptUrl };
    expect(CreateInvitationResponseSchema.parse(created)).toEqual(created);
    expect(accepts(CreateInvitationResponseSchema, { ...created, acceptUrl: 'javascript:x' })).toBe(
      false,
    );
    const leaky = { ...invitation, token: TOKEN, tokenHash: 'secret' };
    expect(InvitationListResponseSchema.parse({ ...v1, invitations: [leaky] })).toEqual({
      ...v1,
      invitations: [invitation],
    });
  });

  it('needs one email and one known role to invite', () => {
    const request = { ...v1, email: 'Pablo@demo.test', role: 'member' };
    expect(CreateInvitationRequestSchema.parse(request).email).toBe('pablo@demo.test');
    expect(accepts(CreateInvitationRequestSchema, { ...request, role: undefined })).toBe(false);
    expect(accepts(CreateInvitationRequestSchema, { ...request, email: 'a@b.test,c@d.test' })).toBe(
      false,
    );
  });

  it('is accepted with its token, never with its id', () => {
    expect(accepts(InvitationTokenRequestSchema, { ...v1, token: TOKEN })).toBe(true);
    expect(accepts(InvitationTokenRequestSchema, { ...v1, token: invitation.id })).toBe(false);
  });
});

describe('projects and columns', () => {
  it('fills the optional fields of a new project', () => {
    expect(CreateProjectRequestSchema.parse({ ...v1, name: ' Demo ' })).toEqual({
      ...v1,
      name: 'Demo',
      description: '',
    });
  });

  it.each([
    [{ expectedVersion: 1, name: 'Demo' }, true],
    [{ expectedVersion: 1, description: '' }, true],
    [{ expectedVersion: 1, archived: false }, true],
    [{ expectedVersion: 1 }, false],
    [{ expectedVersion: 1, version: 9 }, false],
    [{ name: 'Demo' }, false],
    [{ expectedVersion: 0, name: 'Demo' }, false],
    [{ expectedVersion: '1', name: 'Demo' }, false],
  ])('project update %j: valid = %s', (body, valid) => {
    expect(accepts(UpdateProjectRequestSchema, { ...v1, ...body })).toBe(valid);
  });

  it('creates a column only with a known state', () => {
    const column = { ...v1, expectedVersion: 1, name: 'QA', kind: 'InReview' };
    expect(accepts(CreateColumnRequestSchema, column)).toBe(true);
    expect(accepts(CreateColumnRequestSchema, { ...column, kind: 'QA' })).toBe(false);
    expect(accepts(CreateColumnRequestSchema, { ...column, kind: undefined })).toBe(false);
  });

  it.each([
    [[uuid(1), uuid(2)], true],
    [[uuid(1), uuid(1)], false],
    [[], false],
    [Array.from({ length: LIMITS.columnsPerProject + 1 }, (_, n) => uuid(n)), false],
  ])('column order %#: valid = %s', (columnIds, valid) => {
    const body = { ...v1, expectedVersion: 1, columnIds };
    expect(accepts(ReorderColumnsRequestSchema, body)).toBe(valid);
  });
});

describe('tasks', () => {
  it('creates a task with only a title', () => {
    expect(CreateTaskRequestSchema.parse({ ...v1, title: 'Demo' })).toEqual({
      ...v1,
      title: 'Demo',
      description: '',
      priority: 'medium',
      assigneeUserId: null,
    });
  });

  it('ignores the fields that the server decides', () => {
    const extra = { orgId: uuid(1), projectId: uuid(2), position: 1, version: 7, state: 'Done' };
    const parsed = CreateTaskRequestSchema.parse({ ...v1, title: 'Demo', ...extra });
    for (const key of Object.keys(extra)) expect(parsed).not.toHaveProperty(key);
  });

  it.each([
    ['title', ''],
    ['title', 'one\ntwo'],
    ['title', 'x'.repeat(LIMITS.taskTitle + 1)],
    ['description', 'x'.repeat(LIMITS.taskInstructions + 1)],
    ['description', 'a\0b'],
    ['priority', 'critical'],
    ['assigneeUserId', 'ana'],
    ['columnId', null],
  ])('rejects a task with %s = %j', (field, value) => {
    expect(accepts(CreateTaskRequestSchema, { ...v1, title: 'Demo', [field]: value })).toBe(false);
  });

  it('distinguishes unassigning from not changing the assignee', () => {
    const base = { ...v1, expectedVersion: 3 };
    expect(UpdateTaskRequestSchema.parse({ ...base, assigneeUserId: null })).toHaveProperty(
      'assigneeUserId',
      null,
    );
    expect(UpdateTaskRequestSchema.parse({ ...base, title: 'x' })).not.toHaveProperty(
      'assigneeUserId',
    );
    expectTypeOf<UpdateTaskRequest['expectedVersion']>().toEqualTypeOf<number>();
    expectTypeOf<UpdateTaskRequest['title']>().toEqualTypeOf<string | undefined>();
  });

  it.each([
    [{ expectedVersion: 3 }, false],
    [{ title: 'x' }, false],
    // The column has its own route, which checks the transition.
    [{ expectedVersion: 3, columnId: uuid(1) }, false],
    [{ expectedVersion: 3, archived: true }, true],
    [{ expectedVersion: 3, title: undefined }, false],
  ])('task update %j: valid = %s', (body, valid) => {
    expect(accepts(UpdateTaskRequestSchema, { ...v1, ...body })).toBe(valid);
  });

  it.each([
    ['between two cards', { previousTaskId: uuid(1), nextTaskId: uuid(2) }, true],
    ['first', { previousTaskId: null, nextTaskId: uuid(2) }, true],
    ['last', { previousTaskId: uuid(1), nextTaskId: null }, true],
    ['into an empty column', { previousTaskId: null, nextTaskId: null }, true],
    ['with the same neighbor twice', { previousTaskId: uuid(1), nextTaskId: uuid(1) }, false],
    ['without saying one side', { previousTaskId: uuid(1) }, false],
    ['with a position', { position: 1024 }, false],
  ])('moves a card %s: valid = %s', (_name, neighbors, valid) => {
    const move = { ...v1, expectedVersion: 1, columnId: uuid(9), ...neighbors };
    expect(accepts(MoveTaskRequestSchema, move)).toBe(valid);
  });

  it('fits the largest task in the body limit, even fully escaped', () => {
    const task = {
      ...v1,
      title: '€'.repeat(LIMITS.taskTitle),
      // JSON writes it as \u0001: six bytes, the worst case.
      description: '\u0001'.repeat(LIMITS.taskInstructions),
      priority: 'medium',
      assigneeUserId: uuid(1),
      columnId: uuid(2),
    };
    expect(accepts(CreateTaskRequestSchema, task)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(task))).toBeLessThan(LIMITS.webBodyBytes);
  });

  it('always yields a title and a description that can be launched', () => {
    const { title, description } = CreateTaskRequestSchema.parse({
      ...v1,
      title: 'x'.repeat(LIMITS.taskTitle),
      description: 'x'.repeat(LIMITS.taskInstructions),
    });
    const payload = {
      runId: uuid(1),
      adapterType: 'mock',
      repositoryRef: 'demo',
      agentType: 'codex',
      taskTitle: title,
      taskInstructions: description,
    };
    expect(accepts(LaunchAgentPayloadSchema, payload)).toBe(true);
  });
});

describe('comments', () => {
  it.each([
    ['Looks good', true],
    ['two\nlines', true],
    ['  \n ', false],
    ['a\0b', false],
    ['x'.repeat(LIMITS.comment + 1), false],
  ])('body %#: valid = %s', (body, valid) => {
    expect(accepts(CreateCommentRequestSchema, { ...v1, body })).toBe(valid);
  });

  it.each([
    [{}, { limit: 50 }],
    [
      { limit: '10', before: uuid(1) },
      { limit: 10, before: uuid(1) },
    ],
  ])('reads the query string %j', (query, expected) => {
    expect(CommentListQuerySchema.parse(query)).toEqual(expected);
  });

  it.each([{ limit: '0' }, { limit: '101' }, { limit: 'all' }, { before: '7' }])(
    'rejects the query string %j',
    (query) => {
      expect(accepts(CommentListQuerySchema, query)).toBe(false);
    },
  );
});

describe('board snapshot', () => {
  const card = {
    id: uuid(20),
    columnId: uuid(10),
    title: 'Demo',
    priority: 'medium',
    assigneeUserId: null,
    version: 1,
    updatedAt: NOW,
  } as const;
  const board: BoardSnapshot = {
    ...v1,
    cursor: '128',
    project: {
      id: uuid(1),
      name: 'Demo',
      description: '',
      version: 1,
      createdAt: NOW,
      archivedAt: null,
    },
    columns: TASK_STATES.map((kind, n) => ({ id: uuid(10 + n), name: kind, kind })),
    tasks: [card],
  };

  it('accepts a board and keeps internal fields out', () => {
    const leaky = { ...board, tasks: [{ ...card, position: 1024, description: 'long' }] };
    expect(BoardSnapshotSchema.parse(leaky)).toEqual(board);
  });

  it.each([
    ['no cursor', { cursor: undefined }],
    ['a numeric cursor', { cursor: 128 }],
    ['a negative cursor', { cursor: '-1' }],
    ['too many tasks', { tasks: Array(LIMITS.tasksPerBoard + 1).fill(card) }],
    ['an unknown column state', { columns: [{ id: uuid(1), name: 'QA', kind: 'QA' }] }],
  ])('rejects %s', (_name, change) => {
    expect(accepts(BoardSnapshotSchema, { ...board, ...change })).toBe(false);
  });
});

describe('events of members and projects', () => {
  const event = { ...v1, eventId: uuid(1), orgId: uuid(2), resourceId: uuid(3), occurredAt: NOW };

  it.each([
    ['member.changed', { role: 'admin' }, true],
    ['member.changed', { role: null }, true],
    ['member.changed', {}, false],
    ['project.created', { version: 1 }, true],
    ['project.updated', { version: 2 }, true],
    ['project.updated', {}, false],
  ])('%s with %j: valid = %s', (type, payload, valid) => {
    expect(accepts(DomainEventSchema, { ...event, type, payload })).toBe(valid);
  });

  it('never carries names or emails', () => {
    const payload = { role: 'admin', email: 'ana@demo.test', displayName: 'Ana' };
    expect(DomainEventSchema.parse({ ...event, type: 'member.changed', payload }).payload).toEqual({
      role: 'admin',
    });
  });
});
