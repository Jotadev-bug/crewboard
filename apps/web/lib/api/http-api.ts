import {
  BoardSnapshotSchema,
  CreateInvitationResponseSchema,
  CreatePairingCodeResponseSchema,
  ErrorResponseSchema,
  HostGrantListResponseSchema,
  HostListResponseSchema,
  IdSchema,
  InvitationListResponseSchema,
  InvitationPreviewResponseSchema,
  MemberListResponseSchema,
  MemberResponseSchema,
  MeResponseSchema,
  OrganizationListResponseSchema,
  OrganizationResponseSchema,
  ProjectListResponseSchema,
  ProjectResponseSchema,
  RepositoryListResponseSchema,
  RepositoryResponseSchema,
  RepositoryWebhookResponseSchema,
  RunListResponseSchema,
  RunResponseSchema,
  SessionListResponseSchema,
  TaskResponseSchema,
  TaskReviewResponseSchema,
} from '@crewboard/protocol';
import type { CrewboardApi } from './client';
import { ApiError, NoResponseError } from './errors';

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** The browser would wait for minutes on a connection that no longer answers. */
const TIMEOUT_MS = 30_000;

/**
 * Builds a path from literal text and ids. An id may come from the address bar: one that is not a
 * UUID gets the same answer as in the API, without asking it.
 */
function path(parts: TemplateStringsArray, ...ids: string[]): string {
  if (!ids.every((id) => IdSchema.safeParse(id).success)) throw new ApiError('not_found');
  return String.raw({ raw: parts }, ...ids);
}

/** The API of docs/protocol/rest.md, on the same origin (proxy.ts). The cookie travels on its own. */
export class HttpApi implements CrewboardApi {
  getMe = (signal?: AbortSignal) => get('/me', MeResponseSchema, signal);
  register: CrewboardApi['register'] = (body) => post('/auth/register', MeResponseSchema, body);
  signIn: CrewboardApi['signIn'] = (body) => post('/auth/sign-in', MeResponseSchema, body);
  signOut = () => post<void>('/auth/sign-out', null);
  changePassword: CrewboardApi['changePassword'] = (body) =>
    post('/auth/change-password', null, body);
  revokeSessions = () => post<void>('/auth/revoke-sessions', null);
  resetPassword: CrewboardApi['resetPassword'] = (body) => post('/auth/reset-password', null, body);

  previewInvitation: CrewboardApi['previewInvitation'] = (body, signal) =>
    post('/invitations/preview', InvitationPreviewResponseSchema, body, signal);
  acceptInvitation: CrewboardApi['acceptInvitation'] = (body) =>
    post('/invitations/accept', OrganizationResponseSchema, body);

  listOrganizations = (signal?: AbortSignal) =>
    get('/organizations', OrganizationListResponseSchema, signal);
  listMembers: CrewboardApi['listMembers'] = async (orgId, signal) =>
    get(path`/organizations/${orgId}/members`, MemberListResponseSchema, signal);
  updateMember: CrewboardApi['updateMember'] = async (orgId, userId, body) =>
    patch(path`/organizations/${orgId}/members/${userId}`, MemberResponseSchema, body);
  removeMember: CrewboardApi['removeMember'] = async (orgId, userId, body) =>
    post(path`/organizations/${orgId}/members/${userId}/remove`, null, body);
  listInvitations: CrewboardApi['listInvitations'] = async (orgId, signal) =>
    get(path`/organizations/${orgId}/invitations`, InvitationListResponseSchema, signal);
  createInvitation: CrewboardApi['createInvitation'] = async (orgId, body) =>
    post(path`/organizations/${orgId}/invitations`, CreateInvitationResponseSchema, body);
  revokeInvitation: CrewboardApi['revokeInvitation'] = async (orgId, invitationId) =>
    post(path`/organizations/${orgId}/invitations/${invitationId}/revoke`, null);

  listHosts: CrewboardApi['listHosts'] = async (orgId, signal) =>
    get(path`/organizations/${orgId}/hosts`, HostListResponseSchema, signal);
  createPairingCode: CrewboardApi['createPairingCode'] = async (orgId) =>
    post(path`/organizations/${orgId}/pairing-codes`, CreatePairingCodeResponseSchema);
  revokeHost: CrewboardApi['revokeHost'] = async (orgId, hostId) =>
    post(path`/organizations/${orgId}/hosts/${hostId}/revoke`, null);
  listHostGrants: CrewboardApi['listHostGrants'] = async (orgId, hostId, signal) =>
    get(path`/organizations/${orgId}/hosts/${hostId}/grants`, HostGrantListResponseSchema, signal);
  setHostGrants: CrewboardApi['setHostGrants'] = async (orgId, hostId, userId, body) =>
    request('PUT', path`/organizations/${orgId}/hosts/${hostId}/grants/${userId}`, null, body);

  listSessions: CrewboardApi['listSessions'] = async (orgId, { projectId, hostId }, signal) => {
    const filter =
      projectId !== undefined
        ? path`?projectId=${projectId}`
        : hostId !== undefined
          ? path`?hostId=${hostId}`
          : '';
    const url = `${path`/organizations/${orgId}/sessions`}${filter}`;
    return get(url, SessionListResponseSchema, signal);
  };
  linkSession: CrewboardApi['linkSession'] = async (orgId, taskId, sessionId) =>
    request('PUT', path`/organizations/${orgId}/tasks/${taskId}/sessions/${sessionId}`, null);
  unlinkSession: CrewboardApi['unlinkSession'] = async (orgId, taskId, sessionId) =>
    request('DELETE', path`/organizations/${orgId}/tasks/${taskId}/sessions/${sessionId}`, null);

  listRuns: CrewboardApi['listRuns'] = async (orgId, { projectId, taskId }, signal) => {
    const filter =
      projectId !== undefined ? path`projectId=${projectId}` : path`taskId=${taskId ?? ''}`;
    const url = `${path`/organizations/${orgId}/runs`}?${filter}`;
    return get(url, RunListResponseSchema, signal);
  };
  getRun: CrewboardApi['getRun'] = async (orgId, runId, signal) =>
    get(path`/organizations/${orgId}/runs/${runId}`, RunResponseSchema, signal);
  createRun: CrewboardApi['createRun'] = async (orgId, taskId, body, idempotencyKey) =>
    request(
      'POST',
      path`/organizations/${orgId}/tasks/${taskId}/runs`,
      RunResponseSchema,
      body,
      undefined,
      { 'idempotency-key': idempotencyKey },
    );
  sendRunMessage: CrewboardApi['sendRunMessage'] = async (orgId, runId, body, idempotencyKey) =>
    request(
      'POST',
      path`/organizations/${orgId}/runs/${runId}/messages`,
      RunResponseSchema,
      body,
      undefined,
      { 'idempotency-key': idempotencyKey },
    );
  cancelRun: CrewboardApi['cancelRun'] = async (orgId, runId, idempotencyKey) =>
    request(
      'POST',
      path`/organizations/${orgId}/runs/${runId}/cancel`,
      RunResponseSchema,
      undefined,
      undefined,
      { 'idempotency-key': idempotencyKey },
    );
  attachRunSession: CrewboardApi['attachRunSession'] = async (orgId, runId, body) =>
    post(path`/organizations/${orgId}/runs/${runId}/attach`, RunResponseSchema, body);
  closeRun: CrewboardApi['closeRun'] = async (orgId, runId, body) =>
    post(path`/organizations/${orgId}/runs/${runId}/close`, RunResponseSchema, body);

  listProjects: CrewboardApi['listProjects'] = async (orgId, signal) =>
    get(path`/organizations/${orgId}/projects`, ProjectListResponseSchema, signal);
  createProject: CrewboardApi['createProject'] = async (orgId, body) =>
    post(path`/organizations/${orgId}/projects`, ProjectResponseSchema, body);
  updateProject: CrewboardApi['updateProject'] = async (orgId, projectId, body) =>
    patch(path`/organizations/${orgId}/projects/${projectId}`, ProjectResponseSchema, body);
  createColumn: CrewboardApi['createColumn'] = async (orgId, projectId, body) =>
    post(path`/organizations/${orgId}/projects/${projectId}/columns`, ProjectResponseSchema, body);
  renameColumn: CrewboardApi['renameColumn'] = async (orgId, projectId, columnId, body) =>
    patch(
      path`/organizations/${orgId}/projects/${projectId}/columns/${columnId}`,
      ProjectResponseSchema,
      body,
    );
  reorderColumns: CrewboardApi['reorderColumns'] = async (orgId, projectId, body) =>
    post(
      path`/organizations/${orgId}/projects/${projectId}/columns/reorder`,
      ProjectResponseSchema,
      body,
    );
  deleteColumn: CrewboardApi['deleteColumn'] = async (orgId, projectId, columnId, body) =>
    post(
      path`/organizations/${orgId}/projects/${projectId}/columns/${columnId}/delete`,
      ProjectResponseSchema,
      body,
    );

  listRepositories: CrewboardApi['listRepositories'] = async (orgId, projectId, signal) =>
    get(
      path`/organizations/${orgId}/projects/${projectId}/repositories`,
      RepositoryListResponseSchema,
      signal,
    );
  createRepository: CrewboardApi['createRepository'] = async (orgId, projectId, body) =>
    post(
      path`/organizations/${orgId}/projects/${projectId}/repositories`,
      RepositoryResponseSchema,
      body,
    );
  deleteRepository: CrewboardApi['deleteRepository'] = async (orgId, projectId, id) =>
    request('DELETE', path`/organizations/${orgId}/projects/${projectId}/repositories/${id}`, null);
  getRepositoryWebhook: CrewboardApi['getRepositoryWebhook'] = async (orgId, projectId, id) =>
    get(
      path`/organizations/${orgId}/projects/${projectId}/repositories/${id}/webhook`,
      RepositoryWebhookResponseSchema,
    );
  getTaskReview: CrewboardApi['getTaskReview'] = async (orgId, taskId, signal) =>
    get(path`/organizations/${orgId}/tasks/${taskId}/review`, TaskReviewResponseSchema, signal);
  createTaskReference: CrewboardApi['createTaskReference'] = async (orgId, taskId, body) =>
    post(path`/organizations/${orgId}/tasks/${taskId}/references`, TaskReviewResponseSchema, body);
  deleteTaskReference: CrewboardApi['deleteTaskReference'] = async (orgId, taskId, id) =>
    request('DELETE', path`/organizations/${orgId}/tasks/${taskId}/references/${id}`, null);

  openEvents: CrewboardApi['openEvents'] = (orgId, after) =>
    new EventSource(
      `/api/v1${path`/organizations/${orgId}/events`}${after ? `?after=${encodeURIComponent(after)}` : ''}`,
    );

  getBoard: CrewboardApi['getBoard'] = async (orgId, projectId, signal) =>
    get(path`/organizations/${orgId}/projects/${projectId}/board`, BoardSnapshotSchema, signal);
  getTask: CrewboardApi['getTask'] = async (orgId, taskId, signal) =>
    get(path`/organizations/${orgId}/tasks/${taskId}`, TaskResponseSchema, signal);
  createTask: CrewboardApi['createTask'] = async (orgId, projectId, body) =>
    post(path`/organizations/${orgId}/projects/${projectId}/tasks`, TaskResponseSchema, body);
  updateTask: CrewboardApi['updateTask'] = async (orgId, taskId, body) =>
    patch(path`/organizations/${orgId}/tasks/${taskId}`, TaskResponseSchema, body);
  moveTask: CrewboardApi['moveTask'] = async (orgId, taskId, body) =>
    post(path`/organizations/${orgId}/tasks/${taskId}/move`, TaskResponseSchema, body);
}

const get = <T>(url: string, schema: Schema<T>, signal?: AbortSignal) =>
  request('GET', url, schema, undefined, signal);
const post = <T>(url: string, schema: Schema<T> | null, body?: object, signal?: AbortSignal) =>
  request('POST', url, schema, body, signal);
const patch = <T>(url: string, schema: Schema<T>, body: object) =>
  request('PATCH', url, schema, body);

/** Without a schema, no body is expected. */
async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  schema: Schema<T> | null,
  body?: object,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  let content: string;
  try {
    response = await fetch(`/api/v1${url}`, {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: 'no-store',
      headers: { ...(body && { 'content-type': 'application/json' }), ...headers },
      ...(body && { body: JSON.stringify(body) }),
    });
    content = await response.text();
  } catch {
    // Cancelled by the page, which is not a problem of the network.
    signal?.throwIfAborted();
    throw new NoResponseError();
  }
  const value = parseJson(content);

  if (!response.ok) {
    const error = ErrorResponseSchema.safeParse(value);
    // It was not the API who answered, but a proxy: it does not say what happened behind it.
    if (!error.success) throw new NoResponseError();
    const { code, requestId } = error.data.error;
    throw new ApiError(code, requestId, retryAfter(response));
  }
  if (!schema) return undefined as T;
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  // A change that was answered this way was made: the page has to load how things are.
  if (method !== 'GET') throw new NoResponseError();
  throw new ApiError('invalid_answer');
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

function retryAfter(response: Response): number | null {
  const seconds = Number(response.headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}
