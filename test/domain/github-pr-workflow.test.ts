import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { GitHubService, tailLog } from '@main/domain/github-service';
import type { PullRequestBundle } from '@shared/github-contract';
import type { Task } from '@shared/domain';

let root: string | undefined;
let store: SqliteStore | undefined;
afterEach(() => { store?.close(); if (root) rmSync(root, { recursive: true, force: true }); root = undefined; });

const TOKEN = 'ghp_test_token_123';
type Call = { url: string; method: string; body?: unknown; auth?: string };
type Route = (url: string, init: RequestInit | undefined) => Response | undefined;

function json(value: unknown, status = 200): Response { return new Response(JSON.stringify(value), { status }); }

async function seed(route: Route = () => undefined) {
  root = mkdtempSync(join(tmpdir(), 'conductor-prflow-'));
  const project = join(root, 'project');
  execFileSync('git', ['init', '-q', project]);
  execFileSync('git', ['-C', project, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
  store = new SqliteStore(':memory:');
  await store.migrate();
  const s = store;
  const workspaces = new WorkspaceService(s);
  const workspace = workspaces.create({ name: 'Project', rootPath: project });
  const secrets = new Map<string, string>();
  const calls: Call[] = [];
  const started: { workspaceId: string; objective: string; startCommit: string }[] = [];
  const getTask = (id: string): Task | undefined => {
    const row = s.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return {
      id: row['id'], workspaceId: row['workspace_id'], objective: row['objective'], state: row['state'], threadId: row['thread_id'],
      acceptanceCriteria: [], contextRefs: [], createdAt: row['created_at'], updatedAt: row['updated_at'],
      ...(row['pr_number'] ? { prNumber: row['pr_number'] as number } : {}),
    } as unknown as Task;
  };
  const service = new GitHubService({
    store: s, workspaces,
    secrets: {
      put: async ({ value }: { value: string }) => { const id = `sec_${secrets.size}`; secrets.set(id, value); return { id, label: 't', createdAt: '' }; },
      delete: async (id: string) => { secrets.delete(id); },
    } as never,
    resolveSecret: async (id) => secrets.get(id),
    getTask,
    openExternal: async () => undefined,
    startThread: async (input) => {
      started.push(input);
      const id = randomUUID();
      const now = new Date().toISOString();
      s.db.prepare(`INSERT INTO tasks (id, workspace_id, objective, state, thread_id, created_at, updated_at) VALUES (?, ?, ?, 'CREATED', ?, ?, ?)`)
        .run(id, input.workspaceId, input.objective, id, now, now);
      return getTask(id)!;
    },
    fetchFn: (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url, method: init?.method ?? 'GET',
        ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}),
        ...(headers['authorization'] !== undefined ? { auth: headers['authorization'] } : {}),
      });
      if (url.endsWith('/user')) return json({ login: 'octocat' });
      const routed = route(url, init);
      if (routed !== undefined) return routed;
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch,
  });
  await service.connect(workspace.id, TOKEN);
  const bundle = { detail: { number: 7 } } as unknown as PullRequestBundle;
  vi.spyOn(service, 'getPr').mockResolvedValue(bundle);
  return { s, project, workspace, service, calls, started, bundle };
}

const API = 'https://api.github.com/repos/acme/widgets';

describe('GitHubService inline reviews', () => {
  it('posts line comments as one review on the PR head', async () => {
    const { workspace, service, calls, bundle } = await seed((url, init) => {
      if (url === `${API}/pulls/7`) return json({ head: { sha: 'f'.repeat(40) } });
      if (url === `${API}/pulls/7/reviews` && init?.method === 'POST') return json({ id: 1 });
      return undefined;
    });
    const result = await service.submitReviewComments(workspace.id, 7, [
      { path: 'src/a.ts', line: 12, side: 'RIGHT', body: 'Rename this' },
      { path: 'src/b.ts', line: 3, side: 'LEFT', body: 'Why removed?' },
    ]);
    expect(result).toBe(bundle);
    const post = calls.find((c) => c.method === 'POST');
    expect(post).toEqual({
      url: `${API}/pulls/7/reviews`, method: 'POST', auth: `Bearer ${TOKEN}`,
      body: {
        commit_id: 'f'.repeat(40), event: 'COMMENT',
        comments: [
          { path: 'src/a.ts', line: 12, side: 'RIGHT', body: 'Rename this' },
          { path: 'src/b.ts', line: 3, side: 'LEFT', body: 'Why removed?' },
        ],
      },
    });
    await expect(service.submitReviewComments(workspace.id, 7, [])).rejects.toThrow(/at least one/);
  });

  it('requests reviewers, deduplicated', async () => {
    const { workspace, service, calls } = await seed((url) => url === `${API}/pulls/7/requested_reviewers` ? json({}) : undefined);
    await service.requestReviewers(workspace.id, 7, ['ann', 'bob', 'ann']);
    expect(calls.at(-1)).toMatchObject({ url: `${API}/pulls/7/requested_reviewers`, method: 'POST', body: { reviewers: ['ann', 'bob'] } });
  });
});

describe('GitHubService CI operations', () => {
  const runs: Route = (url) => {
    if (url === `${API}/check-runs/55`) return json({ id: 55, name: 'test', html_url: 'https://github.com/acme/widgets/runs/55', app: { slug: 'github-actions' } });
    if (url === `${API}/check-runs/56`) return json({ id: 56, name: 'codecov', app: { slug: 'codecov' } });
    return undefined;
  };

  it('reads the tail of an Actions job log without sending the token to the blob host', async () => {
    const lines = Array.from({ length: 250 }, (_, i) => `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.1234567Z line ${i}`);
    const { workspace, service, calls } = await seed((url, init) => {
      if (url === `${API}/actions/jobs/55/logs`) {
        expect(init?.redirect).toBe('manual');
        return new Response(null, { status: 302, headers: { location: 'https://blob.example.com/log?sig=1' } });
      }
      if (url === 'https://blob.example.com/log?sig=1') return new Response(`\uFEFF${lines.join('\r\n')}\n${TOKEN}\n`, { status: 200 });
      return runs(url, init);
    });
    const log = await service.checkLogs(workspace.id, 55);
    expect(log).toMatchObject({ checkRunId: 55, name: 'test', url: 'https://github.com/acme/widgets/runs/55', lines: 200, truncated: true });
    const out = log.log.split('\n');
    expect(out[0]).toBe('line 51');
    expect(out.at(-2)).toBe('line 249');
    expect(out.at(-1)).toBe('***');
    expect(calls.find((c) => c.url.startsWith('https://blob.example.com'))?.auth).toBeUndefined();
    await expect(service.checkLogs(workspace.id, 56)).rejects.toThrow(/not a GitHub Actions job/);
  });

  it('explains an expired log', async () => {
    const { workspace, service } = await seed((url, init) => url === `${API}/actions/jobs/55/logs` ? new Response('gone', { status: 410 }) : runs(url, init));
    await expect(service.checkLogs(workspace.id, 55)).rejects.toThrow(/no longer available/);
  });

  it('re-runs an Actions job, and re-requests other checks', async () => {
    const { workspace, service, calls } = await seed((url, init) => {
      if (url === `${API}/actions/jobs/55/rerun` && init?.method === 'POST') return new Response('', { status: 201 });
      if (url === `${API}/check-runs/56/rerequest` && init?.method === 'POST') return new Response('', { status: 201 });
      return runs(url, init);
    });
    await service.rerunCheck(workspace.id, 55);
    await service.rerunCheck(workspace.id, 56);
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual([`${API}/actions/jobs/55/rerun`, `${API}/check-runs/56/rerequest`]);
  });

  it('trims logs by line and by size', () => {
    expect(tailLog('a\nb\nc\n\n', 2)).toEqual({ log: 'b\nc', lines: 2, truncated: true });
    expect(tailLog('a\nb', 5)).toEqual({ log: 'a\nb', lines: 2, truncated: false });
    const big = tailLog(Array.from({ length: 10 }, () => 'x'.repeat(10)).join('\n'), 200, 25);
    expect(big.truncated).toBe(true);
    expect(big.log).toBe('xxxxxxxxxx\nxxxxxxxxxx');
  });
});

describe('GitHubService PR monitoring snapshot', () => {
  it('builds the snapshot from the PR, reviews and check runs and mirrors the state locally', async () => {
    const { s, workspace, service } = await seed((url) => {
      if (url === `${API}/pulls/7`) return json({
        html_url: 'https://github.com/acme/widgets/pull/7', title: 'PR', state: 'closed', merged_at: '2026-01-02T00:00:00Z',
        head: { ref: 'feature', sha: 'abc' }, mergeable: null, comments: 1, review_comments: 2,
      });
      if (url === `${API}/pulls/7/reviews?per_page=100`) return json([{ state: 'APPROVED', user: { login: 'ann' } }]);
      if (url === `${API}/commits/abc/check-runs?per_page=100`) return json({ check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] });
      return undefined;
    });
    const now = new Date().toISOString();
    s.db.prepare(`INSERT INTO github_pull_requests (id, workspace_id, thread_key, root_task_id, number, url, title, branch, state, created_at, updated_at)
                  VALUES (?, ?, '', '', 7, 'https://github.com/acme/widgets/pull/7', 'PR', 'feature', 'open', ?, ?)`).run(randomUUID(), workspace.id, now, now);
    const result = await service.prSnapshot(workspace.id, 7);
    expect(result.snapshot).toMatchObject({ state: 'merged', checks: 'success', reviews: 1, reviewStates: { ann: 'APPROVED' }, comments: 3, mergeable: null });
    expect(service.listPrs(workspace.id)[0]?.state).toBe('merged');
  });

  it('propagates review fetch errors so the watcher backs off', async () => {
    const { workspace, service } = await seed((url) => {
      if (url === `${API}/pulls/7`) return json({ html_url: 'u', title: 'PR', state: 'open', head: { sha: 'abc' } });
      if (url.includes('/reviews')) return json({ message: 'boom' }, 500);
      if (url.includes('/check-runs')) return json({ check_runs: [] });
      return undefined;
    });
    await expect(service.prSnapshot(workspace.id, 7)).rejects.toThrow(/500/);
  });
});

describe('GitHubService.workOnPr', () => {
  it('fetches pull/N/head, starts a thread at that commit, and links the thread to the PR', async () => {
    const { s, project, workspace, service, started } = await seed((url) => url === `${API}/pulls/7` ? json({
      number: 7, html_url: 'https://github.com/acme/widgets/pull/7', title: 'Fix login', body: 'Fixes the loop', state: 'open',
      head: { ref: 'feature/login', sha: 'ignored' }, base: { ref: 'main' },
    }) : undefined);
    // An upstream with a PR head ref, reached through the authenticated URL via insteadOf.
    const upstream = join(root!, 'upstream.git');
    const work = join(root!, 'work');
    execFileSync('git', ['init', '-q', '--bare', upstream]);
    execFileSync('git', ['init', '-q', work]);
    writeFileSync(join(work, 'a.txt'), 'pr change\n');
    execFileSync('git', ['-C', work, 'add', '.']);
    execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'pr']);
    const sha = execFileSync('git', ['-C', work, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    execFileSync('git', ['-C', work, 'push', '-q', upstream, 'HEAD:refs/pull/7/head']);
    execFileSync('git', ['-C', project, 'config', `url.${upstream}.insteadOf`, `https://x-access-token:${TOKEN}@github.com/acme/widgets.git`]);

    const task = await service.workOnPr(workspace.id, 7);
    expect(started).toHaveLength(1);
    expect(started[0]!.startCommit).toBe(sha);
    expect(started[0]!.objective).toContain('pull request #7 "Fix login"');
    expect(started[0]!.objective).toContain('Fixes the loop');
    expect(execFileSync('git', ['-C', project, 'rev-parse', 'refs/conductor/pr/7'], { encoding: 'utf8' }).trim()).toBe(sha);
    const pr = service.listPrs(workspace.id)[0];
    expect(pr).toMatchObject({ number: 7, threadKey: task.id, branch: 'feature/login', state: 'open' });
    expect(task.prNumber).toBe(7);
    expect(s.db.prepare('SELECT pr_number FROM tasks WHERE id = ?').get(task.id)).toEqual({ pr_number: 7 });
  });

  it('reports a fetch failure without leaking the token', async () => {
    const { project, workspace, service, started } = await seed((url) => url === `${API}/pulls/7` ? json({ number: 7, html_url: 'u', title: 't', state: 'open' }) : undefined);
    execFileSync('git', ['-C', project, 'config', `url.${join(root!, 'missing.git')}.insteadOf`, `https://x-access-token:${TOKEN}@github.com/acme/widgets.git`]);
    const error = await service.workOnPr(workspace.id, 7).then(() => new Error('resolved'), (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain(TOKEN);
    expect(error.message).not.toBe('resolved');
    expect(started).toEqual([]);
  });
});
