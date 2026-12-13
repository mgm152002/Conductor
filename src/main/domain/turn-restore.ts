import { realpathSync } from 'node:fs';
import type { Task } from '@shared/domain';
import type { Restorable } from '@shared/conversation';
import type { Store } from '../db/types';
import { existingCheckout } from './checkout';
import { git } from './worktree';

// "Also restore files" when editing an earlier prompt: put the thread's own
// worktree back to the snapshot recorded when that turn's first step started
// (desk/turns.ts records HEAD plus a `git stash create` commit of uncommitted
// changes). Only exclusive worktrees qualify, never a shared checkout or the
// project folder. Nothing is thrown away: the current changes, including new
// files, are stashed first and the current commit gets a ref, so a restore
// can always be undone by hand.

const COMMIT = /^[a-f0-9]{40}$|^[a-f0-9]{64}$/;
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

export interface StoredSnapshot { head: string; stash?: string; path: string }

/** The snapshot taken when this task's first step started, if any. */
export function snapshotForTask(store: Store, taskId: string): StoredSnapshot | undefined {
  const row = store.db.prepare(`SELECT payload FROM task_events WHERE task_id = ? AND kind = 'log' AND step_id IS NOT NULL
    AND json_extract(payload, '$.turnSnapshot') IS NOT NULL ORDER BY created_at ASC, rowid ASC LIMIT 1`).get(taskId) as { payload: string } | undefined;
  if (row === undefined) return undefined;
  const snap = (JSON.parse(row.payload) as { turnSnapshot?: Partial<StoredSnapshot> }).turnSnapshot;
  if (typeof snap?.head !== 'string' || !COMMIT.test(snap.head) || typeof snap.path !== 'string') return undefined;
  if (snap.stash !== undefined && (typeof snap.stash !== 'string' || !COMMIT.test(snap.stash))) return undefined;
  return { head: snap.head, path: snap.path, ...(snap.stash !== undefined ? { stash: snap.stash } : {}) };
}

export class TurnRestore {
  constructor(private readonly store: Store, private readonly projectRoot: (workspaceId: string) => string | undefined) {}

  private async target(task: Task): Promise<{ path: string; snapshot: StoredSnapshot } | { reason: string }> {
    const root = this.projectRoot(task.workspaceId);
    if (root === undefined) return { reason: 'The project is not available.' };
    const tree = await existingCheckout(this.store, root, task.threadId ?? task.id).catch(() => undefined);
    if (tree === undefined) return { reason: 'This thread has no worktree to restore.' };
    if (tree.shared || tree.primary) return { reason: 'Files can only be restored in the thread’s own worktree, not a shared checkout or the project folder.' };
    const snapshot = snapshotForTask(this.store, task.id);
    if (snapshot === undefined) return { reason: 'No file snapshot was recorded when this message started.' };
    if (snapshot.path !== real(tree.path)) return { reason: 'The snapshot belongs to a different checkout.' };
    return { path: tree.path, snapshot };
  }

  async available(task: Task): Promise<Restorable> {
    const found = await this.target(task);
    return 'reason' in found ? { available: false, reason: found.reason } : { available: true };
  }

  /** Restore the worktree to the task's start snapshot. Throws without changing files when it cannot. */
  async restore(task: Task): Promise<void> {
    const found = await this.target(task);
    if ('reason' in found) throw new Error(found.reason);
    const { path, snapshot } = found;
    const run = async (args: string[], what: string): Promise<string> => {
      const result = await git(path, args);
      if (result.code !== 0) throw new Error(`${what}: ${(result.stderr || result.stdout).trim().slice(0, 300) || 'git failed'}`);
      return result.stdout;
    };
    await run(['cat-file', '-e', `${snapshot.head}^{commit}`], 'The snapshot commit is missing');
    if (snapshot.stash !== undefined) await run(['cat-file', '-e', `${snapshot.stash}^{commit}`], 'The snapshot changes are missing');
    const current = (await run(['rev-parse', '--verify', 'HEAD'], 'Cannot read the worktree')).trim();
    // Keep the current commit reachable, then stash everything uncommitted.
    await run(['update-ref', `refs/conductor/rewind/${task.id}`, current], 'Could not save the current commit');
    const status = await run(['status', '--porcelain', '--untracked-files=all'], 'Cannot read the worktree');
    if (status.trim() !== '') {
      const stash = ['stash', 'push', '--include-untracked', '-m', `Conductor rewind backup before ${task.id}`];
      // A stash is a commit: without a configured identity, name it Conductor.
      const saved = await git(path, stash);
      if (saved.code !== 0) await run(['-c', 'user.name=Conductor', '-c', 'user.email=conductor@localhost', ...stash], 'Could not save the current changes');
    }
    await run(['reset', '--hard', '-q', snapshot.head], 'Could not restore the snapshot');
    if (snapshot.stash !== undefined) {
      const applied = await git(path, ['stash', 'apply', '--index', snapshot.stash]);
      if (applied.code !== 0) await run(['stash', 'apply', snapshot.stash], 'Could not restore the uncommitted changes');
    }
  }
}
