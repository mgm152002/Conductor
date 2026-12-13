import type { Store } from '../db/types';
import type { Task } from '@shared/domain';
import type { PrWatchStatus, PullRequestState } from '@shared/github-contract';
import { isTerminal } from '../orchestrator/state-machine';

// PR monitoring: a watched pull request is polled in the main process. Each
// poll is reduced to a small snapshot (checks, reviews, comments,
// mergeability, state) and compared with the last stored one; a change is
// posted to the PR's thread as a follow-up message so the agent working the
// PR sees it. Watching stops once the PR is merged or closed.

export type CheckSummary = 'success' | 'failure' | 'pending' | 'none';

export interface PrSnapshot {
  state: PullRequestState;
  headSha: string;
  checks: CheckSummary;
  /** Names of failed checks, sorted. */
  failing: string[];
  /** Total submitted reviews. */
  reviews: number;
  /** Latest review state per reviewer (APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED). */
  reviewStates: Record<string, string>;
  /** Issue comments plus inline review comments. */
  comments: number;
  /** Null while GitHub is computing mergeability. */
  mergeable: boolean | null;
  mergeableState?: string;
}

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']);

export interface SnapshotInput {
  pr: {
    state?: string; merged_at?: string | null; head?: { sha?: string };
    mergeable?: boolean | null; mergeable_state?: string; comments?: number; review_comments?: number;
  };
  reviews: { state?: string; user?: { login?: string } | null }[];
  checkRuns: { name: string; status: string; conclusion: string | null }[];
}

/** Reduce raw GitHub responses to the fields a watch compares. */
export function buildPrSnapshot({ pr, reviews, checkRuns }: SnapshotInput): PrSnapshot {
  const state: PullRequestState = pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
  // A re-run check shows up again under the same name; keep the latest only.
  const latest = new Map<string, { status: string; conclusion: string | null }>();
  for (const run of checkRuns) if (!latest.has(run.name)) latest.set(run.name, run);
  const failing = [...latest].filter(([, run]) => run.conclusion !== null && FAILED.has(run.conclusion)).map(([name]) => name).sort();
  const pending = [...latest.values()].some((run) => run.status !== 'completed');
  const checks: CheckSummary = latest.size === 0 ? 'none' : failing.length > 0 ? 'failure' : pending ? 'pending' : 'success';
  const reviewStates: Record<string, string> = {};
  for (const review of reviews) {
    const login = review.user?.login;
    if (login === undefined || review.state === undefined || review.state === 'PENDING') continue;
    // A later plain comment does not undo an approval or a change request.
    if (review.state === 'COMMENTED' && reviewStates[login] !== undefined && reviewStates[login] !== 'COMMENTED') continue;
    reviewStates[login] = review.state;
  }
  return {
    state, headSha: pr.head?.sha ?? '', checks, failing,
    reviews: reviews.filter((review) => review.state !== undefined && review.state !== 'PENDING').length,
    reviewStates,
    comments: (pr.comments ?? 0) + (pr.review_comments ?? 0),
    mergeable: pr.mergeable ?? null,
    ...(pr.mergeable_state !== undefined ? { mergeableState: pr.mergeable_state } : {}),
  };
}

const REVIEW_VERBS: Record<string, string> = {
  APPROVED: 'approved', CHANGES_REQUESTED: 'requested changes', COMMENTED: 'left a review', DISMISSED: 'had their review dismissed',
};

/** Human-readable changes between two snapshots; empty when nothing worth reporting changed. */
export function diffPrSnapshot(previous: PrSnapshot, next: PrSnapshot): string[] {
  const changes: string[] = [];
  if (previous.state !== next.state) {
    changes.push(next.state === 'merged' ? 'The pull request was merged.' : next.state === 'closed' ? 'The pull request was closed.' : 'The pull request was reopened.');
  }
  // Pending is not reported (it would fire on every push); outcomes are.
  if (next.checks === 'failure') {
    const added = next.failing.filter((name) => !previous.failing.includes(name));
    if (previous.checks !== 'failure' || added.length > 0) changes.push(`Checks failing: ${(added.length > 0 ? added : next.failing).join(', ')}.`);
  } else if (next.checks === 'success' && previous.checks !== 'success') {
    changes.push('All checks passed.');
  }
  let described = 0;
  for (const [login, state] of Object.entries(next.reviewStates)) {
    if (previous.reviewStates[login] === state) continue;
    changes.push(`@${login} ${REVIEW_VERBS[state] ?? state.toLowerCase()}.`);
    described += 1;
  }
  const newReviews = next.reviews - previous.reviews;
  if (newReviews > described) changes.push(`${newReviews} new review${newReviews === 1 ? '' : 's'}.`);
  const newComments = next.comments - previous.comments;
  if (newComments > 0) changes.push(`${newComments} new comment${newComments === 1 ? '' : 's'}.`);
  if (next.mergeable === false && previous.mergeable !== false) changes.push('It now has merge conflicts with the base branch.');
  else if (next.mergeable === true && previous.mergeable === false) changes.push('The merge conflicts are resolved.');
  return changes;
}

/** The follow-up posted to the PR's thread. */
export function describePrChanges(pr: { number: number; url: string; title: string }, changes: string[]): string {
  return [
    `Update on pull request #${pr.number} "${pr.title}" (${pr.url}):`,
    ...changes.map((change) => `- ${change}`),
    '',
    'Review these updates. If checks fail, reviewers requested changes, or there are merge conflicts, investigate and address them in this thread\'s worktree. Otherwise, reply briefly.',
  ].join('\n');
}

/**
 * Post a message to a thread: queued behind the working task when one is
 * running, otherwise sent as a normal follow-up turn.
 */
export async function queueThreadFollowUp(
  store: Store,
  runner: {
    enqueueMessage(input: { taskId: string; objective: string; mode: 'queue' }): Promise<unknown>;
    create(input: { workspaceId: string; objective: string; parentTaskId: string }): Promise<Task>;
  },
  threadKey: string,
  objective: string,
): Promise<void> {
  const newest = store.db.prepare(
    'SELECT id, state, workspace_id FROM tasks WHERE thread_id = ? OR id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
  ).get(threadKey, threadKey) as { id: string; state: Task['state']; workspace_id: string } | undefined;
  if (newest === undefined) return;
  if (!isTerminal(newest.state)) await runner.enqueueMessage({ taskId: newest.id, objective, mode: 'queue' });
  else await runner.create({ workspaceId: newest.workspace_id, objective, parentTaskId: newest.id });
}

export interface PrWatcherDeps {
  store: Store;
  /** Fetch a fresh snapshot (throws when GitHub is unreachable or not connected). */
  snapshot: (workspaceId: string, number: number) => Promise<{ snapshot: PrSnapshot; url: string; title: string }>;
  /** Deliver a follow-up message to a thread. */
  postFollowUp: (threadKey: string, text: string) => Promise<void>;
  intervalMs?: number;
  /** Longest wait between polls after repeated errors. */
  maxBackoffMs?: number;
  now?: () => number;
}

interface WatchRow {
  workspace_id: string; number: number; snapshot_json: string | null; failures: number;
  last_error: string | null; last_checked_at: string | null; next_check_at: string | null;
}

export const PR_WATCH_INTERVAL_MS = 90_000;

export class PrWatcher {
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking: Promise<void> | undefined;
  private readonly interval: number;
  private readonly maxBackoff: number;
  private readonly now: () => number;

  constructor(private readonly deps: PrWatcherDeps) {
    this.interval = deps.intervalMs ?? PR_WATCH_INTERVAL_MS;
    this.maxBackoff = deps.maxBackoffMs ?? 30 * 60_000;
    this.now = deps.now ?? Date.now;
  }

  private row(workspaceId: string, number: number): WatchRow | undefined {
    return this.deps.store.db.prepare('SELECT * FROM github_pr_watches WHERE workspace_id = ? AND number = ?')
      .get(workspaceId, number) as WatchRow | undefined;
  }

  status(workspaceId: string, number: number): PrWatchStatus {
    const row = this.row(workspaceId, number);
    return {
      workspaceId, number, watching: row !== undefined,
      ...(row?.last_checked_at ? { lastCheckedAt: row.last_checked_at } : {}),
      ...(row?.last_error ? { lastError: row.last_error } : {}),
    };
  }

  /** Start watching (with a baseline snapshot, so existing state is not reported) or stop. */
  async setWatch(workspaceId: string, number: number, watch: boolean): Promise<PrWatchStatus> {
    if (!watch) {
      this.deps.store.db.prepare('DELETE FROM github_pr_watches WHERE workspace_id = ? AND number = ?').run(workspaceId, number);
      return this.status(workspaceId, number);
    }
    const { snapshot } = await this.deps.snapshot(workspaceId, number);
    if (snapshot.state !== 'open') throw new Error(`Pull request #${number} is ${snapshot.state}; only open pull requests can be watched.`);
    const now = new Date(this.now()).toISOString();
    this.deps.store.db.prepare(
      `INSERT INTO github_pr_watches (workspace_id, number, snapshot_json, failures, last_error, last_checked_at, next_check_at, created_at)
       VALUES (?, ?, ?, 0, NULL, ?, ?, ?)
       ON CONFLICT (workspace_id, number) DO UPDATE SET snapshot_json = excluded.snapshot_json, failures = 0, last_error = NULL,
         last_checked_at = excluded.last_checked_at, next_check_at = excluded.next_check_at`,
    ).run(workspaceId, number, JSON.stringify(snapshot), now, new Date(this.now() + this.interval).toISOString(), now);
    return this.status(workspaceId, number);
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => { void this.tick(); }, Math.min(this.interval, 30_000));
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Poll every watch that is due. Concurrent calls share one pass. */
  tick(): Promise<void> {
    this.ticking ??= this.pass().finally(() => { this.ticking = undefined; });
    return this.ticking;
  }

  private async pass(): Promise<void> {
    const now = new Date(this.now()).toISOString();
    const due = this.deps.store.db.prepare(
      'SELECT * FROM github_pr_watches WHERE next_check_at IS NULL OR next_check_at <= ? ORDER BY next_check_at ASC',
    ).all(now) as WatchRow[];
    for (const row of due) await this.check(row);
  }

  private async check(row: WatchRow): Promise<void> {
    const { store } = this.deps;
    let fresh: Awaited<ReturnType<PrWatcherDeps['snapshot']>>;
    try {
      fresh = await this.deps.snapshot(row.workspace_id, row.number);
    } catch (error) {
      const failures = row.failures + 1;
      const wait = Math.min(this.interval * 2 ** Math.min(failures, 10), this.maxBackoff);
      store.db.prepare('UPDATE github_pr_watches SET failures = ?, last_error = ?, next_check_at = ? WHERE workspace_id = ? AND number = ?')
        .run(failures, (error instanceof Error ? error.message : String(error)).slice(0, 500), new Date(this.now() + wait).toISOString(), row.workspace_id, row.number);
      return;
    }
    const { snapshot } = fresh;
    let previous: PrSnapshot | undefined;
    try { previous = row.snapshot_json !== null ? JSON.parse(row.snapshot_json) as PrSnapshot : undefined; } catch { previous = undefined; }
    const changes = previous !== undefined ? diffPrSnapshot(previous, snapshot) : [];
    const finished = snapshot.state !== 'open';
    if (finished) {
      store.db.prepare('DELETE FROM github_pr_watches WHERE workspace_id = ? AND number = ?').run(row.workspace_id, row.number);
    } else {
      store.db.prepare('UPDATE github_pr_watches SET snapshot_json = ?, failures = 0, last_error = NULL, last_checked_at = ?, next_check_at = ? WHERE workspace_id = ? AND number = ?')
        .run(JSON.stringify(snapshot), new Date(this.now()).toISOString(), new Date(this.now() + this.interval).toISOString(), row.workspace_id, row.number);
    }
    // Merge/close on its own is mirrored onto the thread's PR badge; an agent
    // turn is only started when there is something else to look at.
    const actionable = changes.filter((change) => !/^The pull request was (merged|closed|reopened)\.$/.test(change));
    if (actionable.length === 0) return;
    const thread = store.db.prepare('SELECT thread_key FROM github_pull_requests WHERE workspace_id = ? AND number = ?')
      .get(row.workspace_id, row.number) as { thread_key: string } | undefined;
    if (thread === undefined || thread.thread_key === '') return;
    await this.deps.postFollowUp(thread.thread_key, describePrChanges({ number: row.number, url: fresh.url, title: fresh.title }, changes))
      .catch(() => undefined);
  }
}
