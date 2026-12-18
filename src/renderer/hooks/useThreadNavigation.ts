import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Task } from '@shared/domain';
import { useTaskStore, useUiStore, useWorkspaceStore } from '../stores';

// All navigation surfaces in this window share the same selection. A slow
// workspace reply must never reopen a thread after another click or new draft.
let generation = 0;
let pending: { id: string; request: Promise<void> } | undefined;

async function withProject(id: string | null, commit?: () => void): Promise<void> {
  const current = ++generation;
  // If another switch is in flight, selecting the current project again must
  // also restore it in the main process, even if the UI hasn't changed yet.
  if (id !== null && (pending !== undefined || useWorkspaceStore.getState().activeWorkspaceId !== id)) {
    if (pending?.id !== id) pending = { id, request: window.conductor.workspace.select(id) };
    try {
      await pending.request;
    } catch (error) {
      if (current === generation) throw error;
      return;
    } finally {
      if (current === generation) pending = undefined;
    }
    if (current !== generation) return;
    useWorkspaceStore.getState().setActive(id);
  } else {
    pending = undefined;
  }
  commit?.();
}

export function useThreadNavigation(): {
  openThread: (task: Pick<Task, 'id' | 'workspaceId'>) => Promise<void>;
  newThread: (workspaceId?: string) => Promise<void>;
  selectProject: (workspaceId: string) => Promise<void>;
} {
  const navigate = useNavigate();
  const selectProject = useCallback((workspaceId: string) => withProject(workspaceId), []);

  const openThread = useCallback((task: Pick<Task, 'id' | 'workspaceId'>) =>
    withProject(task.workspaceId, () => {
      useTaskStore.getState().focus(task.id);
      useUiStore.getState().setDraft(false);
      navigate('/work');
    }), [navigate]);

  const newThread = useCallback((workspaceId?: string) =>
    withProject(workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId, () => {
      useTaskStore.getState().focus(null);
      useUiStore.getState().setDraft(true);
      navigate('/work');
    }), [navigate]);

  return { openThread, newThread, selectProject };
}
