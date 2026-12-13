import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { existingCheckout, recreateWorktree, worktreeStatus } from '@main/domain/checkout';
import { addRepository, detectRepositories, ensureThreadRepositories, projectRepositories, removeRepository, repositoriesForRoot, syncDetectedRepositories, threadRepoPath } from '@main/domain/multi-repo';
import { removeWorktree, worktreePathFor } from '@main/domain/worktree';

let dir: string | undefined;
let store: SqliteStore | undefined;
afterEach(() => { store?.close(); store = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}
function repo(path: string): string {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  writeFileSync(join(path, 'README.md'), path + '\n');
  git(path, 'add', '.');
  git(path, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-qm', 'base');
  return realpathSync(path);
}

async function seed() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'conductor-multi-')));
  const root = join(dir, 'project');
  mkdirSync(root);
  const api = repo(join(root, 'api'));
  const web = repo(join(root, 'web'));
  mkdirSync(join(root, 'docs'));
  store = new SqliteStore(':memory:');
  await store.migrate();
  const workspace = new WorkspaceService(store).create({ name: 'Multi', rootPath: root });
  return { root, api, web, workspace, s: store };
}

describe('multi-repository projects', () => {
  it('detects repositories one level below a non-Git root and stores them', async () => {
    const { root, api, web, workspace, s } = await seed();
    expect(await detectRepositories(root)).toEqual([{ name: 'api', path: api }, { name: 'web', path: web }]);
    expect(repositoriesForRoot(s, root)).toEqual([]);
    const listed = await syncDetectedRepositories(s, workspace.id, root);
    expect(listed).toEqual([{ name: 'api', path: api, source: 'detected' }, { name: 'web', path: web, source: 'detected' }]);
    expect(repositoriesForRoot(s, root).map((r) => r.name)).toEqual(['api', 'web']);
    rmSync(join(root, 'web'), { recursive: true, force: true });
    expect((await syncDetectedRepositories(s, workspace.id, root)).map((r) => r.name)).toEqual(['api']);
    // A repository root is a single-repository project.
    expect(await detectRepositories(api)).toEqual([]);
  });

  it('adds and removes explicit repositories, refusing duplicates and Git roots', async () => {
    const { root, api, workspace, s } = await seed();
    const outside = repo(join(dir!, 'elsewhere', 'tools'));
    await syncDetectedRepositories(s, workspace.id, root);
    expect((await addRepository(s, workspace.id, root, outside)).find((r) => r.name === 'tools')).toEqual({ name: 'tools', path: outside, source: 'explicit' });
    await expect(addRepository(s, workspace.id, root, outside, 'other')).rejects.toThrow(/already in this project/);
    await expect(addRepository(s, workspace.id, root, repo(join(dir!, 'x', 'api')))).rejects.toThrow(/named api/);
    await expect(addRepository(s, workspace.id, root, join(root, 'docs'))).rejects.toThrow(/not the root of a Git repository/);
    await expect(addRepository(s, workspace.id, api, outside)).rejects.toThrow(/already a Git repository/);
    // Detection keeps explicit repositories.
    expect((await syncDetectedRepositories(s, workspace.id, root)).map((r) => r.name)).toEqual(['api', 'tools', 'web']);
    expect(removeRepository(s, workspace.id, 'tools').map((r) => r.name)).toEqual(['api', 'web']);
  });

  it('creates coordinated worktrees per repository under one thread folder', async () => {
    const { root, api, web, workspace, s } = await seed();
    const repos = await syncDetectedRepositories(s, workspace.id, root);
    const key = 'thread-1';
    // Before the first turn the thread runs nowhere special: the project folder.
    expect(await existingCheckout(s, root, key)).toMatchObject({ path: root, primary: true });

    const info = await ensureThreadRepositories(root, key, repos);
    const folder = worktreePathFor(root, key);
    expect(info).toEqual({ path: folder, branch: 'conductor/thread-1', isRepository: true, created: true });
    for (const name of ['api', 'web']) {
      expect(git(join(folder, name), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('conductor/thread-1');
    }
    expect(git(api, 'worktree', 'list')).toContain(join(folder, 'api'));
    expect(git(web, 'worktree', 'list')).toContain(join(folder, 'web'));
    expect(await ensureThreadRepositories(root, key, repos)).toMatchObject({ path: folder, created: false });
    await expect(ensureThreadRepositories(root, key, repos, 'a'.repeat(40))).rejects.toThrow(/single-repository/);

    // Checkout resolution, editor and terminal cwd: the thread folder.
    expect(await existingCheckout(s, root, key)).toEqual({ path: folder, branch: 'conductor/thread-1', shared: false, primary: false });
    expect(threadRepoPath(root, key, repos[1]!)).toBe(join(folder, 'web'));
    expect(await worktreeStatus(s, root, key)).toEqual({ isolated: true, missing: false, branch: 'conductor/thread-1' });

    // A repository worktree deleted outside Conductor is reported and restored.
    rmSync(join(folder, 'web'), { recursive: true, force: true });
    expect(await worktreeStatus(s, root, key)).toMatchObject({ isolated: true, missing: true });
    await recreateWorktree(s, root, key);
    expect(git(join(folder, 'web'), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('conductor/thread-1');
    expect(await worktreeStatus(s, root, key)).toMatchObject({ missing: false });

    // Removing the thread's worktree removes every repository worktree; branches stay.
    writeFileSync(join(folder, 'api', 'change.txt'), 'x');
    await removeWorktree(root, key);
    expect(existsSync(folder)).toBe(false);
    expect(git(api, 'worktree', 'list')).not.toContain(folder);
    expect(git(web, 'branch', '--list', 'conductor/thread-1')).toContain('conductor/thread-1');
  });

  it('leaves single-repository projects unchanged', async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'conductor-single-')));
    const root = repo(join(dir, 'solo'));
    store = new SqliteStore(':memory:');
    await store.migrate();
    const workspace = new WorkspaceService(store).create({ name: 'Solo', rootPath: root });
    expect(await syncDetectedRepositories(store, workspace.id, root)).toEqual([]);
    expect(projectRepositories(store, workspace.id)).toEqual([]);
    expect(await worktreeStatus(store, root, 't')).toEqual({ isolated: true, missing: false, branch: 'conductor/t' });
  });
});
