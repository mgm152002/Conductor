import { useCallback, useEffect } from 'react';
import type { Task } from '@shared/domain';
import type { TaskDetails } from '@shared/task-view';
import { useTaskStore } from '../stores/task-store';
import { useTaskDetailsStore } from '../stores/task-details-store';

export function useTaskDetails(task: Task | null): {
  details: TaskDetails | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
} {
  const id = task?.id;
  const updatedAt = task?.updatedAt;
  const state = task?.state;
  const revision = useTaskStore((s) => (id === undefined ? 0 : s.detailsRevision[id] ?? 0));
  const entry = useTaskDetailsStore((s) => (id === undefined ? undefined : s.entries[id]));
  const fetchKey = id === undefined ? undefined : `${updatedAt ?? ''}:${state ?? ''}:${revision}`;

  const refresh = useCallback(() => {
    if (id !== undefined) useTaskDetailsStore.getState().fetch(id, fetchKey, true);
  }, [id, fetchKey]);

  useEffect(() => {
    if (id === undefined) return;
    useTaskDetailsStore.getState().fetch(id, fetchKey, false);
  }, [id, fetchKey]);

  const details = entry?.details !== undefined && entry.details !== null && entry.details.task.id === id
    ? entry.details
    : null;
  return {
    details,
    loading: id !== undefined && (entry?.loading ?? details === null),
    error: id !== undefined ? (entry?.error ?? null) : null,
    refresh,
  };
}
