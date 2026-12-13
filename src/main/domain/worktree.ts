import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, rmdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// By default each Work thread runs inside its own Git worktree, created before the
// agent starts, so agent changes never touch the user's checkout until they
// choose to merge the thread branch. Worktrees live beside the project
// (`<parent>/.conductor-worktrees/<repo>-<thread>`), never inside it, so the
// main checkout's status stays clean. Non-Git folders keep running in place.

export interface WorktreeInfo {
  path: string;
  branch?: string;
  isRepository: boolean;
  created: boolean;
}

export function git(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile('git', ['-C', cwd, ...args], {
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 30_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (error, stdout, stderr) => {
      if (error === null) { resolvePromise({ code: 0, stdout: String(stdout), stderr: String(stderr) }); return; }
      const code = (error as NodeJS.ErrnoException).code;
      if (typeof code === 'number') { resolvePromise({ code, stdout: String(stdout), stderr: String(stderr) }); return; }
      reject(error);
    });
  });
}

/** Branch name for a thread, e.g. `conductor/3fa9c1e2`. */
export function worktreeBranch(threadKey: string): string {
  const safe = threadKey.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'thread';
  return `conductor/${safe}`;
}

/** Deterministic worktree location for a project root + thread. */
export function worktreePathFor(root: string, threadKey: string): string {
  const safe = threadKey.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16) || 'thread';
  return join(dirname(root), '.conductor-worktrees', `${basename(root)}-${safe}`);
}

/** Reject redirected checkout folders, including dangling links. */
export function checkedTreePath(root: string, threadKey: string): string {
  const path = worktreePathFor(root,threadKey);
  for (const dir of [dirname(path),path]) {
    const entry = lstatSync(dir,{throwIfNoEntry:false});
    if(entry && !entry.isDirectory()) throw new Error('A worktree folder was replaced. Check the project location.');
  }
  return path;
}

export async function registeredBranch(root:string,path:string){
  const trees=await git(root,['worktree','list','--porcelain','-z']);
  if(trees.code!==0||!trees.stdout.split('\0').includes('worktree '+realpathSync(path)))throw new Error('The thread folder is not a registered worktree of this project.');
  const common=async(cwd:string)=>{
    const dir=await git(cwd,['rev-parse','--path-format=absolute','--git-common-dir']);
    if(dir.code!==0)throw new Error('Thread worktree is unavailable');
    return realpathSync(dir.stdout.trimEnd());
  };
  if(await common(root)!==await common(path))throw new Error('The checkout belongs to another repository.');
  const result=await git(path,['rev-parse','--abbrev-ref','HEAD']);
  if(result.code!==0)throw new Error('Thread worktree is unavailable');
  return result.stdout.trim();
}

/**
 * Create (or reuse) the worktree for a thread. Reuse is keyed on the path
 * already being a registered worktree for this project, so follow-up
 * messages in the same thread keep working on the same files.
 */
export async function ensureWorktree(root: string, threadKey: string,startCommit?:string): Promise<WorktreeInfo> {
  const inside = await git(root, ['rev-parse', '--is-inside-work-tree']).catch(() => null);
  if (inside === null || inside.code !== 0 || inside.stdout.trim() !== 'true') {
    if(startCommit)throw new Error('The selected repository is unavailable');
    return { path: root, isRepository: false, created: false };
  }
  const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if(startCommit&&!/^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(startCommit))throw new Error('Invalid starting commit');
  if(startCommit&&head.code!==0)throw new Error('The selected commit is unavailable');
  if (head.code !== 0) return { path: root, isRepository: true, created: false }; // no commit yet: nothing to branch from

  const branch = worktreeBranch(threadKey);
  const path = checkedTreePath(root, threadKey);
  if (existsSync(path)) return {path,branch:await registeredBranch(root,path),isRepository:true,created:false};
  const branchExists = (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0;
  const added = branchExists
    ? await git(root, ['worktree', 'add', path, branch])
    : await git(root, ['worktree', 'add', '-b', branch, path, startCommit??'HEAD']);
  if (added.code !== 0) {
    // A concurrent first message may have created it a moment earlier.
    if (existsSync(checkedTreePath(root,threadKey))) return { path, branch:await registeredBranch(root,path), isRepository: true, created: false };
    throw new Error(added.stderr.trim() || 'Could not create the thread worktree');
  }
  return { path, branch, isRepository: true, created: true };
}

/** Remove a thread's worktree (branch is kept so work stays recoverable). */
export async function removeWorktree(root: string, threadKey: string): Promise<void> {
  const path = checkedTreePath(root, threadKey);
  if (!existsSync(path)) return;
  if (!existsSync(join(path, '.git')) && await removeThreadFolder(path)) return;
  await registeredBranch(root,path);
  await git(root, ['worktree', 'remove', '--force', path]).catch(() => undefined);
}

/**
 * A multi-repository thread folder (see multi-repo.ts) holds one worktree per
 * repository. Each child that is a registered worktree of its own repository
 * is removed through that repository; the folder goes once it is empty.
 * Returns false when the folder is not such a thread folder.
 */
async function removeThreadFolder(folder: string): Promise<boolean> {
  const children = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(folder, e.name, '.git')));
  if (children.length === 0) return false;
  for (const child of children) {
    const path = join(folder, child.name);
    const common = await git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => null);
    if (!common || common.code !== 0) continue;
    const repo = dirname(realpathSync(common.stdout.trimEnd()));
    await registeredBranch(repo, path).then(() => git(repo, ['worktree', 'remove', '--force', path])).catch(() => undefined);
  }
  if (readdirSync(folder).length === 0) rmdirSync(folder);
  return true;
}
