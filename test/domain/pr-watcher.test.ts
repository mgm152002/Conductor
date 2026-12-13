import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import {
  PrWatcher, buildPrSnapshot, describePrChanges, diffPrSnapshot, queueThreadFollowUp, type PrSnapshot,
} from '@main/domain/pr-watcher';

let store: SqliteStore | undefined;
afterEach(() => { store?.close(); store = undefined; });

const base: PrSnapshot = {
  state: 'open', headSha: 'a', checks: 'pending', failing: [], reviews: 0, reviewStates: {}, comments: 0, mergeable: true,
};

describe('buildPrSnapshot', () => {
  it('summarizes checks, keeps the latest meaningful review per reviewer, and counts all comments', () => {
    const snapshot = buildPrSnapshot({
      pr: { state: 'open', merged_at: null, head: { sha: 'abc' }, mergeable: false, mergeable_state: 'dirty', comments: 2, review_comments: 3 },
      reviews: [
        { state: 'CHANGES_REQUESTED', user: { login: 'ann' } },
        { state: 'COMMENTED', user: { login: 'ann' } },
        { state: 'COMMENTED', user: { login: 'bob' } },
        { state: 'APPROVED', user: { login: 'bob' } },
        { state: 'PENDING', user: { login: 'me' } },
      ],
      checkRuns: [
        { name: 'lint', status: 'completed', conclusion: 'success' },
        { name: 'test', status: 'completed', conclusion: 'failure' },
        { name: 'build', status: 'in_progress', conclusion: null },
      ],
    });
    expect(snapshot).toEqual({
      state: 'open', headSha: 'abc', checks: 'failure', failing: ['test'], reviews: 4,
      reviewStates: { ann: 'CHANGES_REQUESTED', bob: 'APPROVED' }, comments: 5, mergeable: false, mergeableState: 'dirty',
    });
  });

  it('reports merged, pending and no checks', () => {
    expect(buildPrSnapshot({ pr: { state: 'closed', merged_at: '2026-01-01' }, reviews: [], checkRuns: [] })).toMatchObject({ state: 'merged', checks: 'none' });
    expect(buildPrSnapshot({ pr: { state: 'open' }, reviews: [], checkRuns: [{ name: 'x', status: 'queued', conclusion: null }] }).checks).toBe('pending');
  });
});

describe('diffPrSnapshot', () => {
  it('returns nothing when nothing changed, and ignores checks going back to pending', () => {
    expect(diffPrSnapshot(base, { ...base })).toEqual([]);
    expect(diffPrSnapshot({ ...base, checks: 'success' }, { ...base, checks: 'pending' })).toEqual([]);
  });

  it('describes check outcomes, newly failing checks, reviews, comments and conflicts', () => {
    const next: PrSnapshot = {
      ...base, checks: 'failure', failing: ['test'], reviews: 2,
      reviewStates: { ann: 'APPROVED', bob: 'CHANGES_REQUESTED' }, comments: 3, mergeable: false,
    };
    expect(diffPrSnapshot(base, next)).toEqual([
      'Checks failing: test.', '@ann approved.', '@bob requested changes.', '3 new comments.',
      'It now has merge conflicts with the base branch.',
    ]);
    // Already failing: only report checks that newly failed.
    expect(diffPrSnapshot(next, { ...next, failing: ['lint', 'test'] })).toEqual(['Checks failing: lint.']);
    expect(diffPrSnapshot(next, { ...next, failing: ['test'] })).toEqual([]);
    expect(diffPrSnapshot({ ...next, checks: 'failure' }, { ...next, checks: 'success', failing: [], mergeable: true }))
      .toEqual(['All checks passed.', 'The merge conflicts are resolved.']);
  });

  it('counts extra reviews from a reviewer whose state did not change', () => {
    const prev = { ...base, reviews: 1, reviewStates: { ann: 'COMMENTED' } };
    expect(diffPrSnapshot(prev, { ...prev, reviews: 3 })).toEqual(['2 new reviews.']);
  });

  it('ignores unknown mergeability and reports merge/close/reopen', () => {
    expect(diffPrSnapshot(base, { ...base, mergeable: null })).toEqual([]);
    expect(diffPrSnapshot(base, { ...base, state: 'merged' })).toEqual(['The pull request was merged.']);
    expect(diffPrSnapshot(base, { ...base, state: 'closed' })).toEqual(['The pull request was closed.']);
    expect(diffPrSnapshot({ ...base, state: 'closed' }, base)).toEqual(['The pull request was reopened.']);
  });

  it('formats the follow-up message', () => {
    const text = describePrChanges({ number: 7, url: 'https://github.com/a/b/pull/7', title: 'T' }, ['All checks passed.']);
    expect(text).toContain('#7 "T" (https://github.com/a/b/pull/7)');
    expect(text).toContain('- All checks passed.');
  });
});

async function seed() {
  store = new SqliteStore(':memory:');
  await store.migrate();
  const s = store;
  const project = new WorkspaceService(s).create({ name: 'P', rootPath: tmpdir() });
  const threadKey = randomUUID();
  const now = new Date().toISOString();
  s.db.prepare(`INSERT INTO tasks (id, workspace_id, objective, state, thread_id, created_at, updated_at) VALUES (?, ?, 'Fix', 'COMPLETED', ?, ?, ?)`)
    .run(threadKey, project.id, threadKey, now, now);
  s.db.prepare(`INSERT INTO github_pull_requests (id, workspace_id, thread_key, root_task_id, number, url, title, branch, state, created_at, updated_at)
                VALUES (?, ?, ?, ?, 7, 'https://github.com/a/b/pull/7', 'PR', 'conductor/x', 'open', ?, ?)`)
    .run(randomUUID(), project.id, threadKey, threadKey, now, now);
  return { s, project, threadKey };
}

describe('PrWatcher', () => {
  it('stores a baseline on watch, posts changes to the thread, and persists the new snapshot', async () => {
    const { s, project, threadKey } = await seed();
    let clock = 1_000_000;
    let current: PrSnapshot = { ...base };
    const posted: { threadKey: string; text: string }[] = [];
    const watcher = new PrWatcher({
      store: s, intervalMs: 60_000, now: () => clock,
      snapshot: async () => ({ snapshot: current, url: 'https://github.com/a/b/pull/7', title: 'PR' }),
      postFollowUp: async (key, text) => { posted.push({ threadKey: key, text }); },
    });
    expect(watcher.status(project.id, 7).watching).toBe(false);
    expect((await watcher.setWatch(project.id, 7, true)).watching).toBe(true);

    // Not due yet.
    current = { ...base, comments: 1 };
    await watcher.tick();
    expect(posted).toEqual([]);

    clock += 60_000;
    await watcher.tick();
    expect(posted).toHaveLength(1);
    expect(posted[0]!.threadKey).toBe(threadKey);
    expect(posted[0]!.text).toContain('1 new comment.');

    // Same state again: nothing new is posted.
    clock += 60_000;
    await watcher.tick();
    expect(posted).toHaveLength(1);

    expect((await watcher.setWatch(project.id, 7, false)).watching).toBe(false);
    expect(s.db.prepare('SELECT COUNT(*) AS n FROM github_pr_watches').get()).toEqual({ n: 0 });
  });

  it('backs off after errors and recovers', async () => {
    const { s, project } = await seed();
    let clock = 0;
    let failing = false;
    const snapshot = vi.fn(async () => {
      if (failing) throw new Error('GitHub API 502: bad gateway');
      return { snapshot: base, url: 'u', title: 't' };
    });
    const watcher = new PrWatcher({ store: s, intervalMs: 60_000, maxBackoffMs: 300_000, now: () => clock, snapshot, postFollowUp: async () => undefined });
    await watcher.setWatch(project.id, 7, true);
    failing = true;
    clock = 60_000;
    await watcher.tick();
    let status = watcher.status(project.id, 7);
    expect(status.lastError).toContain('502');
    const row = () => s.db.prepare('SELECT failures, next_check_at FROM github_pr_watches').get() as { failures: number; next_check_at: string };
    expect(row().failures).toBe(1);
    expect(Date.parse(row().next_check_at)).toBe(60_000 + 120_000);
    clock = 60_000 + 120_000;
    await watcher.tick();
    expect(row().failures).toBe(2);
    expect(Date.parse(row().next_check_at)).toBe(clock + 240_000);
    clock += 240_000;
    await watcher.tick();
    expect(Date.parse(row().next_check_at)).toBe(clock + 300_000); // capped
    failing = false;
    clock += 300_000;
    await watcher.tick();
    status = watcher.status(project.id, 7);
    expect(status.lastError).toBeUndefined();
    expect(row().failures).toBe(0);
  });

  it('stops watching once the PR is merged, posting only when something else changed', async () => {
    const { s, project } = await seed();
    let clock = 0;
    let current: PrSnapshot = base;
    const posted: string[] = [];
    const watcher = new PrWatcher({
      store: s, intervalMs: 1, now: () => clock,
      snapshot: async () => ({ snapshot: current, url: 'u', title: 't' }),
      postFollowUp: async (_key, text) => { posted.push(text); },
    });
    await watcher.setWatch(project.id, 7, true);
    current = { ...base, state: 'merged' };
    clock = 10;
    await watcher.tick();
    expect(posted).toEqual([]);
    expect(watcher.status(project.id, 7).watching).toBe(false);
  });

  it('refuses to watch a PR that is not open', async () => {
    const { s, project } = await seed();
    const watcher = new PrWatcher({
      store: s, snapshot: async () => ({ snapshot: { ...base, state: 'closed' }, url: 'u', title: 't' }), postFollowUp: async () => undefined,
    });
    await expect(watcher.setWatch(project.id, 7, true)).rejects.toThrow(/only open/);
  });
});

describe('queueThreadFollowUp', () => {
  it('queues behind a working task, or continues a settled thread', async () => {
    const { s, project, threadKey } = await seed();
    const runner = { enqueueMessage: vi.fn(async () => undefined), create: vi.fn(async () => ({}) as never) };
    await queueThreadFollowUp(s, runner, threadKey, 'hello');
    expect(runner.create).toHaveBeenCalledWith({ workspaceId: project.id, objective: 'hello', parentTaskId: threadKey });
    const working = randomUUID();
    const later = new Date(Date.now() + 1000).toISOString();
    s.db.prepare(`INSERT INTO tasks (id, workspace_id, objective, state, thread_id, parent_task_id, created_at, updated_at) VALUES (?, ?, 'Next', 'RUNNING', ?, ?, ?, ?)`)
      .run(working, project.id, threadKey, threadKey, later, later);
    await queueThreadFollowUp(s, runner, threadKey, 'again');
    expect(runner.enqueueMessage).toHaveBeenCalledWith({ taskId: working, objective: 'again', mode: 'queue' });
    await queueThreadFollowUp(s, runner, randomUUID(), 'nobody');
    expect(runner.create).toHaveBeenCalledTimes(1);
  });
});
