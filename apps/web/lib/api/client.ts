import type {
  BoardSnapshot,
  ChangePasswordRequest,
  CreateColumnRequest,
  CreateInvitationRequest,
  CreateInvitationResponse,
  CreatePairingCodeResponse,
  CreateProjectRequest,
  CreateTaskRequest,
  DeleteColumnRequest,
  HostListResponse,
  InvitationListResponse,
  InvitationPreviewResponse,
  InvitationTokenRequest,
  MemberListResponse,
  MemberResponse,
  MeResponse,
  MoveTaskRequest,
  OrganizationListResponse,
  OrganizationResponse,
  ProjectListResponse,
  ProjectResponse,
  RegisterRequest,
  RemoveMemberRequest,
  RenameColumnRequest,
  ReorderColumnsRequest,
  ResetPasswordRequest,
  SessionListQuery,
  SessionListResponse,
  SignInRequest,
  TaskResponse,
  UpdateMemberRequest,
  UpdateProjectRequest,
  UpdateTaskRequest,
} from '@crewboard/protocol';

/**
 * What the pages need from the API, one method per route of docs/protocol/rest.md. Components only
 * know this interface. An implementation validates every answer with its schema and rejects with
 * ApiError, or with NoResponseError if it cannot know what happened.
 */
export interface CrewboardApi {
  getMe(signal?: AbortSignal): Promise<MeResponse>;
  register(body: RegisterRequest): Promise<MeResponse>;
  signIn(body: SignInRequest): Promise<MeResponse>;
  signOut(): Promise<void>;
  changePassword(body: ChangePasswordRequest): Promise<void>;
  revokeSessions(): Promise<void>;
  resetPassword(body: ResetPasswordRequest): Promise<void>;

  previewInvitation(
    body: InvitationTokenRequest,
    signal?: AbortSignal,
  ): Promise<InvitationPreviewResponse>;
  acceptInvitation(body: InvitationTokenRequest): Promise<OrganizationResponse>;

  listOrganizations(signal?: AbortSignal): Promise<OrganizationListResponse>;
  listMembers(orgId: string, signal?: AbortSignal): Promise<MemberListResponse>;
  updateMember(orgId: string, userId: string, body: UpdateMemberRequest): Promise<MemberResponse>;
  removeMember(orgId: string, userId: string, body: RemoveMemberRequest): Promise<void>;
  listInvitations(orgId: string, signal?: AbortSignal): Promise<InvitationListResponse>;
  createInvitation(orgId: string, body: CreateInvitationRequest): Promise<CreateInvitationResponse>;
  revokeInvitation(orgId: string, invitationId: string): Promise<void>;

  listHosts(orgId: string, signal?: AbortSignal): Promise<HostListResponse>;
  createPairingCode(orgId: string): Promise<CreatePairingCodeResponse>;
  revokeHost(orgId: string, hostId: string): Promise<void>;

  listSessions(
    orgId: string,
    query: SessionListQuery,
    signal?: AbortSignal,
  ): Promise<SessionListResponse>;
  linkSession(orgId: string, taskId: string, sessionId: string): Promise<void>;
  unlinkSession(orgId: string, taskId: string, sessionId: string): Promise<void>;

  listProjects(orgId: string, signal?: AbortSignal): Promise<ProjectListResponse>;
  createProject(orgId: string, body: CreateProjectRequest): Promise<ProjectResponse>;
  updateProject(
    orgId: string,
    projectId: string,
    body: UpdateProjectRequest,
  ): Promise<ProjectResponse>;
  createColumn(
    orgId: string,
    projectId: string,
    body: CreateColumnRequest,
  ): Promise<ProjectResponse>;
  renameColumn(
    orgId: string,
    projectId: string,
    columnId: string,
    body: RenameColumnRequest,
  ): Promise<ProjectResponse>;
  reorderColumns(
    orgId: string,
    projectId: string,
    body: ReorderColumnsRequest,
  ): Promise<ProjectResponse>;
  deleteColumn(
    orgId: string,
    projectId: string,
    columnId: string,
    body: DeleteColumnRequest,
  ): Promise<ProjectResponse>;

  /**
   * Changes of the organization since that cursor or, without it, from now on. Null if this
   * implementation has none. Only LiveUpdates uses it.
   */
  openEvents(orgId: string, after?: string): EventSource | null;

  getBoard(orgId: string, projectId: string, signal?: AbortSignal): Promise<BoardSnapshot>;
  getTask(orgId: string, taskId: string, signal?: AbortSignal): Promise<TaskResponse>;
  createTask(orgId: string, projectId: string, body: CreateTaskRequest): Promise<TaskResponse>;
  updateTask(orgId: string, taskId: string, body: UpdateTaskRequest): Promise<TaskResponse>;
  moveTask(orgId: string, taskId: string, body: MoveTaskRequest): Promise<TaskResponse>;
}
