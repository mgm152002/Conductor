import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { Store } from '../db/types';
import { git } from '../domain/worktree';

// Turn snapshots: when a task step starts in its checkout, Conductor records
// HEAD and, when the checkout has uncommitted changes, a `git stash create`
// commit of them (it touches neither the index nor the files). The Git panel
// diffs the checkout against a snapshot to show what changed since that turn
// began. A ref under refs/conductor/turns keeps each stash commit from being
// garbage collected; thread deletion removes those refs.

export interface TurnSnapshot { id: string; label: string; base: string; at: string }
const COMMIT = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/;
export const turnRef = (stepId: string): string => `refs/conductor/turns/${stepId}`;

const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

/** Record the snapshot for a step once (retries of the same step keep the first). */
export async function recordTurn(store: Store, taskId: string, stepId: string, path: string): Promise<void> {
  const seen = store.db.prepare("SELECT 1 FROM task_events WHERE step_id = ? AND kind = 'log' AND json_extract(payload, '$.turnSnapshot') IS NOT NULL LIMIT 1").get(stepId);
  if (seen !== undefined) return;
  const head = await git(path, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.code !== 0 || !COMMIT.test(head.stdout.trim())) return;
  const stash = await git(path, ['stash', 'create']);
  const dirty = stash.code === 0 && COMMIT.test(stash.stdout.trim()) ? stash.stdout.trim() : undefined;
  if (dirty !== undefined) await git(path, ['update-ref', turnRef(stepId), dirty]);
  // No message or detail, so the timeline does not render it.
  store.db.prepare("INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at) VALUES (?, ?, ?, 'log', ?, ?)")
    .run(randomUUID(), taskId, stepId, JSON.stringify({ turnSnapshot: { head: head.stdout.trim(), ...(dirty !== undefined ? { stash: dirty } : {}), path: real(path) } }), new Date().toISOString());
}

/** Snapshots of a thread taken in this checkout, oldest first. */
export function turnSnapshots(store: Store, threadId: string, root: string): TurnSnapshot[] {
  const rows = store.db.prepare(`SELECT e.step_id AS step, e.payload AS payload, e.created_at AS at, t.objective AS objective
    FROM task_events e JOIN tasks t ON t.id = e.task_id
    WHERE COALESCE(t.thread_id, t.id) = ? AND e.kind = 'log' AND e.step_id IS NOT NULL AND json_extract(e.payload, '$.turnSnapshot') IS NOT NULL
    ORDER BY e.created_at ASC, e.rowid ASC`).all(threadId) as { step: string; payload: string; at: string; objective: string }[];
  const here = real(root);
  return rows.flatMap((row, index) => {
    const snap = (JSON.parse(row.payload) as { turnSnapshot?: { head?: string; stash?: string; path?: string } }).turnSnapshot;
    const base = snap?.stash ?? snap?.head;
    if (base === undefined || !COMMIT.test(base) || snap?.path !== here) return [];
    const title = row.objective.trim().split('\n')[0]!.slice(0, 48);
    return [{ id: row.step, label: `Turn ${index + 1} · ${title}`, base, at: row.at }];
  });
}

/** Remove the refs that keep a thread's snapshots alive. Never throws. */
export async function dropTurnRefs(root: string, stepIds: readonly string[]): Promise<void> {
  for (const id of stepIds) await git(root, ['update-ref', '-d', turnRef(id)]).catch(() => undefined);
}
