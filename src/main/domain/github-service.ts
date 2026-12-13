import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {checkouts,existingCheckout} from './checkout';
import { existsSync } from 'node:fs';
import { gitWithToken } from './git-auth';
import { projectRepositories, threadRepoPath } from './multi-repo';
import { detectStacks } from '@shared/pr-stacks';
import type { Store } from '../db/types';
import type { Task } from '@shared/domain';
import type {
  CheckLog, CreatePrResult, GitHubConnectionStatus, GitHubRepoRef, IssueContext, IssueList, IssueRecord, PrLineComment, PrMergeMethod, PrReviewEvent,
  PullRequestBundle, PullRequestRecord, PullRequestState,
  PrStackLayer, PrStackView, PublishResult, StackMergeReport, StackRebaseReport, ThreadPrLink,
} from '@shared/github-contract';
import { buildPrSnapshot, type PrSnapshot, type SnapshotInput } from './pr-watcher';
import type { WorkspaceService } from './workspace-service';
import type { SecretStore } from '../secrets/secret-store';
import { registeredBranch, worktreeBranch } from './worktree';
import { resolvePrDescription, type PrDescriptionContext } from './pr-description';

// Per-project GitHub integration. A project's repository is detected from
// its git `origin` remote; the user's personal access token lives in the
// macOS Keychain (metadata + login in preferences). When a Work agent
// finishes, the thread's worktree is committed, its branch pushed, and a
// pull request opened through the GitHub API and linked to the thread.

const API = 'https://api.github.com';

export interface GitHubServiceDeps {
  store: Store;
  workspaces: WorkspaceService;
  secrets: SecretStore;
  resolveSecret: (secretId: string) => Promise<string | undefined>;
  getTask: (taskId: string) => Task | undefined;
  onTaskUpdated?: (task: Task) => void;
  /**
   * Resolve the thread's model-generated title, generating it if needed.
   * Awaited (bounded by the caller's race) so a PR never gets the raw
   * first-message placeholder as its title when a generated title is coming.
   */
  ensureThreadTitle?: (task: Task) => Promise<string | undefined>;
  /**
   * Agent-written PR description from the finished change (commits, files,
   * diff). Absent or failing means a deterministic summary of the change is
   * used — the PR body is never the user's raw prompt.
   */
  generatePrDescription?: (context: PrDescriptionContext) => Promise<string | undefined>;
  openExternal: (url: string) => Promise<void>;
  fetchFn?: typeof fetch;
  /** Base delay between merge retries while GitHub recomputes a retargeted PR (tests use 0). */
  stackRetryDelayMs?: number;
  /**
   * Start a new local Work thread whose worktree is created at `startCommit`
   * (see `ensureWorktree`). Required for "Work on PR".
   */
  startThread?: (input: { workspaceId: string; objective: string; startCommit: string }) => Promise<Task>;
}

/** Parse a GitHub `origin` remote URL (SSH or HTTPS) into owner/name. */
export function parseGitHubRemote(remote: string): GitHubRepoRef | null {
  const trimmed = remote.trim().replace(/\.git$/, '');
  const ssh = /^git@github\.com:([^/]+)\/([^/]+)$/.exec(trimmed);
  const https = /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\/.*)?$/.exec(trimmed);
  const match = ssh ?? https;
  if (match === null) return null;
  const owner = match[1]!;
  const name = match[2]!;
  return { owner, name, fullName: `${owner}/${name}` };
}

/** GitHub reports merged PRs as closed with `merged_at` set. */
export function pullRequestState(pr: { state?: string; merged_at?: string | null }): PullRequestState {
  if (pr.merged_at) return 'merged';
  return pr.state === 'closed' ? 'closed' : 'open';
}

function git(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile('git', ['-C', cwd, ...args], {
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 120_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (error, stdout, stderr) => {
      if (error === null) { resolvePromise({ code: 0, stdout: String(stdout), stderr: String(stderr) }); return; }
      const code = (error as NodeJS.ErrnoException).code;
      if (typeof code === 'number') { resolvePromise({ code, stdout: String(stdout), stderr: String(stderr) }); return; }
      reject(error);
    });
  });
}

function firstLine(text: string, limit = 120): string {
  const line = text.trim().split('\n').find((entry) => entry.trim() !== '') ?? 'Conductor thread';
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

// -- change-intent classification -------------------------------------------
//
// Auto-PR must only fire for tasks that asked for a change. A question about
// the project ("how does auth work?", "explain this file", "why is the build
// red?") runs the same agent machinery and completes the same way, but
// opening a pull request for it is always wrong — even if the agent touched
// files incidentally while answering. Manual PR creation is unaffected.
//
// The classifier is deliberately conservative in one direction: it returns
// true only for change-directed requests. Politeness wrappers are peeled
// first ("can you fix…" is a change; "can you explain…" is not), an
// explanation followed by a change clause ("explain the bug and fix it") is
// a change, and a plain statement of a problem ("the export button crashes")
// counts as a change request — in a project thread that is a work order.
// Anything question- or explanation-shaped returns false; the user can
// still open a PR manually, so a miss costs one click, while a spurious PR
// costs review noise every time.

const CHANGE_VERBS = new Set([
  'fix', 'implement', 'add', 'create', 'update', 'change', 'modify', 'remove',
  'delete', 'refactor', 'rename', 'replace', 'introduce', 'migrate', 'patch',
  'resolve', 'address', 'enable', 'disable', 'improve', 'optimize', 'optimise',
  'write', 'build', 'generate', 'convert', 'integrate', 'bump', 'upgrade',
  'downgrade', 'extract', 'split', 'merge', 'revert', 'restore', 'support',
  'make', 'adjust', 'tweak', 'configure', 'set', 'install', 'clean',
]);

const EXPLAIN_VERBS = new Set([
  'explain', 'describe', 'summarize', 'summarise', 'outline', 'list',
  'compare', 'review', 'examine', 'investigate', 'explore', 'check',
  'analyze', 'analyse', 'clarify', 'define', 'find', 'identify',
]);

const EXPLAIN_PHRASES = [
  'tell me', 'walk me through', 'walk through', 'give me', 'show me',
  'help me understand', 'i want to understand', 'i need to understand',
];

const QUESTION_STARTERS = new Set([
  'what', 'why', 'how', 'where', 'when', 'which', 'who', 'whom', 'whose',
  'is', 'are', 'was', 'were', 'do', 'does', 'did', 'have', 'has', 'had', 'should',
]);

const POLITE_PREFIX = /^(please\s+|can you\s+|could you\s+|would you\s+|will you\s+|i want you to\s+|i need you to\s+|i'd like you to\s+|let's\s+|lets\s+)/;
const CHANGE_CLAUSE = /\b(?:and|then|and then)\s+(?:also\s+)?(?:please\s+)?(?:fix|implement|add|create|update|change|modify|remove|delete|refactor|rename|replace|resolve|address|patch|enable|disable)\b/;

/** Whether a task's objective asks for a code change (vs. an answer). */
export function isChangeRequest(objective: string): boolean {
  const text = objective.trim().toLowerCase().replace(/\s+/g, ' ');
  if (text === '') return false;
  let stripped = text;
  for (;;) {
    const next = stripped.replace(POLITE_PREFIX, '');
    if (next === stripped) break;
    stripped = next;
  }
  // "Explain the bug and fix it" — the change clause wins over the framing.
  if (CHANGE_CLAUSE.test(stripped)) return true;
  const firstWord = (stripped.split(' ')[0] ?? '').replace(/[^a-z'-]/g, '');
  if (CHANGE_VERBS.has(firstWord)) return true;
  if (EXPLAIN_VERBS.has(firstWord)) return false;
  if (EXPLAIN_PHRASES.some((phrase) => stripped === phrase || stripped.startsWith(`${phrase} `))) return false;
  if (QUESTION_STARTERS.has(firstWord)) return false;
  if (text.endsWith('?')) return false;
  if (/\b(understand|explanation|overview)\b/.test(stripped)) return false;
  return true;
}

/** Last `maxLines` lines of a CI log, with Actions' per-line timestamps removed. */
export function tailLog(text: string, maxLines = 200, maxChars = 40_000): { log: string; lines: number; truncated: boolean } {
  const all = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    .split('\n').map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/, ''));
  while (all.length > 0 && all[all.length - 1]!.trim() === '') all.pop();
  let lines = all.slice(-maxLines);
  let log = lines.join('\n');
  let truncated = lines.length < all.length;
  if (log.length > maxChars) {
    log = log.slice(-maxChars);
    log = log.slice(log.indexOf('\n') + 1);
    lines = log.split('\n');
    truncated = true;
  }
  return { log, lines: lines.length, truncated };
}

interface ThreadPrRow {
  workspace_id: string; thread_key: string; repo_name: string; repo_full_name: string;
  number: number; url: string; title: string; branch: string; state: string;
}

interface PrRow {
  id: string; workspace_id: string; thread_key: string; root_task_id: string;
  number: number; url: string; title: string; branch: string; state: string;
  created_at: string; updated_at: string;
}

export class GitHubService {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly deps: GitHubServiceDeps) {
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  // -- preferences (workspace-scoped, alongside SettingsService rows) -------

  private pref(workspaceId: string, key: string): string | undefined {
    const row = this.deps.store.db.prepare(
      'SELECT value_json FROM preferences WHERE scope = ? AND workspace_id = ? AND key = ?',
    ).get('workspace', workspaceId, `github.${key}`) as { value_json: string } | undefined;
    if (row === undefined) return undefined;
    try {
      const value: unknown = JSON.parse(row.value_json);
      return typeof value === 'string' ? value : undefined;
    } catch { return undefined; }
  }

  private setPref(workspaceId: string, key: string, value: string | undefined): void {
    if (value === undefined) {
      this.deps.store.db.prepare('DELETE FROM preferences WHERE scope = ? AND workspace_id = ? AND key = ?')
        .run('workspace', workspaceId, `github.${key}`);
      return;
    }
    this.deps.store.db.prepare(
      `INSERT INTO preferences (scope, workspace_id, key, value_json) VALUES (?, ?, ?, ?)
       ON CONFLICT (scope, workspace_id, key) DO UPDATE SET value_json = excluded.value_json`,
    ).run('workspace', workspaceId, `github.${key}`, JSON.stringify(value));
  }

  // -- connection -----------------------------------------------------------

  private async repoFor(rootPath: string): Promise<GitHubRepoRef | null> {
    const remote = await git(rootPath, ['remote', 'get-url', 'origin']).catch(() => null);
    if (remote === null || remote.code !== 0) return null;
    return parseGitHubRemote(remote.stdout);
  }

  private async token(workspaceId: string): Promise<string | undefined> {
    const secretId = this.pref(workspaceId, 'secretId');
    if (secretId === undefined) return undefined;
    return this.deps.resolveSecret(secretId);
  }

  async status(workspaceId: string): Promise<GitHubConnectionStatus> {
    const workspace = this.deps.workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error('Project not found');
    const repo = await this.repoFor(workspace.rootPath);
    const login = this.pref(workspaceId, 'login');
    const lastError = this.pref(workspaceId, 'lastError');
    const lastErrorAt = this.pref(workspaceId, 'lastErrorAt');
    const baseBranch = this.pref(workspaceId, 'baseBranch');
    return {
      workspaceId,
      repo,
      connected: this.pref(workspaceId, 'secretId') !== undefined,
      ...(login !== undefined ? { login } : {}),
      autoPr: this.pref(workspaceId, 'autoPr') === 'true',
      ...(baseBranch !== undefined ? { baseBranch } : {}),
      ...(lastError !== undefined ? { lastError, ...(lastErrorAt !== undefined ? { lastErrorAt } : {}) } : {}),
    };
  }

  private async api<T>(token: string | undefined, path: string, init?: RequestInit): Promise<T> {
    const response = await this.fetchFn(`${API}${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json',
        ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
        'x-github-api-version': '2022-11-28',
        ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
    });
    const text = await response.text();
    let body: unknown = null;
    try { body = text === '' ? null : JSON.parse(text); } catch { body = null; }
    if (!response.ok) {
      const message = (body as { message?: string } | null)?.message ?? text.slice(0, 200);
      const error = `GitHub API ${response.status}: ${message}`;
      throw new Error(token !== undefined ? error.replaceAll(token, '***') : error);
    }
    return body as T;
  }

  async connect(workspaceId: string, token: string): Promise<GitHubConnectionStatus> {
    const workspace = this.deps.workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error('Project not found');
    const user = await this.api<{ login: string }>(token, '/user');
    const previous = this.pref(workspaceId, 'secretId');
    if (previous !== undefined) await this.deps.secrets.delete(previous).catch(() => undefined);
    const secret = await this.deps.secrets.put({
      label: `GitHub token · ${workspace.name}`,
      value: token,
      owner: `github:${workspaceId}`,
    });
    this.setPref(workspaceId, 'secretId', secret.id);
    this.setPref(workspaceId, 'login', user.login);
    this.setPref(workspaceId, 'lastError', undefined);
    return this.status(workspaceId);
  }

  async disconnect(workspaceId: string): Promise<GitHubConnectionStatus> {
    const secretId = this.pref(workspaceId, 'secretId');
    if (secretId !== undefined) await this.deps.secrets.delete(secretId).catch(() => undefined);
    for (const key of ['secretId', 'login', 'lastError', 'lastErrorAt']) this.setPref(workspaceId, key, undefined);
    return this.status(workspaceId);
  }

  async setAutoPr(workspaceId: string, enabled: boolean): Promise<GitHubConnectionStatus> {
    this.setPref(workspaceId, 'autoPr', enabled ? 'true' : 'false');
    return this.status(workspaceId);
  }

  async setBaseBranch(workspaceId: string, branch: string): Promise<GitHubConnectionStatus> {
    this.setPref(workspaceId, 'baseBranch', branch === '' ? undefined : branch);
    return this.status(workspaceId);
  }

  // -- pull requests ----------------------------------------------------------

  private async requireConnection(workspaceId: string): Promise<{ rootPath: string; repo: GitHubRepoRef; token: string }> {
    const workspace = this.deps.workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error('Project not found');
    const repo = await this.repoFor(workspace.rootPath);
    if (repo === null) throw new Error('This project has no GitHub `origin` remote, so no pull request can be opened.');
    const token = await this.token(workspaceId);
    if (token === undefined) throw new Error('GitHub is not connected for this project. Connect it in Settings → GitHub.');
    return { rootPath: workspace.rootPath, repo, token };
  }

  private toRecord(row: PrRow): PullRequestRecord {
    const root = this.deps.getTask(row.root_task_id);
    return {
      id: row.id, workspaceId: row.workspace_id, threadKey: row.thread_key,
      number: row.number, url: row.url, title: row.title, branch: row.branch,
      state: row.state as PullRequestState,
      threadTitle: root !== undefined ? (root.title ?? firstLine(root.objective, 80)) : row.title,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  listPrs(workspaceId: string): PullRequestRecord[] {
    const rows = this.deps.store.db.prepare(
      'SELECT * FROM github_pull_requests WHERE workspace_id = ? ORDER BY number DESC',
    ).all(workspaceId) as PrRow[];
    return rows.map((row) => this.toRecord(row));
  }

  private savePr(workspaceId: string, threadKey: string, pr: { number: number; url: string; title: string; branch: string; state: PullRequestState }): PullRequestRecord {
    const now = new Date().toISOString();
    const existing = this.deps.store.db.prepare(
      'SELECT * FROM github_pull_requests WHERE workspace_id = ? AND number = ?',
    ).get(workspaceId, pr.number) as PrRow | undefined;
    if (existing !== undefined) {
      this.deps.store.db.prepare('UPDATE github_pull_requests SET url = ?, title = ?, branch = ?, state = ?, thread_key = ?, root_task_id = ?, updated_at = ? WHERE id = ?')
        .run(pr.url, pr.title, pr.branch, pr.state, threadKey, threadKey, now, existing.id);
    } else {
      this.deps.store.db.prepare(
        'INSERT INTO github_pull_requests (id, workspace_id, thread_key, root_task_id, number, url, title, branch, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(randomUUID(), workspaceId, threadKey, threadKey, pr.number, pr.url, pr.title, pr.branch, pr.state, now, now);
    }
    // Mirror onto the thread's root task so sidebar/header render without a join.
    this.deps.store.db.prepare('UPDATE tasks SET pr_number = ?, pr_url = ?, pr_state = ? WHERE id = ?')
      .run(pr.number, pr.url, pr.state, threadKey);
    const root = this.deps.getTask(threadKey);
    if (root !== undefined) this.deps.onTaskUpdated?.(root);
    const row = this.deps.store.db.prepare('SELECT * FROM github_pull_requests WHERE workspace_id = ? AND number = ?')
      .get(workspaceId, pr.number) as PrRow;
    return this.toRecord(row);
  }

  async createPrForThread(workspaceId: string, threadKey: string): Promise<CreatePrResult> {
    const root = this.deps.getTask(threadKey);
    if (root === undefined || root.workspaceId !== workspaceId) throw new Error('Thread not found in this project');
    const { rootPath, repo, token } = await this.requireConnection(workspaceId);
    const checkout=await existingCheckout(this.deps.store,rootPath,threadKey);
    const worktree=checkout.path;
    if(!checkout.shared&&checkout.primary)throw new Error('This thread has no worktree yet.');
    const checkedOut=await git(worktree,['branch','--show-current']);
    const branch=checkedOut.stdout.trim();
    if(checkedOut.code!==0||!branch)throw new Error('Select a branch before opening a PR.');
    const base = this.pref(workspaceId, 'baseBranch')
      ?? (await this.api<{ default_branch: string }>(token, `/repos/${repo.fullName}`)).default_branch;
    if(branch===base)throw new Error('Create a separate branch before opening a PR against '+base);
    // The PR takes the thread's model-generated title. Generation starts at
    // thread creation, so it is normally already there; if it is still
    // running, wait briefly for it rather than filing under the placeholder.
    let generated: string | undefined;
    if (this.deps.ensureThreadTitle !== undefined && !root.title?.trim()) {
      generated = await Promise.race([
        this.deps.ensureThreadTitle(root).catch(() => undefined),
        new Promise<undefined>((resolve) => { setTimeout(() => { resolve(undefined); }, 8_000); }),
      ]);
    }
    const fresh = this.deps.getTask(threadKey) ?? root;
    const title = generated ?? fresh.title ?? root.title ?? firstLine(root.objective);
    const clean = (text: string): string => text.replaceAll(token, '***');

    // Commit whatever the agent left in the worktree.
    const dirty = await git(worktree, ['status', '--porcelain']);
    if (dirty.code !== 0) throw new Error(clean(dirty.stderr.trim() || 'Could not inspect the thread worktree'));
    if (dirty.stdout.trim() !== '') {
      if(checkout.shared)throw new Error('Commit the intended files in the shared checkout before creating a PR.');
      const add = await git(worktree, ['add', '-A']);
      if (add.code !== 0) throw new Error(clean(add.stderr.trim() || 'git add failed'));
      const commit = await git(worktree, ['-c', 'user.name=Conductor', '-c', 'user.email=conductor@localhost', 'commit', '-m', title]);
      if (commit.code !== 0) throw new Error(clean(commit.stderr.trim() || 'git commit failed'));
    }

    const authRemote = `https://x-access-token:${token}@github.com/${repo.fullName}.git`;
    const fetched = await git(worktree, ['fetch', authRemote, base]);
    if (fetched.code !== 0) throw new Error(clean(fetched.stderr.trim() || `Could not fetch ${base} from GitHub`));
    const ahead = await git(worktree, ['rev-list', '--count', 'FETCH_HEAD..HEAD']);
    if (ahead.code === 0 && Number(ahead.stdout.trim()) === 0) {
      const existing = this.listPrs(workspaceId).find((pr) => pr.threadKey === threadKey);
      if (existing !== undefined) return { status: 'existing', pr: existing };
      return { status: 'no-changes', branch };
    }
    // The description is written by the agent from the finished change —
    // commits, changed files and the diff against the base — not pasted from
    // the user's prompt. Gather that context while FETCH_HEAD still names
    // the base tip.
    const lines = (result: { stdout: string } | null): string[] =>
      (result?.stdout ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
    const [log, nameOnly, stat, diff] = await Promise.all([
      git(worktree, ['log', '--reverse', '--format=%s', 'FETCH_HEAD..HEAD']).catch(() => null),
      git(worktree, ['diff', '--name-only', 'FETCH_HEAD..HEAD']).catch(() => null),
      git(worktree, ['diff', '--stat', 'FETCH_HEAD..HEAD']).catch(() => null),
      git(worktree, ['diff', 'FETCH_HEAD..HEAD']).catch(() => null),
    ]);
    const objectives = ((): string[] => {
      try {
        const rows = this.deps.store.db.prepare(
          'SELECT objective FROM tasks WHERE thread_id = ? OR id = ? ORDER BY created_at ASC, rowid ASC',
        ).all(threadKey, threadKey) as { objective: string }[];
        return rows.map((row) => row.objective).filter((objective) => objective.trim() !== '');
      } catch { return [root.objective]; }
    })();
    const body = await resolvePrDescription({
      title, objectives, branch, base,
      commits: lines(log), changedFiles: lines(nameOnly),
      diffStat: stat?.stdout.trim() ?? '', diff: diff?.stdout ?? '',
    }, this.deps.generatePrDescription);

    const push = await git(worktree, ['push', authRemote, `HEAD:${branch}`]);
    if (push.code !== 0) throw new Error(clean(push.stderr.trim() || 'git push failed'));

    let created: { number: number; html_url: string; title: string; state: string; merged_at?: string | null };
    try {
      created = await this.api(token, `/repos/${repo.fullName}/pulls`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          head: branch,
          base,
          body,
        }),
      });
    } catch (error) {
      // A PR for this branch may already exist (e.g. a follow-up message
      // finished): reuse it instead of failing the thread.
      const list = await this.api<typeof created[]>(token, `/repos/${repo.fullName}/pulls?state=all&head=${encodeURIComponent(`${repo.owner}:${branch}`)}`).catch(() => []);
      const found = list[0];
      if (found === undefined) throw error;
      created = found;
    }
    const pr = this.savePr(workspaceId, threadKey, {
      number: created.number, url: created.html_url, title: created.title, branch,
      state: pullRequestState(created),
    });
    this.setPref(workspaceId, 'lastError', undefined);
    return { status: 'created', pr };
  }

  /**
   * Sync every pull request on the repository (not just ones Conductor
   * filed) into the local table, then return the full list. PRs whose head
   * branch is a Conductor thread branch are linked to that thread; others
   * are recorded unlinked so the project PR view is complete.
   */
  async refreshPrs(workspaceId: string): Promise<PullRequestRecord[]> {
    const { repo, token } = await this.requireConnection(workspaceId);
    interface ApiPr {
      number: number;
      html_url: string;
      title: string;
      state: string;
      merged_at?: string | null;
      created_at?: string;
      updated_at?: string;
      head?: { ref?: string };
    }
    const all: ApiPr[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const batch = await this.api<ApiPr[]>(token, `/repos/${repo.fullName}/pulls?state=all&per_page=100&page=${page}&sort=updated&direction=desc`);
      all.push(...batch);
      if (batch.length < 100) break;
    }
    // Thread branches are `conductor/<sanitized thread key>`; map them back
    // to root tasks in this workspace so synced PRs link to their thread.
    const roots = this.deps.store.db.prepare('SELECT id FROM tasks WHERE workspace_id = ? AND (thread_id IS NULL OR thread_id = id)')
      .all(workspaceId) as { id: string }[];
    const threadByBranch = new Map(roots.map((row) => [worktreeBranch(row.id), row.id]));
    const knownThreads = new Map(this.listPrs(workspaceId).map((pr) => [pr.number, pr.threadKey]));
    const now = new Date().toISOString();
    for (const pr of all) {
      const branch = pr.head?.ref ?? '';
      const threadKey = knownThreads.get(pr.number) ?? threadByBranch.get(branch) ?? '';
      const createdAt = pr.created_at ?? now;
      const updatedAt = pr.updated_at ?? pr.created_at ?? now;
      const state = pullRequestState(pr);
      const existing = this.deps.store.db.prepare('SELECT * FROM github_pull_requests WHERE workspace_id = ? AND number = ?')
        .get(workspaceId, pr.number) as PrRow | undefined;
      if (existing !== undefined) {
        this.deps.store.db.prepare('UPDATE github_pull_requests SET url = ?, title = ?, branch = ?, state = ?, thread_key = CASE WHEN thread_key = \'\' THEN ? ELSE thread_key END, root_task_id = CASE WHEN root_task_id = \'\' THEN ? ELSE root_task_id END, updated_at = ? WHERE id = ?')
          .run(pr.html_url, pr.title, branch, state, threadKey, threadKey, updatedAt, existing.id);
      } else {
        this.deps.store.db.prepare(
          'INSERT INTO github_pull_requests (id, workspace_id, thread_key, root_task_id, number, url, title, branch, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(randomUUID(), workspaceId, threadKey, threadKey, pr.number, pr.html_url, pr.title, branch, state, createdAt, updatedAt);
      }
      if (threadKey !== '') {
        this.deps.store.db.prepare('UPDATE tasks SET pr_number = ?, pr_url = ?, pr_state = ? WHERE id = ?')
          .run(pr.number, pr.html_url, state, threadKey);
        const root = this.deps.getTask(threadKey);
        if (root !== undefined) this.deps.onTaskUpdated?.(root);
      }
    }
    return this.listPrs(workspaceId);
  }

  // -- PR reader --------------------------------------------------------------

  /** Keep the local record (and linked thread mirror) in step with GitHub. */
  private syncLocalPr(workspaceId: string, number: number, patch: { title: string; url: string; branch: string; state: PullRequestState }): void {
    const now = new Date().toISOString();
    this.deps.store.db.prepare('UPDATE github_pull_requests SET url = ?, title = ?, branch = ?, state = ?, updated_at = ? WHERE workspace_id = ? AND number = ?')
      .run(patch.url, patch.title, patch.branch, patch.state, now, workspaceId, number);
    const row = this.deps.store.db.prepare('SELECT thread_key FROM github_pull_requests WHERE workspace_id = ? AND number = ?')
      .get(workspaceId, number) as { thread_key: string } | undefined;
    if (row !== undefined && row.thread_key !== '') {
      this.deps.store.db.prepare('UPDATE tasks SET pr_number = ?, pr_url = ?, pr_state = ? WHERE id = ?')
        .run(number, patch.url, patch.state, row.thread_key);
      const root = this.deps.getTask(row.thread_key);
      if (root !== undefined) this.deps.onTaskUpdated?.(root);
    }
  }

  async getPr(workspaceId: string, number: number): Promise<PullRequestBundle> {
    const { repo, token } = await this.requireConnection(workspaceId);
    const base = `/repos/${repo.fullName}/pulls/${number}`;
    interface ApiUser { login?: string }
    interface ApiPr {
      number: number; html_url: string; title: string; body?: string | null; state: string;
      merged_at?: string | null; closed_at?: string | null; draft?: boolean;
      mergeable?: boolean | null; mergeable_state?: string;
      additions?: number; deletions?: number; changed_files?: number; commits?: number;
      created_at: string; updated_at: string; user?: ApiUser; merged_by?: ApiUser | null;
      head?: { ref?: string; sha?: string }; base?: { ref?: string };
      labels?: { name?: string }[]; requested_reviewers?: ApiUser[]; assignees?: ApiUser[];
    }
    const pr = await this.api<ApiPr>(token, base);
    const state = pullRequestState(pr);
    const branch = pr.head?.ref ?? '';
    this.syncLocalPr(workspaceId, number, { title: pr.title, url: pr.html_url, branch, state });
    const local = this.listPrs(workspaceId).find((item) => item.number === number);
    const [files, commits, comments, reviews] = await Promise.all([
      this.api<{ filename: string; previous_filename?: string; status: string; additions: number; deletions: number; changes: number; patch?: string }[]>(token, `${base}/files?per_page=100`).catch(() => []),
      this.api<{ sha: string; html_url: string; commit?: { message?: string; author?: { name?: string; date?: string } } }[]>(token, `${base}/commits?per_page=100`).catch(() => []),
      this.api<{ id: number; html_url: string; body?: string | null; created_at: string; user?: ApiUser }[]>(token, `/repos/${repo.fullName}/issues/${number}/comments?per_page=100`).catch(() => []),
      this.api<{ id: number; html_url: string; body?: string | null; submitted_at?: string; state?: string; user?: ApiUser }[]>(token, `${base}/reviews?per_page=100`).catch(() => []),
    ]);
    let checks: PullRequestBundle['checks'] = [];
    const headSha = pr.head?.sha;
    if (headSha !== undefined && headSha !== '') {
      interface ApiRun { id?: number; name: string; status: string; conclusion: string | null; html_url?: string; app?: { slug?: string } | null }
      const runs = await this.api<{ check_runs?: ApiRun[] }>(
        token, `/repos/${repo.fullName}/commits/${headSha}/check-runs?per_page=100`,
      ).catch(() => ({ check_runs: [] as ApiRun[] }));
      checks = (runs.check_runs ?? []).map((run) => ({
        name: run.name, status: run.status, conclusion: run.conclusion,
        ...(run.html_url !== undefined ? { url: run.html_url } : {}),
        ...(typeof run.id === 'number' ? { id: run.id } : {}),
        ...(typeof run.app?.slug === 'string' ? { app: run.app.slug } : {}),
      }));
    }
    const login = (user: ApiUser | undefined | null): string => user?.login ?? 'unknown';
    const bundleComments: PullRequestBundle['comments'] = [
      ...comments.map((c) => ({ id: c.id, author: login(c.user), body: c.body ?? '', createdAt: c.created_at, url: c.html_url, kind: 'comment' as const })),
      ...reviews.filter((r) => (r.body ?? '') !== '' || r.state !== 'COMMENTED').map((r) => ({
        id: r.id, author: login(r.user), body: r.body ?? '', createdAt: r.submitted_at ?? pr.created_at, url: r.html_url,
        kind: 'review' as const, ...(r.state !== undefined ? { reviewState: r.state } : {}),
      })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      detail: {
        id: local?.id ?? `github:${repo.fullName}#${number}`, workspaceId,
        threadKey: local?.threadKey ?? '', threadTitle: local?.threadTitle ?? pr.title,
        number, url: pr.html_url, title: pr.title, branch, state,
        createdAt: pr.created_at, updatedAt: pr.updated_at,
        body: pr.body ?? '', author: login(pr.user), repoFullName: repo.fullName,
        baseBranch: pr.base?.ref ?? '', headBranch: branch, headSha: headSha ?? '',
        draft: pr.draft === true, mergeable: pr.mergeable ?? null,
        ...(pr.mergeable_state !== undefined ? { mergeableState: pr.mergeable_state } : {}),
        additions: pr.additions ?? 0, deletions: pr.deletions ?? 0,
        changedFiles: pr.changed_files ?? files.length, commits: pr.commits ?? commits.length,
        labels: (pr.labels ?? []).map((l) => l.name).filter((n): n is string => typeof n === 'string'),
        reviewers: (pr.requested_reviewers ?? []).map(login),
        assignees: (pr.assignees ?? []).map(login),
        ...(pr.merged_by ? { mergedBy: login(pr.merged_by) } : {}),
        ...(pr.merged_at ? { mergedAt: pr.merged_at } : {}),
        ...(pr.closed_at ? { closedAt: pr.closed_at } : {}),
      },
      files: files.map((f) => ({
        filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, changes: f.changes,
        ...(f.previous_filename !== undefined ? { previousFilename: f.previous_filename } : {}),
        ...(f.patch !== undefined ? { patch: f.patch } : {}),
      })),
      commits: commits.map((c) => ({
        sha: c.sha, message: (c.commit?.message ?? '').split('\n')[0] ?? '', author: c.commit?.author?.name ?? 'unknown',
        date: c.commit?.author?.date ?? '', url: c.html_url,
      })),
      comments: bundleComments,
      checks,
    };
  }

  async mergePr(workspaceId: string, number: number, method: PrMergeMethod, commitTitle?: string): Promise<PullRequestBundle> {
    const { repo, token } = await this.requireConnection(workspaceId);
    const result = await this.api<{ merged: boolean; message?: string }>(token, `/repos/${repo.fullName}/pulls/${number}/merge`, {
      method: 'PUT',
      body: JSON.stringify({ merge_method: method, ...(commitTitle !== undefined && commitTitle !== '' ? { commit_title: commitTitle } : {}) }),
    });
    if (!result.merged) throw new Error(result.message ?? 'GitHub did not merge this pull request');
    return this.getPr(workspaceId, number);
  }

  async commentPr(workspaceId: string, number: number, body: string): Promise<PullRequestBundle> {
    const { repo, token } = await this.requireConnection(workspaceId);
    await this.api(token, `/repos/${repo.fullName}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
    return this.getPr(workspaceId, number);
  }

  async reviewPr(workspaceId: string, number: number, event: PrReviewEvent, body?: string): Promise<PullRequestBundle> {
    const { repo, token } = await this.requireConnection(workspaceId);
    if (event === 'REQUEST_CHANGES' && (body === undefined || body === '')) throw new Error('Describe what needs to change before requesting changes');
    await this.api(token, `/repos/${repo.fullName}/pulls/${number}/reviews`, {
      method: 'POST', body: JSON.stringify({ event, ...(body !== undefined && body !== '' ? { body } : {}) }),
    });
    return this.getPr(workspaceId, number);
  }

  async setPrState(workspaceId: string, number: number, state: 'open' | 'closed'): Promise<PullRequestBundle> {
    const { repo, token } = await this.requireConnection(workspaceId);
    await this.api(token, `/repos/${repo.fullName}/pulls/${number}`, { method: 'PATCH', body: JSON.stringify({ state }) });
    return this.getPr(workspaceId, number);
  }

  // -- PR monitoring, inline reviews, CI, Work on PR ---------------------------

  /** The fields a PR watch compares; errors propagate so the watcher backs off. */
  async prSnapshot(workspaceId: string, number: number): Promise<{ snapshot: PrSnapshot; url: string; title: string }> {
    const { repo, token } = await this.requireConnection(workspaceId);
    const base = `/repos/${repo.fullName}/pulls/${number}`;
    const pr = await this.api<SnapshotInput['pr'] & { html_url: string; title: string; head?: { ref?: string; sha?: string } }>(token, base);
    const headSha = pr.head?.sha ?? '';
    const [reviews, runs] = await Promise.all([
      this.api<SnapshotInput['reviews']>(token, `${base}/reviews?per_page=100`),
      headSha !== ''
        ? this.api<{ check_runs?: SnapshotInput['checkRuns'] }>(token, `/repos/${repo.fullName}/commits/${headSha}/check-runs?per_page=100`)
        : Promise.resolve({ check_runs: [] }),
    ]);
    const snapshot = buildPrSnapshot({ pr, reviews: reviews ?? [], checkRuns: runs?.check_runs ?? [] });
    this.syncLocalPr(workspaceId, number, { title: pr.title, url: pr.html_url, branch: pr.head?.ref ?? '', state: snapshot.state });
    return { snapshot, url: pr.html_url, title: pr.title };
  }

  /** Post line comments as one review on the PR's current head. */
  async submitReviewComments(workspaceId: string, number: number, comments: PrLineComment[], body?: string, event: PrReviewEvent = 'COMMENT'): Promise<PullRequestBundle> {
    if (comments.length === 0) throw new Error('Add at least one line comment');
    const { repo, token } = await this.requireConnection(workspaceId);
    const base = `/repos/${repo.fullName}/pulls/${number}`;
    const pr = await this.api<{ head?: { sha?: string } }>(token, base);
    await this.api(token, `${base}/reviews`, {
      method: 'POST',
      body: JSON.stringify({
        ...(pr.head?.sha ? { commit_id: pr.head.sha } : {}),
        event,
        ...(body !== undefined && body !== '' ? { body } : {}),
        comments: comments.map(({ path, line, side, body: text }) => ({ path, line, side, body: text })),
      }),
    });
    return this.getPr(workspaceId, number);
  }

  async requestReviewers(workspaceId: string, number: number, reviewers: string[]): Promise<PullRequestBundle> {
    const unique = [...new Set(reviewers.map((login) => login.trim()).filter((login) => login !== ''))];
    if (unique.length === 0) throw new Error('Name at least one reviewer');
    const { repo, token } = await this.requireConnection(workspaceId);
    await this.api(token, `/repos/${repo.fullName}/pulls/${number}/requested_reviewers`, { method: 'POST', body: JSON.stringify({ reviewers: unique }) });
    return this.getPr(workspaceId, number);
  }

  private async checkRun(token: string, repo: GitHubRepoRef, checkRunId: number): Promise<{ id: number; name: string; html_url?: string; app?: { slug?: string } | null }> {
    return this.api(token, `/repos/${repo.fullName}/check-runs/${checkRunId}`);
  }

  /** Tail of a GitHub Actions job log (a check run of Actions is its job). */
  async checkLogs(workspaceId: string, checkRunId: number, maxLines = 200): Promise<CheckLog> {
    const { repo, token } = await this.requireConnection(workspaceId);
    const run = await this.checkRun(token, repo, checkRunId);
    if (run.app?.slug !== 'github-actions') throw new Error(`"${run.name}" is not a GitHub Actions job, so its log can only be read on GitHub.`);
    // The logs endpoint redirects to short-lived blob storage. Follow it by
    // hand so the GitHub token is never sent to another host.
    const response = await this.fetchFn(`${API}/repos/${repo.fullName}/actions/jobs/${checkRunId}/logs`, {
      redirect: 'manual',
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
    });
    let text: string;
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location !== null) {
      const target = new URL(location);
      if (target.protocol !== 'https:') throw new Error('GitHub returned an insecure log location');
      const blob = await this.fetchFn(target.toString());
      if (!blob.ok) throw new Error(`Could not download the job log (${blob.status})`);
      text = await blob.text();
    } else if (response.ok) {
      text = await response.text();
    } else {
      throw new Error(response.status === 404 || response.status === 410
        ? 'The log for this job is no longer available (expired, or the job has not run yet).'
        : `GitHub API ${response.status}: could not read the job log`);
    }
    const tail = tailLog(text.replaceAll(token, '***'), maxLines);
    return { checkRunId, name: run.name, ...(run.html_url !== undefined ? { url: run.html_url } : {}), ...tail };
  }

  /** Re-run an Actions job, or ask the reporting app to re-run any other check. */
  async rerunCheck(workspaceId: string, checkRunId: number): Promise<void> {
    const { repo, token } = await this.requireConnection(workspaceId);
    const run = await this.checkRun(token, repo, checkRunId);
    if (run.app?.slug === 'github-actions') {
      await this.api(token, `/repos/${repo.fullName}/actions/jobs/${checkRunId}/rerun`, { method: 'POST' });
    } else {
      await this.api(token, `/repos/${repo.fullName}/check-runs/${checkRunId}/rerequest`, { method: 'POST' });
    }
  }

  /**
   * Fetch the PR head (`pull/N/head`) into the project's repository, start a
   * new Work thread whose worktree is created at that commit, and link the
   * thread to the PR.
   */
  async workOnPr(workspaceId: string, number: number): Promise<Task> {
    const startThread = this.deps.startThread;
    if (startThread === undefined) throw new Error('Work threads cannot be started here.');
    const { rootPath, repo, token } = await this.requireConnection(workspaceId);
    const pr = await this.api<{
      number: number; html_url: string; title: string; body?: string | null; state: string; merged_at?: string | null;
      head?: { ref?: string; sha?: string }; base?: { ref?: string };
    }>(token, `/repos/${repo.fullName}/pulls/${number}`);
    const clean = (text: string): string => text.replaceAll(token, '***');
    const authRemote = `https://x-access-token:${token}@github.com/${repo.fullName}.git`;
    const ref = `refs/conductor/pr/${number}`;
    // A local ref keeps the commit reachable until the worktree checks it out.
    const fetched = await git(rootPath, ['fetch', '--no-tags', authRemote, `+refs/pull/${number}/head:${ref}`]);
    if (fetched.code !== 0) throw new Error(clean(fetched.stderr.trim() || `Could not fetch pull request #${number}`));
    const resolved = await git(rootPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    const startCommit = resolved.stdout.trim();
    if (resolved.code !== 0 || !/^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(startCommit)) throw new Error(`Could not resolve the head of pull request #${number}`);
    const head = pr.head?.ref ?? '';
    const description = (pr.body ?? '').trim();
    const objective = [
      `Work on pull request #${pr.number} "${pr.title}" (${pr.html_url}).`,
      `This thread's worktree is checked out at the PR head ${startCommit.slice(0, 12)}${head !== '' ? ` (branch ${head})` : ''}${pr.base?.ref ? `, targeting ${pr.base.ref}` : ''}.`,
      'Read the change, then address outstanding review feedback and failing checks. Commit your changes in this worktree.',
      ...(description !== '' ? ['', 'PR description:', description.length > 4_000 ? `${description.slice(0, 4_000)}… (truncated)` : description] : []),
    ].join('\n');
    const task = await startThread({ workspaceId, objective, startCommit });
    const threadKey = task.threadId ?? task.id;
    this.savePr(workspaceId, threadKey, { number: pr.number, url: pr.html_url, title: pr.title, branch: head, state: pullRequestState(pr) });
    return this.deps.getTask(threadKey) ?? task;
  }

  /** Open a PR URL in the browser; only URLs Conductor itself persisted. */
  async openPr(url: string): Promise<void> {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') throw new Error('Only github.com pull request links can be opened');
    const known = this.deps.store.db.prepare(
      'SELECT id FROM github_pull_requests WHERE url = ? UNION SELECT id FROM tasks WHERE pr_url = ? LIMIT 1',
    ).get(url, url) as { id: string } | undefined;
    if (known === undefined) throw new Error('Unknown pull request link');
    await this.deps.openExternal(url);
  }

  // -- publish, multi-repository PRs, stacked PRs -----------------------------

  /** The project's token, else a global one (global preference `github.secretId`). */
  private async anyToken(workspaceId: string): Promise<string | undefined> {
    const own = await this.token(workspaceId);
    if (own !== undefined) return own;
    const row = this.deps.store.db.prepare("SELECT value_json FROM preferences WHERE scope = 'global' AND workspace_id = '' AND key = 'github.secretId'")
      .get() as { value_json: string } | undefined;
    if (row === undefined) return undefined;
    try {
      const id: unknown = JSON.parse(row.value_json);
      return typeof id === 'string' ? await this.deps.resolveSecret(id) : undefined;
    } catch { return undefined; }
  }

  /** The project folder, or one named repository of a multi-repository project. */
  private repositoryPath(workspaceId: string, name?: string): string {
    const workspace = this.deps.workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error('Project not found');
    if (name === undefined) return workspace.rootPath;
    const repo = projectRepositories(this.deps.store, workspaceId).find((r) => r.name === name);
    if (repo === undefined) throw new Error(`${name} is not a repository of this project`);
    return repo.path;
  }

  /**
   * Create a GitHub repository owned by the token's user, add it as a remote
   * (default `origin`) and push the current branch with upstream. Refuses
   * when the remote name is already taken, before anything is created.
   */
  async publish(workspaceId: string, input: { name: string; private: boolean; description?: string; remote?: string; repo?: string }): Promise<PublishResult> {
    const path = this.repositoryPath(workspaceId, input.repo);
    const remote = input.remote ?? 'origin';
    const top = await git(path, ['rev-parse', '--show-toplevel']);
    if (top.code !== 0) throw new Error('This folder is not a Git repository. Initialize Git first.');
    const remotes = (await git(path, ['remote'])).stdout.split('\n').map((r) => r.trim()).filter(Boolean);
    if (remotes.includes(remote)) throw new Error(`This repository already has a remote named "${remote}". Choose a different remote name to publish.`);
    if ((await git(path, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code !== 0) throw new Error('Commit something before publishing.');
    const branch = (await git(path, ['branch', '--show-current'])).stdout.trim();
    if (branch === '') throw new Error('Check out a branch before publishing.');
    const token = await this.anyToken(workspaceId);
    if (token === undefined) throw new Error('GitHub is not connected for this project. Connect it in Settings → GitHub.');
    const created = await this.api<{ full_name: string; html_url: string }>(token, '/user/repos', {
      method: 'POST',
      body: JSON.stringify({ name: input.name, private: input.private, ...(input.description ? { description: input.description } : {}) }),
    });
    const repo = parseGitHubRemote(`https://github.com/${created.full_name}`);
    if (repo === null) throw new Error('GitHub returned an unexpected repository name');
    const added = await git(path, ['remote', 'add', remote, `https://github.com/${repo.fullName}.git`]);
    if (added.code !== 0) throw new Error(`Created ${repo.fullName}, but could not add the remote: ${added.stderr.trim()}`);
    const push = await gitWithToken(path, ['push', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`], token);
    if (push.code !== 0) throw new Error(`Created ${repo.fullName}, but the push failed: ${push.stderr.trim() || 'git push failed'}`);
    return { repo, url: created.html_url, remote, branch, output: push.stderr.trim() };
  }

  threadPrs(workspaceId: string, threadKey: string): ThreadPrLink[] {
    const rows = this.deps.store.db.prepare('SELECT * FROM github_thread_prs WHERE workspace_id = ? AND thread_key = ? ORDER BY repo_name, number')
      .all(workspaceId, threadKey) as ThreadPrRow[];
    return rows.map((r) => ({
      workspaceId: r.workspace_id, threadKey: r.thread_key, repoName: r.repo_name, repoFullName: r.repo_full_name,
      number: r.number, url: r.url, title: r.title, branch: r.branch, state: r.state as PullRequestState,
    }));
  }

  private saveThreadPr(link: ThreadPrLink): PullRequestRecord {
    const now = new Date().toISOString();
    this.deps.store.db.prepare(`INSERT INTO github_thread_prs (id, workspace_id, thread_key, repo_name, repo_full_name, number, url, title, branch, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (workspace_id, repo_full_name, number) DO UPDATE SET thread_key = excluded.thread_key, repo_name = excluded.repo_name,
        url = excluded.url, title = excluded.title, branch = excluded.branch, state = excluded.state, updated_at = excluded.updated_at`)
      .run(randomUUID(), link.workspaceId, link.threadKey, link.repoName, link.repoFullName, link.number, link.url, link.title, link.branch, link.state, now, now);
    // The thread's single PR mirror shows the latest one.
    this.deps.store.db.prepare('UPDATE tasks SET pr_number = ?, pr_url = ?, pr_state = ? WHERE id = ?').run(link.number, link.url, link.state, link.threadKey);
    const root = this.deps.getTask(link.threadKey);
    if (root !== undefined) this.deps.onTaskUpdated?.(root);
    return {
      id: `github:${link.repoFullName}#${link.number}`, workspaceId: link.workspaceId, threadKey: link.threadKey,
      number: link.number, url: link.url, title: link.title, branch: link.branch, state: link.state,
      threadTitle: root !== undefined ? (root.title ?? firstLine(root.objective, 80)) : link.title, createdAt: now, updatedAt: now,
    };
  }

  /**
   * Open a PR from one repository of a multi-repository thread: commit what
   * the agent left in that repository's worktree, push the thread branch and
   * open the PR against the repository's default branch.
   */
  async createRepoPr(workspaceId: string, threadKey: string, repoName: string): Promise<CreatePrResult> {
    const root = this.deps.getTask(threadKey);
    const workspace = this.deps.workspaces.get(workspaceId);
    if (root === undefined || workspace === undefined || root.workspaceId !== workspaceId) throw new Error('Thread not found in this project');
    const entry = projectRepositories(this.deps.store, workspaceId).find((r) => r.name === repoName);
    if (entry === undefined) throw new Error(`${repoName} is not a repository of this project`);
    const worktree = threadRepoPath(workspace.rootPath, threadKey, entry);
    if (!existsSync(worktree)) throw new Error(`This thread has no worktree for ${repoName} yet.`);
    const branch = await registeredBranch(entry.path, worktree);
    if (branch === 'HEAD' || branch === '') throw new Error('Select a branch before opening a PR.');
    const repo = await this.repoFor(entry.path);
    if (repo === null) throw new Error(`${repoName} has no GitHub \`origin\` remote, so no pull request can be opened.`);
    const token = await this.anyToken(workspaceId);
    if (token === undefined) throw new Error('GitHub is not connected for this project. Connect it in Settings → GitHub.');
    const remoteUrl = `https://github.com/${repo.fullName}.git`;
    const base = (await this.api<{ default_branch: string }>(token, `/repos/${repo.fullName}`)).default_branch;
    if (branch === base) throw new Error('Create a separate branch before opening a PR against ' + base);
    const title = root.title ?? firstLine(root.objective);
    const dirty = await git(worktree, ['status', '--porcelain']);
    if (dirty.code !== 0) throw new Error(dirty.stderr.trim() || 'Could not inspect the thread worktree');
    if (dirty.stdout.trim() !== '') {
      const add = await git(worktree, ['add', '-A']);
      if (add.code !== 0) throw new Error(add.stderr.trim() || 'git add failed');
      const commit = await git(worktree, ['-c', 'user.name=Conductor', '-c', 'user.email=conductor@localhost', 'commit', '-m', title]);
      if (commit.code !== 0) throw new Error(commit.stderr.trim() || 'git commit failed');
    }
    const fetched = await gitWithToken(worktree, ['fetch', remoteUrl, base], token);
    if (fetched.code !== 0) throw new Error(fetched.stderr.trim() || `Could not fetch ${base} from GitHub`);
    const ahead = await git(worktree, ['rev-list', '--count', 'FETCH_HEAD..HEAD']);
    if (ahead.code === 0 && Number(ahead.stdout.trim()) === 0) {
      const existing = this.threadPrs(workspaceId, threadKey).find((pr) => pr.repoName === repoName);
      if (existing !== undefined) return { status: 'existing', pr: this.saveThreadPr(existing) };
      return { status: 'no-changes', branch };
    }
    const lines = (result: { stdout: string } | null): string[] => (result?.stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    const [log, nameOnly, stat, diff] = await Promise.all([
      git(worktree, ['log', '--reverse', '--format=%s', 'FETCH_HEAD..HEAD']).catch(() => null),
      git(worktree, ['diff', '--name-only', 'FETCH_HEAD..HEAD']).catch(() => null),
      git(worktree, ['diff', '--stat', 'FETCH_HEAD..HEAD']).catch(() => null),
      git(worktree, ['diff', 'FETCH_HEAD..HEAD']).catch(() => null),
    ]);
    const body = await resolvePrDescription({
      title, objectives: [root.objective], branch, base,
      commits: lines(log), changedFiles: lines(nameOnly), diffStat: stat?.stdout.trim() ?? '', diff: diff?.stdout ?? '',
    }, this.deps.generatePrDescription);
    const push = await gitWithToken(worktree, ['push', remoteUrl, `HEAD:refs/heads/${branch}`], token);
    if (push.code !== 0) throw new Error(push.stderr.trim() || 'git push failed');
    type ApiPr = { number: number; html_url: string; title: string; state: string; merged_at?: string | null };
    let created: ApiPr;
    try {
      created = await this.api<ApiPr>(token, `/repos/${repo.fullName}/pulls`, { method: 'POST', body: JSON.stringify({ title, head: branch, base, body }) });
    } catch (error) {
      const list = await this.api<ApiPr[]>(token, `/repos/${repo.fullName}/pulls?state=all&head=${encodeURIComponent(`${repo.owner}:${branch}`)}`).catch(() => []);
      if (list[0] === undefined) throw error;
      created = list[0];
    }
    const pr = this.saveThreadPr({
      workspaceId, threadKey, repoName, repoFullName: repo.fullName, number: created.number, url: created.html_url,
      title: created.title, branch, state: pullRequestState(created),
    });
    return { status: 'created', pr };
  }

  private async openStackPrs(workspaceId: string): Promise<PrStackLayer[]> {
    const { repo, token } = await this.requireConnection(workspaceId);
    interface ApiPr { number: number; html_url: string; title: string; head?: { ref?: string; sha?: string }; base?: { ref?: string } }
    const all: PrStackLayer[] = [];
    for (let page = 1; page <= 3; page += 1) {
      const batch = await this.api<ApiPr[]>(token, `/repos/${repo.fullName}/pulls?state=open&per_page=100&page=${page}`);
      all.push(...batch.map((pr) => ({ number: pr.number, title: pr.title, url: pr.html_url, head: pr.head?.ref ?? '', base: pr.base?.ref ?? '', headSha: pr.head?.sha ?? '' })));
      if (batch.length < 100) break;
    }
    return all.filter((pr) => pr.head !== '' && pr.base !== '');
  }

  /** Stacks among the project's open PRs (bottom layer first). */
  async stacks(workspaceId: string): Promise<PrStackView[]> {
    return detectStacks(await this.openStackPrs(workspaceId));
  }

  /** The current layers for `numbers`, which must be consecutive layers of one stack from its bottom. */
  private async stackLayers(workspaceId: string, numbers: readonly number[]): Promise<PrStackLayer[]> {
    const stack = (await this.stacks(workspaceId)).find((s) => numbers.every((n, i) => s.layers[i]?.number === n));
    if (stack === undefined) throw new Error('Those pull requests are no longer a stack. Refresh and try again.');
    return stack.layers.slice(0, numbers.length);
  }

  /**
   * Merge a stack bottom-up. After each merge the next layer is retargeted
   * to the merged layer's base (`PATCH pulls/{n}`) and merged in turn.
   * Stops at the first failure and reports what happened.
   */
  async mergeStack(workspaceId: string, numbers: readonly number[], method: PrMergeMethod): Promise<StackMergeReport> {
    const { repo, token } = await this.requireConnection(workspaceId);
    const layers = await this.stackLayers(workspaceId, numbers);
    const report: StackMergeReport = { merged: [], retargeted: [] };
    const base = layers[0]!.base;
    const delay = this.deps.stackRetryDelayMs ?? 3_000;
    for (const [index, layer] of layers.entries()) {
      try {
        if (index > 0) {
          await this.api(token, `/repos/${repo.fullName}/pulls/${layer.number}`, { method: 'PATCH', body: JSON.stringify({ base }) });
          report.retargeted.push({ number: layer.number, base });
        }
        // GitHub recomputes mergeability after a retarget; retry briefly while it does.
        for (let attempt = 1; ; attempt += 1) {
          try {
            const result = await this.api<{ merged: boolean; message?: string }>(token, `/repos/${repo.fullName}/pulls/${layer.number}/merge`, {
              method: 'PUT', body: JSON.stringify({ merge_method: method, ...(layer.headSha ? { sha: layer.headSha } : {}) }),
            });
            if (!result.merged) throw new Error(result.message ?? 'GitHub did not merge this pull request');
            break;
          } catch (error) {
            if (index === 0 || attempt >= 3 || !/GitHub API (405|409)/.test(String(error))) throw error;
            await new Promise((resolve) => { setTimeout(resolve, delay * attempt); });
          }
        }
        report.merged.push(layer.number);
      } catch (error) {
        report.failed = { number: layer.number, error: error instanceof Error ? error.message : String(error) };
        break;
      }
    }
    await this.refreshPrs(workspaceId).catch(() => undefined);
    return report;
  }

  /**
   * Rebase each layer's local worktree onto its updated parent (the bottom
   * onto the freshly fetched base branch) and force-push with lease, the
   * lease pinned to the head GitHub reported. Never a plain --force. Stops
   * at the first layer that has no clean local worktree or fails to rebase
   * (the rebase is aborted).
   */
  async rebaseStack(workspaceId: string, numbers: readonly number[]): Promise<StackRebaseReport> {
    const { rootPath, repo, token } = await this.requireConnection(workspaceId);
    const layers = await this.stackLayers(workspaceId, numbers);
    const url = `https://github.com/${repo.fullName}.git`;
    const report: StackRebaseReport = { rebased: [] };
    const refs = [`refs/conductor/stack/base`, ...layers.map((l) => `refs/conductor/stack/${l.number}`)];
    try {
      const fetched = await gitWithToken(rootPath, ['fetch', '--no-tags', url, `+refs/heads/${layers[0]!.base}:${refs[0]!}`,
        ...layers.map((l, i) => `+refs/heads/${l.head}:${refs[i + 1]!}`)], token);
      if (fetched.code !== 0) throw Object.assign(new Error(fetched.stderr.trim() || 'Could not fetch the stack from GitHub'), { layer: layers[0]!.number });
      const trees = await checkouts(rootPath);
      for (const [index, layer] of layers.entries()) {
        const fail = (error: string): StackRebaseReport => ({ ...report, failed: { number: layer.number, error } });
        const tree = trees.find((t) => t.branch === layer.head);
        if (tree === undefined) return fail(`No local worktree has ${layer.head} checked out.`);
        const dirty = await git(tree.path, ['status', '--porcelain', '--untracked-files=no']);
        if (dirty.code !== 0 || dirty.stdout.trim() !== '') return fail(`${layer.head} has uncommitted changes in ${tree.path}.`);
        const identity = (await git(tree.path, ['config', 'user.email'])).code === 0 ? [] : ['-c', 'user.name=Conductor', '-c', 'user.email=conductor@localhost'];
        // The parent's old commits (as GitHub had them) are cut off; only this layer's own commits move.
        const rebase = index === 0
          ? await git(tree.path, [...identity, 'rebase', refs[0]!])
          : await git(tree.path, [...identity, 'rebase', '--onto', `refs/heads/${layers[index - 1]!.head}`, layers[index - 1]!.headSha || refs[index]!]);
        if (rebase.code !== 0) {
          await git(tree.path, ['rebase', '--abort']).catch(() => undefined);
          return fail(`Rebase of ${layer.head} stopped with conflicts and was aborted: ${(rebase.stderr || rebase.stdout).trim().split('\n').slice(-3).join(' ')}`);
        }
        const lease = layer.headSha ? `--force-with-lease=refs/heads/${layer.head}:${layer.headSha}` : `--force-with-lease=refs/heads/${layer.head}`;
        const push = await gitWithToken(tree.path, ['push', lease, url, `HEAD:refs/heads/${layer.head}`], token);
        if (push.code !== 0) return fail(push.stderr.trim() || 'git push --force-with-lease failed');
        report.rebased.push({ number: layer.number, branch: layer.head, path: tree.path });
      }
      return report;
    } catch (error) {
      return { ...report, failed: { number: (error as { layer?: number }).layer ?? layers[0]!.number, error: error instanceof Error ? error.message : String(error) } };
    } finally {
      for (const ref of refs) await git(rootPath, ['update-ref', '-d', ref]).catch(() => undefined);
    }
  }

  // -- issues -----------------------------------------------------------------

  /** The repo and token for reading issues; public repositories work without a token. */
  private async issueAccess(workspaceId: string): Promise<{ repo: GitHubRepoRef; token: string | undefined }> {
    const workspace = this.deps.workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error('Project not found');
    const repo = await this.repoFor(workspace.rootPath);
    if (repo === null) throw new Error('This project has no GitHub `origin` remote, so it has no issues to show.');
    return { repo, token: await this.token(workspaceId) };
  }

  private issueThreads(workspaceId: string): Map<number, string[]> {
    const rows = this.deps.store.db.prepare(
      `SELECT l.number, l.thread_key FROM github_issue_threads l
        WHERE l.workspace_id = ? AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = l.thread_key)
        ORDER BY l.created_at DESC`,
    ).all(workspaceId) as { number: number; thread_key: string }[];
    const byIssue = new Map<number, string[]>();
    for (const row of rows) byIssue.set(row.number, [...(byIssue.get(row.number) ?? []), row.thread_key]);
    return byIssue;
  }

  async listIssues(workspaceId: string, state: 'open' | 'closed' | 'all'): Promise<IssueList> {
    const workspace = this.deps.workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error('Project not found');
    const repo = await this.repoFor(workspace.rootPath);
    const token = await this.token(workspaceId);
    if (repo === null) return { repo: null, connected: token !== undefined, issues: [] };
    interface ApiIssue {
      number: number; title: string; state: string; html_url: string; comments?: number;
      created_at: string; updated_at: string; user?: { login?: string };
      labels?: ({ name?: string; color?: string } | string)[]; pull_request?: unknown;
    }
    const raw = await this.api<ApiIssue[]>(token, `/repos/${repo.fullName}/issues?state=${state}&sort=updated&direction=desc&per_page=100`);
    const threads = this.issueThreads(workspaceId);
    const issues = raw.filter((issue) => issue.pull_request === undefined).map((issue): IssueRecord => ({
      number: issue.number,
      title: issue.title,
      state: issue.state === 'closed' ? 'closed' : 'open',
      url: issue.html_url,
      author: issue.user?.login ?? 'unknown',
      labels: (issue.labels ?? []).map((label) => typeof label === 'string' ? { name: label, color: '' } : { name: label.name ?? '', color: label.color ?? '' }).filter((label) => label.name !== ''),
      comments: issue.comments ?? 0,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
      threadKeys: threads.get(issue.number) ?? [],
    }));
    return { repo, connected: token !== undefined, issues };
  }

  async issueContext(workspaceId: string, number: number): Promise<IssueContext> {
    const { repo, token } = await this.issueAccess(workspaceId);
    interface ApiUser { login?: string }
    const issue = await this.api<{ number: number; title: string; body?: string | null; html_url: string; state: string; user?: ApiUser; labels?: ({ name?: string } | string)[]; pull_request?: unknown }>(
      token, `/repos/${repo.fullName}/issues/${number}`,
    );
    if (issue.pull_request !== undefined) throw new Error(`#${number} is a pull request, not an issue`);
    const comments = await this.api<{ body?: string | null; created_at: string; user?: ApiUser }[]>(
      token, `/repos/${repo.fullName}/issues/${number}/comments?per_page=100`,
    ).catch(() => []);
    const labels = (issue.labels ?? []).map((label) => typeof label === 'string' ? label : label.name ?? '').filter((name) => name !== '');
    const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}… (truncated)` : text);
    const parts = [
      `# Issue #${issue.number}: ${issue.title}`,
      `${repo.fullName} · ${issue.state} · opened by @${issue.user?.login ?? 'unknown'}${labels.length > 0 ? ` · labels: ${labels.join(', ')}` : ''}\n${issue.html_url}`,
      `## Description\n\n${clip((issue.body ?? '').trim() || '(no description)', 20_000)}`,
      ...(comments.length > 0 ? [`## Comments\n\n${comments.map((c) => `### @${c.user?.login ?? 'unknown'} · ${c.created_at.slice(0, 10)}\n\n${clip((c.body ?? '').trim(), 4_000)}`).join('\n\n')}`] : []),
    ];
    return { number: issue.number, title: issue.title, url: issue.html_url, markdown: `${clip(parts.join('\n\n'), 60_000)}\n` };
  }

  linkIssue(workspaceId: string, number: number, threadKey: string): void {
    const task = this.deps.getTask(threadKey);
    if (task === undefined || task.workspaceId !== workspaceId) throw new Error('That thread is not in this project');
    this.deps.store.db.prepare('INSERT OR IGNORE INTO github_issue_threads (workspace_id, number, thread_key, created_at) VALUES (?, ?, ?, ?)')
      .run(workspaceId, number, task.threadId ?? task.id, new Date().toISOString());
  }

  async openIssue(workspaceId: string, number: number): Promise<void> {
    const { repo } = await this.issueAccess(workspaceId);
    await this.deps.openExternal(`https://github.com/${repo.fullName}/issues/${number}`);
  }

  /** Fire-and-forget hook for task completion; failures stay visible in Settings. */
  async autoPrForCompletedTask(task: Task): Promise<void> {
    if (task.state !== 'COMPLETED') return;
    const workspaceId = task.workspaceId;
    if (this.pref(workspaceId, 'autoPr') !== 'true') return;
    if (this.pref(workspaceId, 'secretId') === undefined) return;
    // Only change requests earn a PR. Questions and explanations about the
    // project complete as tasks too, but a PR for them is never wanted —
    // the user can still create one manually for the thread. The git layer
    // below is the second guard: a change task that produced no diff
    // returns 'no-changes' and opens nothing.
    if (!isChangeRequest(task.objective)) return;
    try {
      await this.createPrForThread(workspaceId, task.threadId ?? task.id);
      this.setPref(workspaceId, 'lastError', undefined);
    } catch (error) {
      this.setPref(workspaceId, 'lastError', error instanceof Error ? error.message : String(error));
      this.setPref(workspaceId, 'lastErrorAt', new Date().toISOString());
    }
  }
}
