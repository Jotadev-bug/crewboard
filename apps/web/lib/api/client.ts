import type {
  BoardSnapshot,
  CreateTaskRequest,
  MemberListResponse,
  MoveTaskRequest,
  OrganizationListResponse,
  ProjectListResponse,
  TaskResponse,
  UpdateTaskRequest,
} from '@crewboard/protocol';

/**
 * What the board needs from the API, one method per route of docs/protocol/rest.md. Components only
 * know this interface. An implementation validates every answer with its schema and rejects with
 * ApiError, or with NoResponseError if it cannot know what happened.
 */
export interface CrewboardApi {
  listOrganizations(signal?: AbortSignal): Promise<OrganizationListResponse>;
  listProjects(orgId: string, signal?: AbortSignal): Promise<ProjectListResponse>;
  listMembers(orgId: string, signal?: AbortSignal): Promise<MemberListResponse>;
  getBoard(orgId: string, projectId: string, signal?: AbortSignal): Promise<BoardSnapshot>;
  getTask(orgId: string, taskId: string, signal?: AbortSignal): Promise<TaskResponse>;
  createTask(orgId: string, projectId: string, body: CreateTaskRequest): Promise<TaskResponse>;
  updateTask(orgId: string, taskId: string, body: UpdateTaskRequest): Promise<TaskResponse>;
  moveTask(orgId: string, taskId: string, body: MoveTaskRequest): Promise<TaskResponse>;
}
