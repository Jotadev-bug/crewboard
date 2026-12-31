'use client';

import { HEARTBEAT_INTERVAL_SECONDS } from '@crewboard/protocol';
import { onlineManager, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';
import { useApi } from './context';
import { isTemporary } from './errors';
import { useLiveLost } from './live';
import { queryKeys } from './query-keys';

export { queryKeys };

export function useMe() {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: ({ signal }) => api.getMe(signal),
    select: ({ user }) => user,
  });
}

export function useOrganizations() {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.organizations,
    queryFn: ({ signal }) => api.listOrganizations(signal),
    select: ({ organizations }) => organizations,
  });
}

export function useBoard(orgId: string, projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.board(orgId, projectId),
    queryFn: ({ signal }) => api.getBoard(orgId, projectId, signal),
  });
}

/**
 * Beside a board, projects and members load after it: the event stream starts at its cursor, which
 * only covers what is read later (rest.md, loading order).
 */
export function useProjects(orgId: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.projects(orgId),
    queryFn: ({ signal }) => api.listProjects(orgId, signal),
    select: ({ projects }) => projects,
    enabled,
  });
}

export function useMembers(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.members(orgId),
    queryFn: ({ signal }) => api.listMembers(orgId, signal),
    select: ({ members }) => members,
    enabled,
  });
}

export function useInvitations(orgId: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.invitations(orgId),
    queryFn: ({ signal }) => api.listInvitations(orgId, signal),
    select: ({ invitations }) => invitations,
    enabled,
  });
}

/** Going offline has no event (ADR-010): asked again as often as hosts report, if the page is visible. */
export function useHosts(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.hosts(orgId),
    queryFn: ({ signal }) => api.listHosts(orgId, signal),
    select: ({ hosts }) => hosts,
    enabled,
    refetchInterval: HEARTBEAT_INTERVAL_SECONDS * 1_000,
  });
}

/** Going offline, a runtime that fails and a newer reading have no event either (ADR-011). */
const SESSIONS_INTERVAL_MS = HEARTBEAT_INTERVAL_SECONDS * 1_000;

/** The sessions linked to the tasks of a board. After it, like projects and members. */
export function useProjectSessions(orgId: string, projectId: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.projectSessions(orgId, projectId),
    queryFn: ({ signal }) => api.listSessions(orgId, { projectId }, signal),
    select: ({ sessions }) => sessions,
    refetchInterval: SESSIONS_INTERVAL_MS,
    enabled,
  });
}

export function useHostSessions(orgId: string, hostId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.hostSessions(orgId, hostId),
    queryFn: ({ signal }) => api.listSessions(orgId, { hostId }, signal),
    refetchInterval: SESSIONS_INTERVAL_MS,
  });
}

export function useHostGrants(orgId: string, hostId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.hostGrants(orgId, hostId),
    queryFn: ({ signal }) => api.listHostGrants(orgId, hostId, signal),
    select: ({ grants }) => grants,
  });
}

// A run carries the status of its host, and going offline has no event: read like the sessions.

/** The runs without a final state of a board, one per task at most. After it, like the sessions. */
export function useProjectRuns(orgId: string, projectId: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.projectRuns(orgId, projectId),
    queryFn: ({ signal }) => api.listRuns(orgId, { projectId }, signal),
    select: ({ runs }) => runs,
    refetchInterval: SESSIONS_INTERVAL_MS,
    enabled,
  });
}

export function useTaskRuns(orgId: string, taskId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.taskRuns(orgId, taskId),
    queryFn: ({ signal }) => api.listRuns(orgId, { taskId }, signal),
    select: ({ runs }) => runs,
    refetchInterval: SESSIONS_INTERVAL_MS,
  });
}

export function useRun(orgId: string, runId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.run(orgId, runId),
    queryFn: ({ signal }) => api.getRun(orgId, runId, signal),
    select: ({ run }) => run,
    refetchInterval: SESSIONS_INTERVAL_MS,
  });
}

export function useTaskReview(orgId: string, taskId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.taskReview(orgId, taskId),
    queryFn: ({ signal }) => api.getTaskReview(orgId, taskId, signal),
  });
}

/** Adding or removing one has no event: read again wherever they are shown. */
export function useRepositories(orgId: string, projectId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.repositories(orgId, projectId),
    queryFn: ({ signal }) => api.listRepositories(orgId, projectId, signal),
    select: ({ repositories }) => repositories,
    staleTime: 0,
  });
}

export function useTask(orgId: string, taskId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.task(orgId, taskId),
    queryFn: ({ signal }) => api.getTask(orgId, taskId, signal),
  });
}

/** The error of the query, or the last one while it keeps retrying. */
export const queryProblem = (query: UseQueryResult<unknown>): Error | null =>
  query.error ?? query.failureReason;

/**
 * True from the first failure until data arrives again, also between retries. Also while the event
 * stream is down, because then nobody says that something has changed.
 */
export function useConnectionLost(query: UseQueryResult<unknown>): boolean {
  const live = useLiveLost();
  const online = useSyncExternalStore(
    (listener) => onlineManager.subscribe(listener),
    () => onlineManager.isOnline(),
    () => true,
  );
  const [state, setState] = useState({ lost: false, loadedAt: query.dataUpdatedAt });
  const problem = queryProblem(query);
  const lost =
    (problem !== null && isTemporary(problem)) ||
    (state.lost && state.loadedAt === query.dataUpdatedAt);
  if (lost !== state.lost || state.loadedAt !== query.dataUpdatedAt) {
    setState({ lost, loadedAt: query.dataUpdatedAt });
  }
  return lost || live || !online;
}
