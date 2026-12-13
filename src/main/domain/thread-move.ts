import { existsSync } from 'node:fs';
import type { Store } from '../db/types';
import type { AuditLog } from './audit-log';
import { sharedCheckout } from './checkout';
import { worktreePathFor } from './worktree';

// Moving a thread to another project re-points every task of the thread at
// the new project. The PR link (tasks.pr_*) moves with the tasks.
//
// Rule, kept simple on purpose:
// - Refuse while any task of the thread is active, so no agent is writing in
//   the old checkout while the thread changes projects.
// - A thread that has a checkout of the old repository (its own worktree, or
//   a shared checkout it was pointed at) moves only after the user confirms
//   that the checkout stays with the old repository. Nothing on disk is moved
//   or removed: the old worktree and its branch stay registered in the old
//   repository, and the next turn in the new project gets a fresh worktree
//   there. The old repository's checkout choice and starting commit are
//   dropped because they are meaningless in another repository.

const ACTIVE = ['CREATED', 'CONTEXT_LOADING', 'PLANNING', 'WAITING_FOR_APPROVAL', 'RUNNING', 'VERIFYING'];

export class ThreadMoveError extends Error {
  constructor(message: string) { super(message); this.name = 'ThreadMoveError'; }
}

export type ThreadMoveResult = { moved: true; taskIds: string[] } | { moved: false; confirm: string };

export function moveThread(deps: { store: Store; audit: AuditLog }, threadId: string, workspaceId: string, keepWorktree: boolean): ThreadMoveResult {
  const { store } = deps;
  const rows = store.db.prepare('SELECT id, workspace_id, state FROM tasks WHERE COALESCE(thread_id, id) = ? ORDER BY created_at ASC, rowid ASC')
    .all(threadId) as { id: string; workspace_id: string; state: string }[];
  if (rows.length === 0) throw new ThreadMoveError('That thread no longer exists.');
  const from = rows[0]!.workspace_id;
  if (from === workspaceId) throw new ThreadMoveError('The thread is already in that project.');
  const target = store.db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId);
  if (target === undefined) throw new ThreadMoveError('That project no longer exists.');
  if (rows.some((row) => ACTIVE.includes(row.state))) throw new ThreadMoveError('Stop the running task before moving this thread.');

  const root = store.db.prepare('SELECT root_path FROM workspaces WHERE id = ?').get(from) as { root_path: string } | undefined;
  const hasCheckout = sharedCheckout(store, threadId) !== undefined || (root !== undefined && existsSync(worktreePathFor(root.root_path, threadId)));
  if (hasCheckout && !keepWorktree) {
    return { moved: false, confirm: 'This thread has a checkout of the current repository. It stays with that repository, with its branch, and the next turn in the new project starts in a new worktree. Move the thread?' };
  }

  store.transaction((tx) => {
    tx.db.prepare(`UPDATE tasks SET workspace_id = ?, updated_at = ?,
      run_options = CASE WHEN run_options IS NULL THEN NULL ELSE json_remove(run_options, '$.sharedCheckout', '$.startCommit') END
      WHERE COALESCE(thread_id, id) = ?`).run(workspaceId, new Date().toISOString(), threadId);
  });
  deps.audit.append({ actor: 'user', action: 'thread.moved', target: threadId, redactedPayload: { from, to: workspaceId, tasks: rows.length, keptCheckout: hasCheckout } });
  return { moved: true, taskIds: rows.map((row) => row.id) };
}
