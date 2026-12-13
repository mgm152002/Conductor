import { useMemo } from 'react';
import { useApprovalStore, useQuestionStore, useTaskStore, useThreadTierStore } from '../stores';
import { classifyThreadTier, groupThreadsByTier, type ThreadTierInfo, type ThreadTierSignals } from '../lib/thread-tiers';
import { isWorkingState } from '../lib/thread-status';
import { groupThreads, threadKey, type ThreadView } from '../lib/threads';
import { useActiveSubagentParentKeys, useDelegatedChildKeys } from './useDelegations';

export interface AttentionThread { thread: ThreadView; info: ThreadTierInfo }

/** Every thread, across all projects, that is waiting on the user right now. */
export function useNeedsAttentionThreads(): AttentionThread[] {
  const tasks = useTaskStore((s) => s.tasks);
  const approvals = useApprovalStore((s) => s.pending);
  const questions = useQuestionStore((s) => s.pending);
  const prefs = useThreadTierStore((s) => s.prefs);
  const delegatedChildren = useDelegatedChildKeys();
  const activeSubagentParents = useActiveSubagentParentKeys();
  return useMemo(() => {
    const approvalIds = new Set(approvals.map((a) => a.taskId));
    const questionIds = new Set(questions.map((q) => q.taskId));
    const visibleTasks = Object.values(tasks).filter((task) => !delegatedChildren.has(threadKey(task)));
    const threads = groupThreads(visibleTasks).sort((a, b) => b.latest.updatedAt.localeCompare(a.latest.updatedAt));
    const signalsFor = (thread: ThreadView): ThreadTierSignals => ({
      hasPendingApproval: thread.tasks.some((t) => approvalIds.has(t.id)),
      hasPendingQuestion: thread.tasks.some((t) => questionIds.has(t.id)),
      hasActiveSubagents: activeSubagentParents.has(thread.key),
    });
    const now = Date.now();
    const group = groupThreadsByTier(threads, prefs, signalsFor, now).find((g) => g.id === 'needs-attention');
    return (group?.threads ?? [])
      .map((thread) => {
        const signals = signalsFor(thread);
        return { thread, signals, info: classifyThreadTier(thread, prefs[thread.key], signals, now) };
      })
      .filter(({ thread, signals }) => {
        // A thread that is actively running (or has running subagents) should not
        // linger in the Inbox unless it explicitly needs an approval or answer.
        const running = isWorkingState(thread.latest.state) || signals.hasActiveSubagents === true;
        if (running && !signals.hasPendingApproval && !signals.hasPendingQuestion) return false;
        return true;
      })
      .map(({ thread, info }) => ({ thread, info }));
  }, [tasks, approvals, questions, prefs, delegatedChildren, activeSubagentParents]);
}
