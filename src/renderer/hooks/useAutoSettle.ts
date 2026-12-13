import { useEffect, useMemo, useState } from 'react';
import { useApprovalStore, useQuestionStore, useTaskStore, useThreadTierStore } from '../stores';
import { usePreferences } from '../stores/preferences';
import { groupThreads, type ThreadView } from '../lib/threads';
import { autoSettleDecisions, detectWakes, type WakeLog } from '../lib/auto-settle';
import type { ThreadTierSignals } from '../lib/thread-tiers';

// Runs the auto-settle rules (Settings → Threads) at load, whenever threads or
// dispositions change, and every five minutes so idle time is noticed with no
// other activity. Settling goes through `markSettled`, the manual settle path.
// The wake log (threads the user woke) persists in localStorage so a woken
// thread stays awake across restarts until a fresh idle period passes.

const STORAGE_KEY = 'conductor.auto-settle';
const TICK_MS = 5 * 60_000;

interface Saved { observed: string[]; wokenAt: WakeLog }

function load(): { observed: Set<string> | null; wokenAt: WakeLog } {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return { observed: null, wokenAt: {} };
    const saved = JSON.parse(raw) as Partial<Saved>;
    const wokenAt: WakeLog = {};
    for (const [key, at] of Object.entries(saved.wokenAt ?? {})) if (typeof at === 'string') wokenAt[key] = at;
    return { observed: Array.isArray(saved.observed) ? new Set(saved.observed.filter((k) => typeof k === 'string')) : null, wokenAt };
  } catch {
    return { observed: null, wokenAt: {} };
  }
}

function save(observed: Set<string>, wokenAt: WakeLog): void {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ observed: [...observed], wokenAt } satisfies Saved)); } catch { /* storage can be unavailable */ }
}

let state: { observed: Set<string> | null; wokenAt: WakeLog } | null = null;

export function useAutoSettle(): void {
  const tasks = useTaskStore((s) => s.tasks);
  const prefs = useThreadTierStore((s) => s.prefs);
  const pending = useApprovalStore((s) => s.pending);
  const questions = useQuestionStore((s) => s.pending);
  const inactivityDays = usePreferences((s) => s.autoSettleDays);
  const onPrClosed = usePreferences((s) => s.autoSettlePr);
  const never = usePreferences((s) => s.neverSettle);
  const [tick, setTick] = useState(0);
  const threads = useMemo(() => groupThreads(Object.values(tasks)), [tasks]);

  useEffect(() => {
    const timer = window.setInterval(() => { setTick((n) => n + 1); }, TICK_MS);
    return () => { window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    state ??= load();
    const now = Date.now();
    // Notice manual wakes first, so a just-woken thread is not re-settled.
    const next = detectWakes(state.observed, prefs, state.wokenAt, now);
    state = next;
    if (threads.length > 0) {
      const approvals = new Set(pending.map((request) => request.taskId));
      const asks = new Set(questions.map((request) => request.taskId));
      const signalsFor = (thread: ThreadView): ThreadTierSignals => ({
        hasPendingApproval: thread.tasks.some((task) => approvals.has(task.id)),
        hasPendingQuestion: thread.tasks.some((task) => asks.has(task.id)),
      });
      const decisions = autoSettleDecisions(threads, prefs, { inactivityDays, onPrClosed, never }, next.wokenAt, signalsFor, now);
      const store = useThreadTierStore.getState();
      for (const decision of decisions) {
        store.markSettled(decision.key, decision.seenUpdatedAt);
        next.observed.add(decision.key);
        delete next.wokenAt[decision.key];
      }
    }
    save(next.observed, next.wokenAt);
  }, [threads, prefs, pending, questions, inactivityDays, onPrClosed, never, tick]);
}

/** Mount once near the app root; renders nothing. */
export function AutoSettle(): null {
  useAutoSettle();
  return null;
}
