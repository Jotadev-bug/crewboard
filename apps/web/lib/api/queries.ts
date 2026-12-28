'use client';

import { onlineManager, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';
import { useApi } from './context';
import { isTemporary } from './errors';

export const queryKeys = {
  organizations: ['organizations'] as const,
  projects: (orgId: string) => ['org', orgId, 'projects'] as const,
  members: (orgId: string) => ['org', orgId, 'members'] as const,
  board: (orgId: string, projectId: string) => ['org', orgId, 'board', projectId] as const,
  task: (orgId: string, taskId: string) => ['org', orgId, 'task', taskId] as const,
};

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
 * Projects and members load after the board, whose cursor only covers what is read later (rest.md,
 * loading order). It does not matter until DEV-008 opens the event stream, but then it does.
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

/** True from the first failure until data arrives again, also between retries. */
export function useConnectionLost(query: UseQueryResult<unknown>): boolean {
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
  return lost || !online;
}
