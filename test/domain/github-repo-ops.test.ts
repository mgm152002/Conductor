import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { GitHubService } from '@main/domain/github-service';
import { ASKPASS_SCRIPT } from '@main/domain/git-auth';
import { ensureThreadRepositories, syncDetectedRepositories } from '@main/domain/multi-repo';
import type { Task } from '@shared/domain';

let dir: string | undefined;
let store: SqliteStore | undefined;
afterEach(() => { store?.close(); store = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

const TOKEN = 'ghp_secret_token_987';
type Call = { url: string; method: string; body?: unknown };
type Route = (url: string, method: string, body: unknown) => Response | undefined;
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=t@e', ...args], { encoding: 'utf8' }).trim();
}
function commit(cwd: string, file: string, text: string): string {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', file);
  return git(cwd, 'rev-parse', 'HEAD');
}
/** A local bare repository that stands in for a GitHub URL (via `url.<bare>.insteadOf`). */
function fakeGitHub(repo: string, fullName: string): string {
  const bare = join(dir!, 'remotes', fullName.replace('/', '_') + '.git');
  mkdirSync(bare, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(repo, 'config', `url.${bare}.insteadOf`, `https://github.com/${fullName}.git`);
  return bare;
}

async function service(rootPath: string, route: Route) {
  store?.close();
  store = new SqliteStore(':memory:');
  await store.migrate();
  const s = store;
  const workspaces = new WorkspaceService(s);
  const workspace = workspaces.create({ name: 'Project', rootPath });
  const secrets = new Map<string, string>();
  const calls: Call[] = [];
  const getTask = (id: string): Task | undefined => {
    const row = s.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (row === undefined) return undefined;
    return { id: row['id'], workspaceId: row['workspace_id'], objective: row['objective'], state: row['state'], threadId: row['thread_id'], title: 'Thread title' } as unknown as Task;
  };
  const github = new GitHubService({
    store: s, workspaces, getTask, openExternal: async () => undefined, stackRetryDelayMs: 0,
    secrets: { put: async ({ value }: { value: string }) => { secrets.set('sec', value); return { id: 'sec', label: 't', createdAt: '' }; }, delete: async () => undefined } as never,
    resolveSecret: async (id) => secrets.get(id),
    fetchFn: (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
      calls.push({ url, method, ...(body !== undefined ? { body } : {}) });
      if (url.endsWith('/user')) return json({ login: 'octocat' });
      const routed = route(url, method, body);
      if (routed !== undefined) return routed;
      throw new Error(`unexpected fetch ${method} ${url}`);
    }) as typeof fetch,
  });
  await github.connect(workspace.id, TOKEN);
  return { s, workspace, github, calls };
}

function project(name = 'project'): string {
  dir ??= realpathSync(mkdtempSync(join(tmpdir(), 'conductor-ghops-')));
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  commit(path, 'README.md', 'hello\n');
  return path;
}

describe('git credentials', () => {
  it('answers git prompts from the environment, never embedding the token', () => {
    expect(ASKPASS_SCRIPT).not.toContain(TOKEN);
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'conductor-askpass-')));
    const script = join(dir, 'askpass.sh');
    writeFileSync(script, ASKPASS_SCRIPT, { mode: 0o700 });
    const env = { ...process.env, CONDUCTOR_GIT_TOKEN: TOKEN };
    expect(execFileSync(script, ["Username for 'https://github.com': "], { env, encoding: 'utf8' })).toBe('x-access-token\n');
    expect(execFileSync(script, ["Password for 'https://x-access-token@github.com': "], { env, encoding: 'utf8' })).toBe(TOKEN + '\n');
  });
});

describe('publish to GitHub', () => {
  it('creates the repository, adds origin and pushes the branch with upstream', async () => {
    const path = project();
    const bare = fakeGitHub(path, 'octocat/widgets');
    const { workspace, github, calls } = await service(path, (url, method) =>
      url === 'https://api.github.com/user/repos' && method === 'POST' ? json({ full_name: 'octocat/widgets', html_url: 'https://github.com/octocat/widgets' }, 201) : undefined);
    const result = await github.publish(workspace.id, { name: 'widgets', private: true, description: 'Widgets' });
    expect(result).toMatchObject({ url: 'https://github.com/octocat/widgets', remote: 'origin', branch: 'main', repo: { fullName: 'octocat/widgets' } });
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'widgets', private: true, description: 'Widgets' });
    expect(git(path, 'config', '--get', 'remote.origin.url')).toBe('https://github.com/octocat/widgets.git');
    expect(git(path, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');
    expect(execFileSync('git', ['-C', bare, 'rev-parse', 'main'], { encoding: 'utf8' }).trim()).toBe(git(path, 'rev-parse', 'HEAD'));
    expect(readFileSync(join(path, '.git', 'config'), 'utf8')).not.toContain(TOKEN);
  });

  it('refuses when the remote exists, unless another remote name is chosen', async () => {
    const path = project();
    git(path, 'remote', 'add', 'origin', 'https://example.com/other.git');
    fakeGitHub(path, 'octocat/mirror');
    const { workspace, github, calls } = await service(path, (url, method) =>
      url === 'https://api.github.com/user/repos' && method === 'POST' ? json({ full_name: 'octocat/mirror', html_url: 'https://github.com/octocat/mirror' }, 201) : undefined);
    await expect(github.publish(workspace.id, { name: 'mirror', private: false })).rejects.toThrow(/already has a remote named "origin"/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await expect(github.publish(workspace.id, { name: 'mirror', private: false, remote: 'github' })).resolves.toMatchObject({ remote: 'github' });
    expect(git(path, 'config', '--get', 'remote.origin.url')).toBe('https://example.com/other.git');
    expect(git(path, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('github/main');
  });
});

describe('multi-repository pull requests', () => {
  it('opens one PR per repository and links them all to the thread', async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'conductor-ghops-')));
    const root = join(dir, 'suite');
    mkdirSync(root);
    const api = project('suite/api');
    const web = project('suite/web');
    git(api, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
    git(web, 'remote', 'add', 'origin', 'git@github.com:acme/web.git');
    for (const [path, name] of [[api, 'acme/api'], [web, 'acme/web']] as const) {
      const bare = fakeGitHub(path, name);
      execFileSync('git', ['-C', path, 'push', '-q', bare, 'main']);
    }
    let next = 40;
    const opened = new Map<string, unknown>();
    const { s, workspace, github } = await service(root, (url, method) => {
      const m = /^https:\/\/api\.github\.com\/repos\/acme\/(api|web)(\/pulls)?(\?state=all.*)?$/.exec(url);
      if (m && !m[2]) return json({ default_branch: 'main' });
      if (m && m[3]) return json(opened.has(m[1]!) ? [opened.get(m[1]!)] : []);
      if (m && method === 'POST') {
        if (opened.has(m[1]!)) return json({ message: 'A pull request already exists' }, 422);
        next += 1;
        const pr = { number: next, html_url: `https://github.com/acme/${m[1]}/pull/${next}`, title: 'Thread title', state: 'open' };
        opened.set(m[1]!, pr);
        return json(pr, 201);
      }
      return undefined;
    });
    const key = '0b6c7a52-8a5b-4c35-9f61-6f0f7b2f9a11';
    const now = new Date().toISOString();
    s.db.prepare("INSERT INTO tasks (id, workspace_id, objective, state, thread_id, created_at, updated_at) VALUES (?, ?, 'Change both', 'COMPLETED', ?, ?, ?)").run(key, workspace.id, key, now, now);
    const repos = await syncDetectedRepositories(s, workspace.id, root);
    const { path: folder } = await ensureThreadRepositories(root, key, repos);
    writeFileSync(join(folder, 'api', 'api.txt'), 'api change\n');
    writeFileSync(join(folder, 'web', 'web.txt'), 'web change\n');

    const first = await github.createRepoPr(workspace.id, key, 'api');
    expect(first).toMatchObject({ status: 'created', pr: { number: 41, url: 'https://github.com/acme/api/pull/41' } });
    const second = await github.createRepoPr(workspace.id, key, 'web');
    expect(second).toMatchObject({ status: 'created', pr: { number: 42 } });
    expect(github.threadPrs(workspace.id, key).map((l) => [l.repoName, l.repoFullName, l.number, l.branch])).toEqual([
      ['api', 'acme/api', 41, `conductor/${key.slice(0, 32)}`], ['web', 'acme/web', 42, `conductor/${key.slice(0, 32)}`],
    ]);
    expect(s.db.prepare('SELECT pr_number FROM tasks WHERE id = ?').get(key)).toEqual({ pr_number: 42 });
    // The thread branch was pushed to each repository's remote.
    expect(git(join(folder, 'api'), 'ls-remote', 'https://github.com/acme/api.git')).toContain(`refs/heads/conductor/`);
    // A follow-up reuses the repository's open PR.
    writeFileSync(join(folder, 'api', 'api.txt'), 'api change 2\n');
    await expect(github.createRepoPr(workspace.id, key, 'api')).resolves.toMatchObject({ pr: { number: 41 } });
    expect(github.threadPrs(workspace.id, key)).toHaveLength(2);
    await expect(github.createRepoPr(workspace.id, key, 'nope')).rejects.toThrow(/not a repository/);
  });
});

describe('stacked pull requests', () => {
  const API = 'https://api.github.com/repos/acme/widgets';
  const layers = [
    { number: 1, html_url: `https://github.com/acme/widgets/pull/1`, title: 'One', head: { ref: 'one', sha: '1'.repeat(40) }, base: { ref: 'main' } },
    { number: 2, html_url: `https://github.com/acme/widgets/pull/2`, title: 'Two', head: { ref: 'two', sha: '2'.repeat(40) }, base: { ref: 'one' } },
    { number: 3, html_url: `https://github.com/acme/widgets/pull/3`, title: 'Three', head: { ref: 'three', sha: '3'.repeat(40) }, base: { ref: 'two' } },
    { number: 9, html_url: `https://github.com/acme/widgets/pull/9`, title: 'Solo', head: { ref: 'solo', sha: '9'.repeat(40) }, base: { ref: 'main' } },
  ];
  const withOrigin = (): string => { const path = project(); git(path, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git'); return path; };

  it('lists stacks among open PRs', async () => {
    const { workspace, github } = await service(withOrigin(), (url) => url.startsWith(`${API}/pulls?state=open`) ? json(layers) : undefined);
    const stacks = await github.stacks(workspace.id);
    expect(stacks).toHaveLength(1);
    expect(stacks[0]!.layers.map((l) => [l.number, l.head, l.base])).toEqual([[1, 'one', 'main'], [2, 'two', 'one'], [3, 'three', 'two']]);
  });

  it('merges bottom-up, retargeting each next layer to the merged base', async () => {
    const { workspace, github, calls } = await service(withOrigin(), (url, method) => {
      if (url.startsWith(`${API}/pulls?state=open`)) return json(layers);
      if (url.startsWith(`${API}/pulls?state=all`)) return json([]);
      if (/\/pulls\/\d+\/merge$/.test(url) && method === 'PUT') return json({ merged: true });
      if (/\/pulls\/\d+$/.test(url) && method === 'PATCH') return json({});
      return undefined;
    });
    const report = await github.mergeStack(workspace.id, [1, 2, 3], 'squash');
    expect(report).toEqual({ merged: [1, 2, 3], retargeted: [{ number: 2, base: 'main' }, { number: 3, base: 'main' }] });
    const writes = calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url.slice(API.length)} ${JSON.stringify(c.body)}`);
    expect(writes).toEqual([
      `PUT /pulls/1/merge {"merge_method":"squash","sha":"${'1'.repeat(40)}"}`,
      'PATCH /pulls/2 {"base":"main"}',
      `PUT /pulls/2/merge {"merge_method":"squash","sha":"${'2'.repeat(40)}"}`,
      'PATCH /pulls/3 {"base":"main"}',
      `PUT /pulls/3/merge {"merge_method":"squash","sha":"${'3'.repeat(40)}"}`,
    ]);
  });

  it('stops at the first failed merge and reports it', async () => {
    const { workspace, github, calls } = await service(withOrigin(), (url, method) => {
      if (url.startsWith(`${API}/pulls?state=open`)) return json(layers);
      if (url.startsWith(`${API}/pulls?state=all`)) return json([]);
      if (url === `${API}/pulls/1/merge`) return json({ merged: true });
      if (url === `${API}/pulls/2/merge`) return json({ message: 'Pull Request is not mergeable' }, 405);
      if (url === `${API}/pulls/2` && method === 'PATCH') return json({});
      return undefined;
    });
    const report = await github.mergeStack(workspace.id, [1, 2, 3], 'merge');
    expect(report.merged).toEqual([1]);
    expect(report.failed).toEqual({ number: 2, error: 'GitHub API 405: Pull Request is not mergeable' });
    expect(calls.filter((c) => c.url === `${API}/pulls/2/merge`)).toHaveLength(3);
    expect(calls.some((c) => c.url.includes('/pulls/3'))).toBe(false);
    await expect(github.mergeStack(workspace.id, [2, 3], 'merge')).rejects.toThrow(/no longer a stack/);
  });

  it('rebases local layers onto their updated parents and force-pushes with lease', async () => {
    const path = withOrigin();
    const bare = fakeGitHub(path, 'acme/widgets');
    execFileSync('git', ['-C', path, 'push', '-q', bare, 'main']);
    const trees = join(dir!, 'trees');
    git(path, 'worktree', 'add', '-q', '-b', 'one', join(trees, 'one'), 'main');
    const oneSha = commit(join(trees, 'one'), 'one.txt', 'one\n');
    git(path, 'worktree', 'add', '-q', '-b', 'two', join(trees, 'two'), 'one');
    const twoSha = commit(join(trees, 'two'), 'two.txt', 'two\n');
    git(path, 'push', '-q', bare, 'one', 'two');
    // main moves on GitHub.
    const other = join(dir!, 'other');
    execFileSync('git', ['clone', '-q', bare, other]);
    const mainTip = commit(other, 'main.txt', 'main moved\n');
    execFileSync('git', ['-C', other, 'push', '-q', 'origin', 'main']);

    const open = [
      { number: 1, html_url: 'https://github.com/acme/widgets/pull/1', title: 'One', head: { ref: 'one', sha: oneSha }, base: { ref: 'main' } },
      { number: 2, html_url: 'https://github.com/acme/widgets/pull/2', title: 'Two', head: { ref: 'two', sha: twoSha }, base: { ref: 'one' } },
    ];
    const { workspace, github } = await service(path, (url) => url.startsWith(`${API}/pulls?state=open`) ? json(open) : undefined);
    const report = await github.rebaseStack(workspace.id, [1, 2]);
    expect(report.failed).toBeUndefined();
    expect(report.rebased.map((r) => [r.number, r.branch])).toEqual([[1, 'one'], [2, 'two']]);
    const remote = (ref: string) => execFileSync('git', ['-C', bare, 'rev-parse', ref], { encoding: 'utf8' }).trim();
    expect(remote('one^')).toBe(mainTip);
    expect(remote('two^')).toBe(remote('one'));
    expect(execFileSync('git', ['-C', bare, 'rev-list', '--count', 'main..two'], { encoding: 'utf8' }).trim()).toBe('2');
    expect(execFileSync('git', ['-C', bare, 'for-each-ref', 'refs/conductor'], { encoding: 'utf8' }).trim()).toBe('');
    expect(git(path, 'for-each-ref', 'refs/conductor')).toBe('');

    // Someone pushed to `two` after GitHub reported its head: the lease protects it.
    const stale = [open[0]!, { ...open[1]!, head: { ref: 'two', sha: remote('two') } }];
    stale[0] = { ...open[0]!, head: { ref: 'one', sha: remote('one') } };
    execFileSync('git', ['-C', other, 'fetch', '-q', 'origin']);
    execFileSync('git', ['-C', other, 'checkout', '-q', '-b', 'two', 'origin/two']);
    commit(other, 'late.txt', 'late\n');
    execFileSync('git', ['-C', other, 'push', '-q', 'origin', 'two']);
    const late = remote('two');
    commit(join(trees, 'one'), 'one-more.txt', 'more\n');
    const second = await service(path, (url) => url.startsWith(`${API}/pulls?state=open`) ? json(stale) : undefined);
    const blocked = await second.github.rebaseStack(second.workspace.id, [1, 2]);
    expect(blocked.rebased.map((r) => r.number)).toEqual([1]);
    expect(blocked.failed?.number).toBe(2);
    expect(blocked.failed?.error).toMatch(/stale info|rejected/);
    expect(blocked.failed?.error).not.toContain(TOKEN);
    expect(remote('two')).toBe(late);
  });

  it('stops when a layer has no local worktree', async () => {
    const path = withOrigin();
    const bare = fakeGitHub(path, 'acme/widgets');
    git(path, 'branch', 'one');
    git(path, 'branch', 'two');
    execFileSync('git', ['-C', path, 'push', '-q', bare, 'main', 'one', 'two']);
    const sha = git(path, 'rev-parse', 'HEAD');
    const open = [
      { number: 1, html_url: 'u1', title: 'One', head: { ref: 'one', sha }, base: { ref: 'main' } },
      { number: 2, html_url: 'u2', title: 'Two', head: { ref: 'two', sha }, base: { ref: 'one' } },
    ];
    const { workspace, github } = await service(path, (url) => url.startsWith(`${API}/pulls?state=open`) ? json(open) : undefined);
    expect(await github.rebaseStack(workspace.id, [1, 2])).toEqual({ rebased: [], failed: { number: 1, error: 'No local worktree has one checked out.' } });
  });
});
