'use client';

import { type BoardSnapshot, PROTOCOL_VERSION, type Task } from '@crewboard/protocol';
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../../lib/api/context';
import { ApiError, isConflict, NoResponseError } from '../../lib/api/errors';
import { queryKeys } from '../../lib/api/queries';
import { text } from '../../lib/text';
import { applyMove, type Move, withTask } from './model';
import { useBoardNotices } from './notices';

interface MoveVariables extends Move {
  title: string;
  /** The version the person saw. */
  expectedVersion: number;
}

export const describeError = (error: unknown): string =>
  error instanceof ApiError
    ? text.error.byCode(error.code)
    : error instanceof NoResponseError
      ? text.error.noResponse
      : text.error.unexpected;

export function useBoardChanges(orgId: string, board: BoardSnapshot, loadedAt: number) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { report, uncertain, markUncertain } = useBoardNotices();
  const { id: projectId, name: projectName } = board.project;
  const project = { id: projectId, name: projectName };
  const boardKey = queryKeys.board(orgId, projectId);
  const moveKey = ['move', projectId];

  const lastLoad = () => queryClient.getQueryState(boardKey)?.dataUpdatedAt ?? 0;

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: boardKey });
  };

  /** An older read still on its way must not undo what the API has just confirmed. */
  const applyAnswer = async (task: Task, move?: Move) => {
    await queryClient.cancelQueries({ queryKey: boardKey });
    queryClient.setQueryData<BoardSnapshot>(
      boardKey,
      (current) =>
        current &&
        withTask(move ? { ...current, tasks: applyMove(current.tasks, move) } : current, task),
      // This is one task, not a load: the age of the rest does not change.
      { updatedAt: lastLoad() },
    );
    queryClient.setQueryData(queryKeys.task(orgId, task.id), {
      schemaVersion: PROTOCOL_VERSION,
      task,
    });
    reload();
  };

  const moveMutation = useMutation({
    mutationKey: moveKey,
    // One at a time: the neighbours of the second already count on the first.
    scope: { id: `move-${projectId}` },
    mutationFn: ({
      taskId,
      columnId,
      previousTaskId,
      nextTaskId,
      expectedVersion,
    }: MoveVariables) =>
      api.moveTask(orgId, taskId, {
        schemaVersion: PROTOCOL_VERSION,
        expectedVersion,
        columnId,
        previousTaskId,
        nextTaskId,
      }),
    onSuccess: ({ task }, move) => applyAnswer(task, move),
    onError: (error, { taskId, title }) => {
      const lost = error instanceof NoResponseError;
      const failedAt = lastLoad();
      if (lost) markUncertain(taskId, failedAt);
      // The role shown may be out of date.
      if (error instanceof ApiError && error.code === 'forbidden') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.organizations });
      }
      report({
        project,
        title: lost ? text.change.uncertainTitle(title) : text.change.moveFailed(title),
        detail: describeError(error),
        needsReload: lost || isConflict(error),
        loadedAt: failedAt,
      });
      reload();
    },
  });

  const pendingMoves = useMutationState({
    filters: { mutationKey: moveKey, status: 'pending' },
    select: (mutation) => mutation.state.variables as MoveVariables,
  });

  return {
    /** With the moves that wait for an answer. If one fails, it simply stops being here. */
    tasks: pendingMoves.reduce(applyMove, board.tasks),
    saving: new Set(pendingMoves.map(({ taskId }) => taskId)) as ReadonlySet<string>,
    isUncertain: (taskId: string) => uncertain.get(taskId) === loadedAt,
    move: moveMutation.mutate,
    /** The card is not as it was when the person picked it up: nothing is sent. */
    refuseMove: (title: string, detail: string) =>
      report({
        project,
        title: text.change.moveFailed(title),
        detail,
        needsReload: false,
        loadedAt,
      }),
    applyAnswer,
    reload,
  };
}

export type BoardChanges = ReturnType<typeof useBoardChanges>;
