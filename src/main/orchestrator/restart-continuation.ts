import type { Store } from '../db/types';
import type { Registry } from '../registry/registry';
import type { ResumeSnapshot } from '@shared/domain';
import { limitWaitOf } from './limit-recovery';

// "Automatically continue interrupted threads after restart" (default off).
// After boot reconciliation, a thread whose work the restart interrupted is
// driven again from its last checkpoint: unfinished steps re-run, finished
// ones are skipped. Turning the setting on is the user's standing consent to
// that re-execution, which may repeat commands or file edits.

/** Settings key for the preference. */
export const AUTO_CONTINUE_AFTER_RESTART_KEY = 'execution.autoContinueAfterRestart';

interface TransitionRow { payload: string; created_at: string }

/**
 * Whether the step's agent can pick the work up again: it is registered,
 * available, and still offers the step's capability. Conductor resumes by
 * re-running from the checkpoint, so an adapter that reattaches to a live
 * session (`resume`) is not required, but it qualifies too.
 */
function adapterCanResume(registry: Registry, adapterId: string | null, capability: string | null): boolean {
  if (adapterId === null || !registry.has(adapterId)) return false;
  const adapter = registry.resolve(adapterId);
  if (!adapter.record.available) return false;
  if (adapter.resume !== undefined) return true;
  return capability !== null && adapter.record.capabilities.some((c) => c.id === capability);
}

/**
 * Tasks from a boot snapshot that should continue: classified
 * RECOVERABLE_INTERRUPTION by this boot's reconciliation (not interrupted
 * earlier for another reason), not parked on a usage limit, the newest turn
 * of their thread, and with an unfinished step whose agent can resume.
 */
export function continuableAfterRestart(store: Store, registry: Registry, snapshot: ResumeSnapshot): string[] {
  const out: string[] = [];
  for (const item of snapshot.items) {
    if (item.classification !== 'RECOVERABLE_INTERRUPTION') continue;
    const task = store.db.prepare('SELECT state, coalesce(thread_id, id) AS thread FROM tasks WHERE id = ?').get(item.taskId) as { state: string; thread: string } | undefined;
    if (task?.state !== 'RECOVERABLE_INTERRUPTION') continue;
    const last = store.db.prepare(
      "SELECT payload, created_at FROM task_events WHERE task_id = ? AND kind = 'transition' ORDER BY rowid DESC LIMIT 1",
    ).get(item.taskId) as TransitionRow | undefined;
    if (last === undefined || last.created_at < snapshot.generatedAt) continue;
    try { if ((JSON.parse(last.payload) as { reason?: unknown }).reason !== 'boot-reconcile') continue; } catch { continue; }
    if (limitWaitOf(store, item.taskId) !== undefined) continue;
    const newest = store.db.prepare(
      'SELECT id FROM tasks WHERE thread_id = ? OR id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    ).get(task.thread, task.thread) as { id: string } | undefined;
    if (newest?.id !== item.taskId) continue;
    const step = store.db.prepare(
      "SELECT assigned_adapter_id, required_capability FROM task_steps WHERE task_id = ? AND status != 'succeeded' ORDER BY ordinal LIMIT 1",
    ).get(item.taskId) as { assigned_adapter_id: string | null; required_capability: string | null } | undefined;
    if (step === undefined || !adapterCanResume(registry, step.assigned_adapter_id, step.required_capability)) continue;
    out.push(item.taskId);
  }
  return out;
}

/** Continue the eligible tasks when the preference is on. Returns the ids continued. */
export function continueAfterRestart(deps: {
  store: Store; registry: Registry; snapshot: ResumeSnapshot;
  enabled: () => boolean; resume: (taskId: string) => void;
}): string[] {
  if (!deps.enabled()) return [];
  const ids = continuableAfterRestart(deps.store, deps.registry, deps.snapshot);
  const continued: string[] = [];
  for (const id of ids) {
    try { deps.resume(id); continued.push(id); } catch { /* left for the Resume Center */ }
  }
  return continued;
}
