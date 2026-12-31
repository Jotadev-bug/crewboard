import type {
  AttachRunSessionRequest,
  BoardSnapshot,
  ChangePasswordRequest,
  CloseRunRequest,
  CreateColumnRequest,
  CreateInvitationRequest,
  CreateInvitationResponse,
  CreatePairingCodeResponse,
  CreateProjectRequest,
  CreateRepositoryRequest,
  CreateRunRequest,
  CreateTaskReferenceRequest,
  CreateTaskRequest,
  DeleteColumnRequest,
  HostGrantListResponse,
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
  RepositoryListResponse,
  RepositoryResponse,
  RepositoryWebhookResponse,
  RunListQuery,
  RunListResponse,
  RunResponse,
  SendRunMessageRequest,
  SessionListQuery,
  SessionListResponse,
  SetHostGrantsRequest,
  SignInRequest,
  TaskResponse,
  TaskReviewResponse,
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
  listHostGrants(
    orgId: string,
    hostId: string,
    signal?: AbortSignal,
  ): Promise<HostGrantListResponse>;
  /** Replaces every grant of that person on that host. */
  setHostGrants(
    orgId: string,
    hostId: string,
    userId: string,
    body: SetHostGrantsRequest,
  ): Promise<void>;

  listSessions(
    orgId: string,
    query: SessionListQuery,
    signal?: AbortSignal,
  ): Promise<SessionListResponse>;
  linkSession(orgId: string, taskId: string, sessionId: string): Promise<void>;
  unlinkSession(orgId: string, taskId: string, sessionId: string): Promise<void>;

  listRuns(orgId: string, query: RunListQuery, signal?: AbortSignal): Promise<RunListResponse>;
  getRun(orgId: string, runId: string, signal?: AbortSignal): Promise<RunResponse>;
  /** The same key for the same request never makes a second run (ADR-008). */
  createRun(
    orgId: string,
    taskId: string,
    body: CreateRunRequest,
    idempotencyKey: string,
  ): Promise<RunResponse>;
  /** Asks the host to give the agent a message. Taken does not mean answered (DEV-016). */
  sendRunMessage(
    orgId: string,
    runId: string,
    body: SendRunMessageRequest,
    idempotencyKey: string,
  ): Promise<RunResponse>;
  /** Asks the host to stop the agent. The run goes on until someone closes it. */
  cancelRun(orgId: string, runId: string, idempotencyKey: string): Promise<RunResponse>;
  attachRunSession(
    orgId: string,
    runId: string,
    body: AttachRunSessionRequest,
  ): Promise<RunResponse>;
  closeRun(orgId: string, runId: string, body: CloseRunRequest): Promise<RunResponse>;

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

  /** The only ones that the references of its tasks can point to. */
  listRepositories(
    orgId: string,
    projectId: string,
    signal?: AbortSignal,
  ): Promise<RepositoryListResponse>;
  createRepository(
    orgId: string,
    projectId: string,
    body: CreateRepositoryRequest,
  ): Promise<RepositoryResponse>;
  deleteRepository(orgId: string, projectId: string, repositoryId: string): Promise<void>;
  /** Its secret is only for whoever sets up GitHub. */
  getRepositoryWebhook(
    orgId: string,
    projectId: string,
    repositoryId: string,
  ): Promise<RepositoryWebhookResponse>;
  getTaskReview(orgId: string, taskId: string, signal?: AbortSignal): Promise<TaskReviewResponse>;
  createTaskReference(
    orgId: string,
    taskId: string,
    body: CreateTaskReferenceRequest,
  ): Promise<TaskReviewResponse>;
  deleteTaskReference(orgId: string, taskId: string, referenceId: string): Promise<void>;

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
