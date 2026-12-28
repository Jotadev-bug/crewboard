'use client';

import { type BoardSnapshot, PROTOCOL_VERSION, type Task } from '@crewboard/protocol';
import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../lib/api/context';
import { ApiError, isConflict, NoResponseError } from '../../lib/api/errors';
import { queryKeys } from '../../lib/api/queries';
import { text } from '../../lib/text';
import { applyMove, type Move, withTask } from './model';

interface MoveVariables extends Move {
  title: string;
  /** The version the person saw. */
  expectedVersion: number;
}

export interface Problem {
  id: number;
  title: string;
  detail: string;
  /** The board has to be loaded again to know how things are. */
  needsReload: boolean;
  /** `dataUpdatedAt` of the board when it happened. */
  loadedAt: number;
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
  const projectId = board.project.id;
  const boardKey = queryKeys.board(orgId, projectId);
  const moveKey = ['move', projectId];
  const [problems, setProblems] = useState<Problem[]>([]);
  /** Task id -> `loadedAt` when the answer to its change was lost. */
  const [uncertain, setUncertain] = useState<ReadonlyMap<string, number>>(new Map());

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
      if (lost) setUncertain((current) => new Map(current).set(taskId, failedAt));
      // The role shown may be out of date.
      if (error instanceof ApiError && error.code === 'forbidden') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.organizations });
      }
      setProblems((current) => [
        ...current.slice(-2),
        {
          id: (current.at(-1)?.id ?? 0) + 1,
          title: lost ? text.change.uncertainTitle(title) : text.change.moveFailed(title),
          detail: lost ? text.error.noResponse : describeError(error),
          needsReload: lost || isConflict(error),
          loadedAt: failedAt,
        },
      ]);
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
    applyAnswer,
    reload,
    problems,
    dismiss: (id: number) =>
      setProblems((current) => current.filter((problem) => problem.id !== id)),
  };
}

export type BoardChanges = ReturnType<typeof useBoardChanges>;
