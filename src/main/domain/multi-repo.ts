import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import type { Store } from '../db/types';
import type { ProjectRepository } from '@shared/desk';
import type { WorktreeInfo } from './worktree';
import { checkedTreePath, git, registeredBranch, worktreeBranch } from './worktree';

// Multi-repository projects. A project whose root is not itself a Git
// repository can hold several repositories: detected one level below the
// root, or added explicitly (anywhere on disk). An isolated thread then gets
// one *thread folder* (the usual worktree location) holding a coordinated
// worktree per repository, all on the thread branch:
//
//   <parent>/.conductor-worktrees/<project>-<thread>/<repo name>/
//
// The agent, editor and terminal work in the thread folder; Git actions and
// PRs address one repository inside it. A project with no stored
// repositories behaves exactly as a single-repository (or plain) project.

const NAME = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/;

interface Row { name: string; path: string; source: 'detected' | 'explicit' }

export function projectRepositories(store: Store, workspaceId: string): ProjectRepository[] {
  return store.db.prepare('SELECT name, path, source FROM workspace_repositories WHERE workspace_id = ? ORDER BY name')
    .all(workspaceId) as Row[];
}

/** Repositories of the project rooted at `root` (empty for single-repository projects). */
export function repositoriesForRoot(store: Store, root: string): ProjectRepository[] {
  const owner = store.db.prepare(`SELECT r.workspace_id AS id FROM workspace_repositories r JOIN workspaces w ON w.id = r.workspace_id
    WHERE w.root_path = ? ORDER BY w.created_at LIMIT 1`).get(root) as { id: string } | undefined;
  return owner ? projectRepositories(store, owner.id) : [];
}

async function isInsideRepository(path: string): Promise<boolean> {
  const inside = await git(path, ['rev-parse', '--is-inside-work-tree']).catch(() => null);
  return inside !== null && inside.code === 0 && inside.stdout.trim() === 'true';
}

/** Git repositories directly below `root`, or none when `root` is itself in a repository. */
export async function detectRepositories(root: string): Promise<{ name: string; path: string }[]> {
  if (await isInsideRepository(root)) return [];
  const found: { name: string; path: string }[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || !NAME.test(entry.name)) continue;
    const path = join(root, entry.name);
    if (!existsSync(join(path, '.git'))) continue;
    const top = await git(path, ['rev-parse', '--show-toplevel']).catch(() => null);
    if (top === null || top.code !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(path)) continue;
    found.push({ name: entry.name, path: realpathSync(path) });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Refresh the auto-detected repositories of a project (explicit ones are
 * kept). Returns the full list.
 */
export async function syncDetectedRepositories(store: Store, workspaceId: string, root: string): Promise<ProjectRepository[]> {
  const detected = await detectRepositories(root);
  const now = new Date().toISOString();
  store.transaction((tx) => {
    const keep = new Set(detected.map((r) => r.path));
    const stale = (tx.db.prepare("SELECT name, path FROM workspace_repositories WHERE workspace_id = ? AND source = 'detected'").all(workspaceId) as Row[])
      .filter((r) => !keep.has(r.path));
    for (const r of stale) tx.db.prepare('DELETE FROM workspace_repositories WHERE workspace_id = ? AND name = ?').run(workspaceId, r.name);
    const insert = tx.db.prepare("INSERT OR IGNORE INTO workspace_repositories (workspace_id, name, path, source, created_at) VALUES (?, ?, ?, 'detected', ?)");
    for (const r of detected) insert.run(workspaceId, r.name, r.path, now);
  });
  return projectRepositories(store, workspaceId);
}

/** Add a repository explicitly. Its folder name (or `name`) names it inside thread folders. */
export async function addRepository(store: Store, workspaceId: string, root: string, path: string, name?: string): Promise<ProjectRepository[]> {
  if (!isAbsolute(path) || !existsSync(path)) throw new Error('Choose an existing repository folder');
  const real = realpathSync(path);
  if (await isInsideRepository(root)) throw new Error('This project folder is already a Git repository. Add other repositories to a project whose folder contains them.');
  const top = await git(real, ['rev-parse', '--show-toplevel']).catch(() => null);
  if (top === null || top.code !== 0 || realpathSync(top.stdout.trim()) !== real) throw new Error('That folder is not the root of a Git repository');
  const label = name ?? basename(real);
  if (!NAME.test(label)) throw new Error('Repository names may use letters, digits, dots, dashes and underscores');
  const existing = projectRepositories(store, workspaceId);
  if (existing.some((r) => r.path === real)) throw new Error('That repository is already in this project');
  if (existing.some((r) => r.name === label)) throw new Error(`A repository named ${label} is already in this project. Choose another name.`);
  store.db.prepare("INSERT INTO workspace_repositories (workspace_id, name, path, source, created_at) VALUES (?, ?, ?, 'explicit', ?)")
    .run(workspaceId, label, real, new Date().toISOString());
  return projectRepositories(store, workspaceId);
}

export function removeRepository(store: Store, workspaceId: string, name: string): ProjectRepository[] {
  store.db.prepare('DELETE FROM workspace_repositories WHERE workspace_id = ? AND name = ?').run(workspaceId, name);
  return projectRepositories(store, workspaceId);
}

const hasHead = async (repo: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
const hasBranch = async (repo: string, branch: string) => (await git(repo, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch])).code === 0;

/** Checked worktree path of one repository inside a thread folder. */
export function threadRepoPath(root: string, key: string, repo: ProjectRepository): string {
  if (!NAME.test(repo.name)) throw new Error('Invalid repository name');
  const path = join(checkedTreePath(root, key), repo.name);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error('A worktree folder was replaced. Check the project location.');
  return path;
}

/**
 * Create (or reuse) the thread folder and one worktree per repository on the
 * thread branch. Repositories without a commit are skipped (nothing to branch from).
 */
export async function ensureThreadRepositories(root: string, key: string, repos: readonly ProjectRepository[], startCommit?: string): Promise<WorktreeInfo> {
  if (startCommit) throw new Error('Starting a thread at a commit needs a single-repository project.');
  const folder = checkedTreePath(root, key);
  const branch = worktreeBranch(key);
  await mkdir(folder, { recursive: true });
  let created = false;
  for (const repo of repos) {
    const path = threadRepoPath(root, key, repo);
    if (existsSync(path)) { await registeredBranch(repo.path, path); continue; }
    if (!existsSync(repo.path) || !await hasHead(repo.path)) continue;
    const added = await hasBranch(repo.path, branch)
      ? await git(repo.path, ['worktree', 'add', path, branch])
      : await git(repo.path, ['worktree', 'add', '-b', branch, path, 'HEAD']);
    if (added.code !== 0) {
      if (existsSync(path)) { await registeredBranch(repo.path, path); continue; }
      throw new Error(`${repo.name}: ${added.stderr.trim() || 'Could not create the thread worktree'}`);
    }
    created = true;
  }
  return { path: folder, branch, isRepository: true, created };
}

/** Whether the thread's folder should exist but some repository worktree is gone. */
export async function threadRepositoriesStatus(root: string, key: string, repos: readonly ProjectRepository[]): Promise<{ isolated: boolean; missing: boolean; branch?: string }> {
  const branch = worktreeBranch(key);
  let missing = false;
  for (const repo of repos) {
    if (!existsSync(repo.path)) continue;
    if (!existsSync(threadRepoPath(root, key, repo)) && await hasBranch(repo.path, branch)) missing = true;
  }
  return { isolated: true, missing, branch };
}

/** Recreate missing repository worktrees of a thread folder. */
export async function recreateThreadRepositories(root: string, key: string, repos: readonly ProjectRepository[]): Promise<WorktreeInfo> {
  for (const repo of repos) if (existsSync(repo.path)) await git(repo.path, ['worktree', 'prune']);
  const info = await ensureThreadRepositories(root, key, repos);
  return { ...info, created: true };
}
