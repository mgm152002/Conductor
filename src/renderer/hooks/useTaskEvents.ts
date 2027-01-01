import {alertUser} from '../stores/preferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GENERAL_WORKSPACE_ID, type ApprovalRequest, type Task, type TaskEvent } from '@shared/domain';
import { useApprovalStore, useQuestionStore, useTaskStore, useThreadTierStore, useWorkspaceStore } from '../stores';
import { isTerminalTask } from '../stores/task-store';
import { lastTaskStreamAt, useTaskDetailsStore } from '../stores/task-details-store';
import { pickFocusedTask } from '../components/workspace/useFocusedTask';
import { isWorkingState } from '../lib/thread-status';
import { threadKey } from '../lib/threads';
import { isSnoozeExpired } from '../lib/thread-tiers';

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error';
}

/** One application-wide bridge subscription, including persisted boot state. */
export function useTaskEvents(): { errors: string[]; retry: () => void } {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId);
  const hasActiveTasks = useTaskStore((state) => {
    for (const id in state.tasks) if (!isTerminalTask(state.tasks[id]!)) return true;
    return false;
  });
  const mounted = useRef(false);
  const approvalRequest = useRef(0);

  const report = useCallback((source: string, error?: unknown) => {
    if (!mounted.current) return;
    setErrors((current) => {
      const next = { ...current };
      if (error === undefined) delete next[source];
      else next[source] = `${source}: ${message(error)}`;
      return next;
    });
  }, []);

  const refreshApprovals = useCallback(async (): Promise<void> => {
    const request = ++approvalRequest.current;
    try {
      const pending = await window.conductor.approval.list();
      if (!mounted.current || request !== approvalRequest.current) return;
      useApprovalStore.getState().setPending(pending);
      report('Approvals');
    } catch (error) { if (request === approvalRequest.current) report('Approvals', error); }
  }, [report]);

  const refreshTasks = useCallback(async (): Promise<void> => {
    const selected = useWorkspaceStore.getState().activeWorkspaceId;
    const previous = Object.values(useTaskStore.getState().tasks).filter((task) => !isTerminalTask(task));
    try {
      const [active, recent] = await Promise.all([
        window.conductor.task.listActive(),
        selected === null ? Promise.resolve([] as Task[]) : window.conductor.task.list({ workspaceId: selected, limit: 100 }),
      ]);
      if (!mounted.current) return;
      const activeIds = new Set(active.map((task) => task.id));
      const ended = await Promise.allSettled(previous.filter((task) => !activeIds.has(task.id)).map((task) => window.conductor.task.get(task.id)));
      if (!mounted.current) return;
      useTaskStore.getState().setTasks([...active, ...recent, ...ended.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])]);
      report('Tasks');
    } catch (error) { report('Tasks', error); }
  }, [report]);

  useEffect(() => {
    mounted.current = true;
    // Batch rapid live stream events per task and flush every ~50ms so
    // streaming renders smoothly without flooding React or IPC.
    const streamBatches = new Map<string, TaskEvent[]>();
    let streamFlushTimer: number | undefined;
    const fallbackBumpTimers = new Map<string, number>();

    const scheduleFallbackBump = (taskId: string): void => {
      if (fallbackBumpTimers.has(taskId)) return;
      const timer = window.setTimeout(() => {
        fallbackBumpTimers.delete(taskId);
        if (mounted.current) useTaskStore.getState().bumpDetails(taskId);
      }, 150);
      fallbackBumpTimers.set(taskId, timer);
    };

    const flushStreams = (): void => {
      streamFlushTimer = undefined;
      if (!mounted.current || streamBatches.size === 0) {
        streamBatches.clear();
        return;
      }
      const detailsStore = useTaskDetailsStore.getState();
      for (const [taskId, batch] of streamBatches) {
        if (!detailsStore.appendStreamEvents(taskId, batch)) {
          // Details aren't cached yet for this task — trigger one coalesced fetch.
          scheduleFallbackBump(taskId);
        }
      }
      streamBatches.clear();
    };

    const stopTasks = window.conductor.on('task.updated', (payload) => {
      const task = payload as Task;
      if (task && typeof task.id === 'string' && typeof task.updatedAt === 'string') {
        const previous = useTaskStore.getState().tasks[task.id];
        if(previous&&previous.state!==task.state){
          if(task.state==='COMPLETED')alertUser('completion');
          if(task.state==='FAILED'||task.state==='BLOCKED')alertUser('failure');
        }
        useTaskStore.getState().upsert(task);
        if (isWorkingState(task.state)) {
          const key = threadKey(task);
          const pref = useThreadTierStore.getState().prefs[key];
          if (pref !== undefined && (pref.mode === 'settled' || isSnoozeExpired(pref))) {
            useThreadTierStore.getState().clear(key);
          }
        }
        if (previous === undefined || previous.state !== task.state || previous.updatedAt !== task.updatedAt) {
          useTaskStore.getState().bumpDetails(task.id);
        }
        if (task.state === 'WAITING_FOR_APPROVAL' || useApprovalStore.getState().pending.length > 0) {
          void refreshApprovals();
        }
      }
    });
    const stopStream = window.conductor.on('task.stream', (payload) => {
      const msg = payload as { taskId?: string; kind?: string; artifactId?: string; event?: TaskEvent };
      if (!msg || typeof msg.taskId !== 'string') return;
      if (msg.kind === 'heartbeat') return;
      if (msg.event !== undefined && typeof msg.event.id === 'string' && msg.artifactId === undefined) {
        let batch = streamBatches.get(msg.taskId);
        if (batch === undefined) {
          batch = [];
          streamBatches.set(msg.taskId, batch);
        }
        batch.push(msg.event);
        if (streamFlushTimer === undefined) {
          streamFlushTimer = window.setTimeout(flushStreams, 40);
        }
        return;
      }
      // Artifact events or remote events without inline payload: coalesce details refresh.
      scheduleFallbackBump(msg.taskId);
    });
    const stopQuestions = window.conductor.on('question.requested', (payload) => {
      const request = payload as import('@shared/domain').AgentQuestionRequest;
      if (request && typeof request.id === 'string') {
        alertUser('question');
        useQuestionStore.getState().push(request);
        if (typeof request.taskId === 'string') useTaskStore.getState().bumpDetails(request.taskId);
      }
    });
    void window.conductor.question.list().then((pending) => { if (mounted.current) useQuestionStore.getState().setPending(pending); }).catch(() => {});
    const stopApprovals = window.conductor.on('approval.requested', (payload) => {
      const request = payload as ApprovalRequest;
      if (request && typeof request.id === 'string') {
        if (request.status === 'pending') {alertUser('approval');useApprovalStore.getState().push(request);}
        else useApprovalStore.getState().remove(request.id);
        useTaskStore.getState().bumpDetails(request.taskId);
      }
      void refreshApprovals();
    });
    return () => {
      mounted.current = false;
      approvalRequest.current += 1;
      if (streamFlushTimer !== undefined) window.clearTimeout(streamFlushTimer);
      for (const timer of fallbackBumpTimers.values()) window.clearTimeout(timer);
      fallbackBumpTimers.clear();
      streamBatches.clear();
      stopTasks();
      stopStream();
      stopApprovals();
      stopQuestions();
    };
  }, [refreshApprovals]);

  useEffect(() => {
    let active = true;
    const initialSelection = useWorkspaceStore.getState().activeWorkspaceId;
    useWorkspaceStore.getState().setLoading(true);
    void Promise.all([window.conductor.workspace.list(), window.conductor.workspace.active()]).then(([workspaces, selected]) => {
      if (!active) return;
      const store = useWorkspaceStore.getState();
      store.setWorkspaces(workspaces);
      if (store.activeWorkspaceId === initialSelection) store.setActive(selected === GENERAL_WORKSPACE_ID || workspaces.some((item) => item.id === selected) ? selected : workspaces.length === 0 ? GENERAL_WORKSPACE_ID : null);
      report('Workspaces');
    }).catch((error: unknown) => { if (active) report('Workspaces', error); }).finally(() => { if (active) useWorkspaceStore.getState().setLoading(false); });
    void refreshTasks();
    void refreshApprovals();
    return () => { active = false; };
  }, [attempt, refreshTasks, refreshApprovals, report]);

  useEffect(() => { void refreshTasks(); void refreshApprovals(); }, [workspaceId, refreshTasks, refreshApprovals]);

  useEffect(() => {
    if (!hasActiveTasks) return;
    let polling = false;
    const timer = window.setInterval(() => {
      if (polling || document.hidden) return;
      polling = true;
      void Promise.allSettled([refreshTasks(), refreshApprovals()]).finally(() => {
        polling = false;
        if (!mounted.current) return;
        const store = useTaskStore.getState();
        const focused = pickFocusedTask(store.tasks, store.focusedTaskId, useWorkspaceStore.getState().activeWorkspaceId);
        // Only force a full details poll if live stream events haven't arrived
        // recently (e.g., remote host or stalled phase); otherwise incremental
        // stream appends keep details current without IPC overhead.
        if (focused !== null && Date.now() - lastTaskStreamAt(focused.id) > 5_000) {
          store.bumpDetails(focused.id);
        }
      });
    }, 3000);
    return () => { window.clearInterval(timer); };
  }, [hasActiveTasks, refreshTasks, refreshApprovals]);

  return { errors: Object.values(errors), retry: () => { setAttempt((value) => value + 1); } };
}
