import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { AuditLog } from '@main/domain/audit-log';
import { PermissionService } from '@main/domain/permission-service';
import { Registry } from '@main/registry/registry';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import { TaskCanceller } from '@main/orchestrator/cancellation';
import { Orchestrator } from '@main/orchestrator/orchestrator';
import { RecordingTaskEventEmitter } from '@main/orchestrator/event-emitter';
import { ensureWorktree } from '@main/domain/worktree';
import { recordTurn } from '@main/desk/turns';
import { TurnRestore, snapshotForTask } from '@main/domain/turn-restore';
import type { Task } from '@shared/domain';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

let base: string;
let root: string;
let store: SqliteStore;
let orchestrator: Orchestrator;
let workspaces: WorkspaceService;
let workspaceId: string;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'conductor-restore-'));
  root = join(base, 'proj');
  mkdirSync(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  writeFileSync(join(root, 'a.txt'), 'base\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'base');
  store = new SqliteStore(':memory:'); await store.migrate();
  const audit = new AuditLog(store);
  workspaces = new WorkspaceService(store);
  workspaceId = workspaces.create({ name: 'Proj', rootPath: root }).id;
  const registry = new Registry();
  const machine = new TaskStateMachine(store, audit);
  orchestrator = new Orchestrator(store, machine, workspaces, new TaskCanceller(store, machine, registry, audit), audit,
    { registry, permissions: new PermissionService(store, audit), emitter: new RecordingTaskEventEmitter(), maxStepRetries: 0 });
});
afterEach(() => { store.close(); rmSync(base, { recursive: true, force: true }); });

async function taskWithStep(objective: string): Promise<{ task: Task; stepId: string }> {
  const task = await orchestrator.createTask({ workspaceId, objective, acceptanceCriteria: ['response: nonempty'] });
  const stepId = `step-${task.id}`;
  store.db.prepare("INSERT INTO task_steps (id, task_id, ordinal, description, status) VALUES (?, ?, 0, 'run', 'running')").run(stepId, task.id);
  return { task, stepId };
}

describe('restoring files to a turn snapshot', () => {
  it('puts the thread worktree back to the turn start and keeps the later state recoverable', async () => {
    const { task, stepId } = await taskWithStep('Change a.txt');
    const tree = await ensureWorktree(root, task.id);
    const start = git(tree.path, 'rev-parse', 'HEAD');
    writeFileSync(join(tree.path, 'a.txt'), 'uncommitted before the turn\n');
    await recordTurn(store, task.id, stepId, tree.path);
    expect(snapshotForTask(store, task.id)).toMatchObject({ head: start });

    // The agent commits a change and leaves a new file.
    writeFileSync(join(tree.path, 'a.txt'), 'agent edit\n');
    git(tree.path, 'commit', '-am', 'agent');
    writeFileSync(join(tree.path, 'new.txt'), 'agent file\n');

    const restore = new TurnRestore(store, (id) => workspaces.get(id)?.rootPath);
    await expect(restore.available(task)).resolves.toEqual({ available: true });
    await restore.restore(task);

    expect(git(tree.path, 'rev-parse', 'HEAD')).toBe(start);
    expect(readFileSync(join(tree.path, 'a.txt'), 'utf8')).toBe('uncommitted before the turn\n');
    expect(existsSync(join(tree.path, 'new.txt'))).toBe(false);
    // Nothing is lost: the agent's commit has a ref and its new file is in a backup stash.
    expect(git(tree.path, 'log', '-1', '--format=%s', `refs/conductor/rewind/${task.id}`)).toBe('agent');
    expect(git(tree.path, 'stash', 'list')).toContain('Conductor rewind backup');
    // The project's own checkout is untouched.
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('base\n');
  });

  it('is unavailable without a snapshot or outside an exclusive worktree', async () => {
    const restore = new TurnRestore(store, (id) => workspaces.get(id)?.rootPath);
    const { task } = await taskWithStep('No snapshot');
    await ensureWorktree(root, task.id);
    await expect(restore.available(task)).resolves.toMatchObject({ available: false, reason: expect.stringMatching(/snapshot/) });
    await expect(restore.restore(task)).rejects.toThrow(/snapshot/);

    // A plain folder runs in place: the project folder itself is never reset.
    const plain = join(base, 'plain');
    mkdirSync(plain);
    const other = workspaces.create({ name: 'Plain', rootPath: plain }).id;
    const inPlace = await orchestrator.createTask({ workspaceId: other, objective: 'x', acceptanceCriteria: ['response: nonempty'] });
    await expect(restore.available(inPlace)).resolves.toMatchObject({ available: false, reason: expect.stringMatching(/own worktree/) });
  });
});
