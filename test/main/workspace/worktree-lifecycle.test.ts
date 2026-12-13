import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile, symlink, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { AuditLog } from '@main/domain/audit-log';
import { loadRepoConfig, runHooks, runWorktreeSetup } from '@main/domain/repo-config';
import { ensureWorktree, worktreeBranch, worktreePathFor } from '@main/domain/worktree';
import { recreateWorktree, worktreeStatus } from '@main/domain/checkout';
import { deleteThread } from '@main/domain/thread-deletion';
import { moveThread } from '@main/domain/thread-move';
import { recordTurn, turnRef, turnSnapshots } from '@main/desk/turns';
import { repository } from '@main/desk/git';
import { listeners } from '@main/desk/servers';
import { DESK } from '@shared/desk';

let dir: string;
let store: SqliteStore;
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lifecycle-'));
  store = new SqliteStore(':memory:');
  await store.migrate();
});
afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });

async function project(config?: unknown): Promise<string> {
  const root = join(dir, 'project');
  await mkdir(root);
  git(root, 'init', '-q'); git(root, 'config', 'user.name', 'QA'); git(root, 'config', 'user.email', 'qa@example.com');
  await writeFile(join(root, 'file.txt'), 'one\n');
  if (config !== undefined) {
    await mkdir(join(root, '.conductor'));
    await writeFile(join(root, '.conductor', 'config.json'), JSON.stringify(config));
  }
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'initial');
  return root;
}
const now = (): string => new Date().toISOString();
function thread(workspaceId: string, state = 'COMPLETED'): string {
  const id = randomUUID();
  store.db.prepare('INSERT INTO tasks (id, workspace_id, objective, state, thread_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, workspaceId, 'Build the thing', state, id, now(), now());
  return id;
}
function step(taskId: string): string {
  const id = randomUUID();
  store.db.prepare("INSERT INTO task_steps (id, task_id, ordinal, description, status) VALUES (?, ?, 0, 'run', 'running')").run(id, taskId);
  return id;
}
const logs = (taskId: string): Record<string, unknown>[] => (store.db.prepare("SELECT payload FROM task_events WHERE task_id = ? AND kind = 'log' ORDER BY rowid").all(taskId) as { payload: string }[]).map((r) => JSON.parse(r.payload) as Record<string, unknown>);

describe('repository configuration', () => {
  it('parses actions, setup and cleanup, and reports invalid files', async () => {
    const root = join(dir, 'r');
    await mkdir(join(root, '.conductor'), { recursive: true });
    expect((await loadRepoConfig(root)).found).toBe(false);
    await writeFile(join(root, '.conductor', 'config.json'), JSON.stringify({
      actions: [{ name: 'Dev', command: 'npm run dev', hotkey: 'Mod+Shift+d', preview: 'http://localhost:5173/app' }],
      setup: 'npm ci', cleanup: ['echo bye'], future: true,
    }));
    const config = await loadRepoConfig(root);
    expect(config).toMatchObject({ found: true, setup: ['npm ci'], cleanup: ['echo bye'], actions: [{ name: 'Dev', preview: 'http://localhost:5173/app' }] });
    expect(config.error).toBeUndefined();
    await writeFile(join(root, '.conductor', 'config.json'), JSON.stringify({ actions: [{ name: 'x', command: 'a\nb' }] }));
    expect((await loadRepoConfig(root)).error).toMatch(/actions\.0\.command/);
    await writeFile(join(root, '.conductor', 'config.json'), JSON.stringify({ actions: [{ name: 'x', command: 'a', preview: 'https://example.com:80' }] }));
    expect((await loadRepoConfig(root)).error).toMatch(/preview/);
    await writeFile(join(root, '.conductor', 'config.json'), '{');
    expect((await loadRepoConfig(root)).error).toMatch(/not valid JSON/);
    await rm(join(root, '.conductor', 'config.json'));
    await writeFile(join(dir, 'elsewhere.json'), '{}');
    await symlink(join(dir, 'elsewhere.json'), join(root, '.conductor', 'config.json'));
    expect((await loadRepoConfig(root)).error).toMatch(/regular file/);
  });
});

describe('worktree lifecycle hooks', () => {
  it('captures output, stops at the first failure and enforces the timeout', async () => {
    const ok = await runHooks(['echo hello; echo oops >&2', 'false', 'echo never'], dir, 5000);
    expect(ok.ok).toBe(false);
    expect(ok.results).toHaveLength(2);
    expect(ok.results[0]!.output).toContain('hello');
    expect(ok.results[0]!.output).toContain('oops');
    const slow = await runHooks(['sleep 5'], dir, 200);
    expect(slow.results[0]).toMatchObject({ timedOut: true, code: null });
  });

  it('runs setup in a new worktree, reports the result in the thread and runs cleanup before removal', async () => {
    const root = await project({ setup: ['echo "$CONDUCTOR_ROOT_PATH" > from-setup.txt', 'pwd'], cleanup: ['echo cleaned > "$CONDUCTOR_ROOT_PATH/cleanup.log"'] });
    const ws = new WorkspaceService(store).create({ name: 'P', rootPath: root });
    const id = thread(ws.id);
    const info = await ensureWorktree(root, id);
    expect(info.created).toBe(true);
    expect(await runWorktreeSetup({ store }, id, root, info.path)).toEqual({ ok: true });
    expect((await readFile(join(info.path, 'from-setup.txt'), 'utf8')).trim()).toBe(root);
    expect(existsSync(join(root, 'from-setup.txt'))).toBe(false);
    const entries = logs(id);
    expect(entries.map((e) => e['status'])).toEqual(['running', 'completed']);
    expect(entries[1]!['detail']).toContain('$ pwd');

    await deleteThread({ store, audit: new AuditLog(store) }, id);
    expect((await readFile(join(root, 'cleanup.log'), 'utf8')).trim()).toBe('cleaned');
    expect(existsSync(info.path)).toBe(false);
  });

  it('reports a failed setup without falling back to the primary checkout', async () => {
    const root = await project({ setup: ['echo broken; exit 3'] });
    const ws = new WorkspaceService(store).create({ name: 'P', rootPath: root });
    const id = thread(ws.id);
    const info = await ensureWorktree(root, id);
    expect(await runWorktreeSetup({ store }, id, root, info.path)).toEqual({ ok: false });
    const last = logs(id).at(-1)!;
    expect(last).toMatchObject({ status: 'failed', kind: 'command' });
    expect(String(last['message'])).toContain('exit 3');
    expect(String(last['detail'])).toContain('broken');
    expect(info.path).not.toBe(root);
  });
});

describe('recover and move threads', () => {
  it('recreates a deleted worktree on the branch it had', async () => {
    const root = await project();
    const ws = new WorkspaceService(store).create({ name: 'P', rootPath: root });
    const id = thread(ws.id);
    expect(await worktreeStatus(store, root, id)).toMatchObject({ isolated: true, missing: false });
    const info = await ensureWorktree(root, id);
    await writeFile(join(info.path, 'file.txt'), 'two\n');
    git(info.path, 'commit', '-qam', 'thread work');
    const head = git(info.path, 'rev-parse', 'HEAD');
    await rm(info.path, { recursive: true, force: true });
    expect(await worktreeStatus(store, root, id)).toEqual({ isolated: true, missing: true, branch: worktreeBranch(id) });
    const again = await recreateWorktree(store, root, id);
    expect(again).toMatchObject({ path: info.path, branch: worktreeBranch(id), created: true });
    expect(git(info.path, 'rev-parse', 'HEAD')).toBe(head);
    expect((await worktreeStatus(store, root, id)).missing).toBe(false);
    await expect(recreateWorktree(store, root, id)).rejects.toThrow(/already exists/);
  });

  it('recreates from the base when the thread branch is gone', async () => {
    const root = await project();
    const ws = new WorkspaceService(store).create({ name: 'P', rootPath: root });
    const id = thread(ws.id);
    const info = await ensureWorktree(root, id);
    await rm(info.path, { recursive: true, force: true });
    git(root, 'worktree', 'prune');
    git(root, 'branch', '-D', worktreeBranch(id));
    const again = await recreateWorktree(store, root, id);
    expect(git(again.path, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'HEAD'));
  });

  it('moves every task of a thread, refusing while running and confirming a kept worktree', async () => {
    const root = await project();
    const services = new WorkspaceService(store);
    const from = services.create({ name: 'A', rootPath: root });
    const to = services.create({ name: 'B', rootPath: dir });
    const audit = new AuditLog(store);
    const id = thread(from.id);
    const follow = randomUUID();
    store.db.prepare('INSERT INTO tasks (id, workspace_id, objective, state, thread_id, created_at, updated_at, run_options, pr_url, pr_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(follow, from.id, 'more', 'RUNNING', id, now(), now(), JSON.stringify({ startCommit: 'a'.repeat(40), mainAgentId: 'codex' }), 'https://github.com/o/r/pull/1', 1);
    expect(() => moveThread({ store, audit }, id, to.id, true)).toThrow(/Stop the running task/);
    store.db.prepare("UPDATE tasks SET state = 'COMPLETED' WHERE id = ?").run(follow);
    await ensureWorktree(root, id);
    const ask = moveThread({ store, audit }, id, to.id, false);
    expect(ask.moved).toBe(false);
    expect(store.db.prepare('SELECT workspace_id FROM tasks WHERE id = ?').get(follow)).toEqual({ workspace_id: from.id });
    expect(moveThread({ store, audit }, id, to.id, true)).toMatchObject({ moved: true });
    const rows = store.db.prepare('SELECT workspace_id, run_options, pr_url FROM tasks WHERE COALESCE(thread_id, id) = ? ORDER BY rowid').all(id) as { workspace_id: string; run_options: string | null; pr_url: string | null }[];
    expect(rows.every((r) => r.workspace_id === to.id)).toBe(true);
    expect(JSON.parse(rows[1]!.run_options!)).toEqual({ mainAgentId: 'codex' });
    expect(rows[1]!.pr_url).toBe('https://github.com/o/r/pull/1');
    // The old worktree stays with the old repository.
    expect(existsSync(worktreePathFor(root, id))).toBe(true);
    expect(() => moveThread({ store, audit }, id, to.id, true)).toThrow(/already in that project/);
  });
});

describe('turn diffs', () => {
  it('diffs a checkout against the snapshot taken when a turn started', async () => {
    const root = await project();
    const ws = new WorkspaceService(store).create({ name: 'P', rootPath: root });
    const id = thread(ws.id);
    await writeFile(join(root, 'file.txt'), 'dirty before turn\n');
    const first = step(id);
    await recordTurn(store, id, first, root);
    await recordTurn(store, id, first, root); // a retry keeps the first snapshot
    expect(git(root, 'rev-parse', '--verify', turnRef(first))).toMatch(/^[a-f0-9]{40}$/);
    expect(git(root, 'status', '--porcelain')).toBe('M file.txt');
    await writeFile(join(root, 'file.txt'), 'changed by agent\n');
    const second = step(id);
    await recordTurn(store, id, second, root);
    await writeFile(join(root, 'file.txt'), 'changed again\n');

    const turns = turnSnapshots(store, id, root);
    expect(turns.map((t) => t.id)).toEqual([first, second]);
    const info = await repository(root, { op: 'info' }, turns);
    expect(info.turns?.map((t) => t.id)).toEqual([first, second]);
    const latest = await repository(root, { op: 'diff', source: 'turn', ignoreSpace: false }, turns);
    expect(latest.output).toContain('-changed by agent');
    expect(latest.output).toContain('+changed again');
    const chosen = await repository(root, { op: 'diff', source: 'turn', ref: first, ignoreSpace: false }, turns);
    expect(chosen.output).toContain('-dirty before turn');
    await expect(repository(root, { op: 'diff', source: 'turn', ref: 'unknown', ignoreSpace: false }, turns)).rejects.toThrow(/No turn snapshot/);
    expect(turnSnapshots(store, id, join(dir, 'elsewhere'))).toEqual([]);

    await deleteThread({ store, audit: new AuditLog(store) }, id);
    expect(() => git(root, 'rev-parse', '--verify', '--quiet', turnRef(first))).toThrow();
  });
});

describe('agent-started servers', () => {
  it('finds servers started by an agent process tree and validates stop requests', async () => {
    const script = "require('net').createServer().listen(0,'127.0.0.1',function(){console.log(this.address().port)});setTimeout(process.exit,8000)";
    // An "agent" (sh) whose child listens on a port.
    const agent = spawn('/bin/sh', ['-c', `"${process.execPath}" -e "${script}"; sleep 30`], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      const port = await new Promise<number>((resolve) => { agent.stdout.once('data', (d: Buffer) => resolve(Number(String(d).trim()))); });
      const rows = await listeners([], [agent.pid!]);
      const row = rows.find((r) => r.port === port);
      expect(row).toMatchObject({ session: 'agent', agent: true, foreground: false });
      expect(row!.pid).not.toBe(agent.pid);
      expect(await listeners([], [])).toEqual([]);
    } finally { agent.kill('SIGKILL'); }
    expect(DESK['desk.servers'].safeParse({ taskId: 't', stop: { pid: 1, session: 'agent', port: 3000 } }).success).toBe(true);
    expect(DESK['desk.servers'].safeParse({ taskId: 't', stop: { pid: 1, session: 'other', port: 3000 } }).success).toBe(false);
    expect(DESK['desk.git'].safeParse({ taskId: 't', command: { op: 'diff', source: 'turn', ignoreSpace: false } }).success).toBe(true);
  });
});
