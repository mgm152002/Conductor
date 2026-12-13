import type { Store } from '../db/types';
import type { LimitWait } from '@shared/task-view';

// Usage-limit recovery. When an agent runs out of quota and no other agent can
// take over, the step executor parks the task in RECOVERABLE_INTERRUPTION with
// a `usage-limit` transition carrying the reset time. That transition is the
// durable record: this service reads it to show the wait, re-arms a timer for
// it on boot, and resumes the task when the limit resets. Timers live only
// while the app runs.

/** Settings key: resume a thread automatically when its usage limit resets (default on). */
export const LIMIT_AUTO_RESUME_KEY = 'execution.limitAutoResume';

/** Extra wait after the reported reset, so the provider has actually reset. */
const RESET_GRACE_MS = 5_000;
/** setTimeout's largest delay; longer waits re-arm in steps. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The time an agent's usage limit resets, from its stored quota windows: the
 * latest reset among exhausted windows, else the soonest future reset.
 * Undefined when no future reset is known.
 */
export function limitResetAt(store: Store, adapterId: string, now: Date = new Date()): string | undefined {
  const rows = store.db.prepare(
    'SELECT resets_at, remaining_percent, used_percent FROM agent_usage_limits WHERE adapter_id = ? AND resets_at IS NOT NULL',
  ).all(adapterId) as { resets_at: string; remaining_percent: number | null; used_percent: number | null }[];
  const future = rows
    .map((row) => ({ ...row, at: Date.parse(row.resets_at) }))
    .filter((row) => Number.isFinite(row.at) && row.at > now.getTime());
  if (future.length === 0) return undefined;
  const exhausted = future.filter((row) => (row.remaining_percent !== null && row.remaining_percent <= 0)
    || (row.used_percent !== null && row.used_percent >= 100));
  const pick = exhausted.length > 0
    ? exhausted.reduce((a, b) => (b.at > a.at ? b : a))
    : future.reduce((a, b) => (b.at < a.at ? b : a));
  return new Date(pick.at).toISOString();
}

/** The usage-limit wait a task is parked on, if its latest transition is one. */
export function limitWaitOf(store: Store, taskId: string): { adapterId: string; resetsAt: string } | undefined {
  const task = store.db.prepare('SELECT state FROM tasks WHERE id = ?').get(taskId) as { state: string } | undefined;
  if (task?.state !== 'RECOVERABLE_INTERRUPTION') return undefined;
  const row = store.db.prepare(
    "SELECT payload FROM task_events WHERE task_id = ? AND kind = 'transition' ORDER BY rowid DESC LIMIT 1",
  ).get(taskId) as { payload: string } | undefined;
  if (row === undefined) return undefined;
  try {
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    if (payload['reason'] !== 'usage-limit' || payload['to'] !== 'RECOVERABLE_INTERRUPTION') return undefined;
    const { adapterId, resetsAt } = payload;
    if (typeof adapterId !== 'string' || typeof resetsAt !== 'string' || !Number.isFinite(Date.parse(resetsAt))) return undefined;
    return { adapterId, resetsAt };
  } catch { return undefined; }
}

export interface LimitRecoveryDeps {
  store: Store;
  /** Drive the task again (TaskRunner.drive). */
  resume: (taskId: string) => void;
  /** Whether a reset resumes the thread automatically. */
  autoResume: () => boolean;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export class LimitRecovery {
  private readonly timers = new Map<string, unknown>();
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly deps: LimitRecoveryDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((run, ms) => {
      const timer = setTimeout(run, ms);
      timer.unref?.();
      return timer;
    });
    this.clearTimer = deps.clearTimer ?? ((timer) => { clearTimeout(timer as ReturnType<typeof setTimeout>); });
  }

  /** The wait to show for a task, or undefined when it is not waiting on a limit. */
  wait(taskId: string): LimitWait | undefined {
    const wait = limitWaitOf(this.deps.store, taskId);
    return wait === undefined ? undefined : { ...wait, autoResume: this.deps.autoResume() };
  }

  /**
   * Arm (or re-arm) the reset timer when the task is waiting on a limit. The
   * timer is armed even with auto-resume off; the setting is read when it
   * fires, so turning it on later still resumes at the reset.
   */
  observe(taskId: string): void {
    this.disarm(taskId);
    const wait = limitWaitOf(this.deps.store, taskId);
    if (wait === undefined) return;
    const delay = Math.max(0, Date.parse(wait.resetsAt) - this.now()) + RESET_GRACE_MS;
    if (delay > MAX_TIMER_MS) {
      this.timers.set(taskId, this.setTimer(() => { this.timers.delete(taskId); this.observe(taskId); }, MAX_TIMER_MS));
      return;
    }
    this.timers.set(taskId, this.setTimer(() => { this.fire(taskId); }, delay));
  }

  /** On boot: re-arm every persisted wait. Returns the task ids re-armed. */
  restore(): string[] {
    const rows = this.deps.store.db.prepare("SELECT id FROM tasks WHERE state = 'RECOVERABLE_INTERRUPTION'").all() as { id: string }[];
    const armed: string[] = [];
    for (const { id } of rows) {
      this.observe(id);
      if (this.timers.has(id)) armed.push(id);
    }
    return armed;
  }

  /** "Resume now": run the task again without waiting for the reset. */
  resumeNow(taskId: string): void {
    if (limitWaitOf(this.deps.store, taskId) === undefined) throw new Error('This thread is not waiting on a usage limit.');
    this.disarm(taskId);
    this.deps.resume(taskId);
  }

  /** Whether a reset timer is armed for the task (tests and diagnostics). */
  armed(taskId: string): boolean { return this.timers.has(taskId); }

  dispose(): void {
    for (const timer of this.timers.values()) this.clearTimer(timer);
    this.timers.clear();
  }

  private disarm(taskId: string): void {
    const timer = this.timers.get(taskId);
    if (timer !== undefined) this.clearTimer(timer);
    this.timers.delete(taskId);
  }

  private fire(taskId: string): void {
    this.timers.delete(taskId);
    if (!this.deps.autoResume() || limitWaitOf(this.deps.store, taskId) === undefined) return;
    // A newer message in the thread (for example on another model) replaces
    // the parked turn; resuming the old one would answer out of order.
    if (!this.isNewestInThread(taskId)) return;
    try { this.deps.resume(taskId); } catch { /* the thread stays parked; Resume now still works */ }
  }

  private isNewestInThread(taskId: string): boolean {
    const row = this.deps.store.db.prepare('SELECT coalesce(thread_id, id) AS thread FROM tasks WHERE id = ?').get(taskId) as { thread: string } | undefined;
    if (row === undefined) return false;
    const newest = this.deps.store.db.prepare(
      'SELECT id FROM tasks WHERE thread_id = ? OR id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    ).get(row.thread, row.thread) as { id: string } | undefined;
    return newest?.id === taskId;
  }
}
