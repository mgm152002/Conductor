import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { AuditLog } from '@main/domain/audit-log';
import { PermissionService } from '@main/domain/permission-service';
import { Registry } from '@main/registry/registry';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import { TaskCanceller } from '@main/orchestrator/cancellation';
import { Orchestrator } from '@main/orchestrator/orchestrator';
import { TaskRunner } from '@main/orchestrator/task-runner';
import { RecordingTaskEventEmitter } from '@main/orchestrator/event-emitter';
import { ConversationControl, type TurnFiles } from '@main/orchestrator/conversation-control';
import { resumeTargetFor, sinceContextBoundary, threadHistory } from '@main/orchestrator/thread-context';
import { COMPACT_PROMPT } from '@shared/conversation';
import type { AdapterResult, AdapterSessionHandle, AgentAdapter, AgentSession } from '@shared/adapter';
import type { Task } from '@shared/domain';

/** Finishes each run at once, unless `hold` is set (then waits for release or cancel). */
class TurnAdapter implements AgentAdapter {
  readonly record: AgentAdapter['record'] = {
    id: 'test-agent', class: 'local_tool', name: 'Test Agent', version: '1.0.0',
    capabilities: [{ id: 'objective.fulfill', title: 'Task agent', inputSchema: {}, outputSchema: {}, streaming: true, cancellable: true, resumable: false, requiredPermissions: [] }],
    available: true, config: {},
  };
  started = 0;
  hold = false;
  inputs: unknown[] = [];
  private waiters: (() => void)[] = [];
  private cancelled = new Set<string>();
  async probeLiveness(_session: AgentSession): Promise<boolean> { return true; }
  async start(input: unknown): Promise<AdapterSessionHandle> {
    this.started += 1;
    this.inputs.push(input);
    return { sessionId: `turn-${this.started}-${Date.now()}`, adapterId: this.record.id, resumable: false };
  }
  async *stream(_handle: AdapterSessionHandle): AsyncIterable<never> { /* no events */ }
  async await(handle: AdapterSessionHandle): Promise<AdapterResult> {
    if (this.hold && !this.cancelled.has(handle.sessionId)) await new Promise<void>((resolve) => { this.waiters.push(resolve); });
    return this.cancelled.has(handle.sessionId) ? { status: 'cancelled' } : { status: 'succeeded', exitCode: 0, output: 'done' };
  }
  async cancel(handle: AdapterSessionHandle): Promise<void> { this.cancelled.add(handle.sessionId); this.release(); }
  release(): void { for (const resolve of this.waiters.splice(0)) resolve(); }
}

let store: SqliteStore;
let root: string;
let workspaceId: string;
let machine: TaskStateMachine;
let runner: TaskRunner;
let adapter: TurnAdapter;
let control: ConversationControl;
let restored: string[];
let events: RecordingTaskEventEmitter;

const files: TurnFiles = {
  available: async () => ({ available: true }),
  restore: async (task) => { restored.push(task.id); },
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'conductor-rewind-'));
  store = new SqliteStore(':memory:'); await store.migrate();
  const audit = new AuditLog(store);
  const workspaces = new WorkspaceService(store);
  workspaceId = workspaces.create({ name: 'Test', rootPath: root }).id;
  const permissions = new PermissionService(store, audit);
  const registry = new Registry();
  machine = new TaskStateMachine(store, audit);
  events = new RecordingTaskEventEmitter();
  const canceller = new TaskCanceller(store, machine, registry, audit);
  const orchestrator = new Orchestrator(store, machine, workspaces, canceller, audit, { registry, permissions, emitter: events, maxStepRetries: 0 });
  adapter = new TurnAdapter();
  registry.register(adapter);
  runner = new TaskRunner({ store, orchestrator, stateMachine: machine, permissions, registry, audit, emitter: events });
  restored = [];
  control = new ConversationControl({ store, orchestrator, runner, emitter: events, files });
});
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function turn(objective: string, parent?: Task): Promise<Task> {
  const task = await runner.create({ workspaceId, objective, ...(parent ? { parentTaskId: parent.id } : {}) });
  await runner.waitForIdle(task.id);
  return machine.getTask(task.id)!;
}

describe('edit and rewind', () => {
  it('supersedes the edited turn and later ones, keeps them, and runs the edit with only earlier history', async () => {
    const first = await turn('First question');
    const second = await turn('Second question', first);
    const third = await turn('Third question', second);

    const edited = await control.rewind({ taskId: second.id, objective: 'Second question, rephrased', restoreFiles: false });
    await runner.waitForIdle(edited.id);

    expect(machine.getTask(second.id)?.supersededBy).toBe(edited.id);
    expect(machine.getTask(third.id)?.supersededBy).toBe(edited.id);
    expect(machine.getTask(first.id)?.supersededBy).toBeUndefined();
    // Nothing is deleted; the edit continues the same thread.
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 4 });
    expect(edited.threadId).toBe(first.id);
    expect(threadHistory(store, edited).map((t) => t.objective)).toEqual(['First question']);
    // The provider session that saw the replaced turns is never resumed.
    expect(resumeTargetFor(store, edited, 'objective.fulfill.codex')).toBeUndefined();
    expect(events.emitted.some((e) => e.channel === 'task.updated' && (e.payload as Task | undefined)?.id === third.id)).toBe(true);
    // A later follow-up sees the edit, not the replaced turns.
    const next = await turn('Follow-up', machine.getTask(edited.id)!);
    expect(threadHistory(store, next).map((t) => t.objective)).toEqual(['First question', 'Second question, rephrased']);
  });

  it('can edit the first message of a thread', async () => {
    const first = await turn('Original');
    const edited = await control.rewind({ taskId: first.id, objective: 'Rewritten', restoreFiles: false });
    await runner.waitForIdle(edited.id);
    expect(machine.getTask(first.id)?.supersededBy).toBe(edited.id);
    expect(threadHistory(store, edited)).toEqual([]);
  });

  it('is refused while the thread is working, and for a turn already replaced', async () => {
    const first = await turn('First');
    adapter.hold = true;
    const running = await runner.create({ workspaceId, objective: 'Working', parentTaskId: first.id });
    await until(() => adapter.started === 2);
    await expect(control.rewind({ taskId: first.id, objective: 'Edit', restoreFiles: false })).rejects.toThrow(/finish/);
    adapter.release();
    adapter.hold = false;
    await runner.waitForIdle(running.id);
    const edited = await control.rewind({ taskId: first.id, objective: 'Edit', restoreFiles: false });
    await runner.waitForIdle(edited.id);
    await expect(control.rewind({ taskId: first.id, objective: 'Again', restoreFiles: false })).rejects.toThrow(/already replaced/);
  });

  it('restores files only when asked, before superseding', async () => {
    const first = await turn('First');
    const second = await turn('Second', first);
    await runner.waitForIdle((await control.rewind({ taskId: second.id, objective: 'No restore', restoreFiles: false })).id);
    expect(restored).toEqual([]);
    const latest = store.db.prepare("SELECT id FROM tasks WHERE objective = 'No restore'").get() as { id: string };
    const edited = await control.rewind({ taskId: latest.id, objective: 'With restore', restoreFiles: true });
    await runner.waitForIdle(edited.id);
    expect(restored).toEqual([latest.id]);
  });

  it('leaves history untouched when restoring files fails', async () => {
    const first = await turn('First');
    const failing = new ConversationControl({
      store, orchestrator: { getTask: (id) => machine.getTask(id), cancelTask: async () => ({}) as never }, runner, emitter: events,
      files: { available: async () => ({ available: false, reason: 'none' }), restore: async () => { throw new Error('No file snapshot'); } },
    });
    await expect(failing.rewind({ taskId: first.id, objective: 'Edit', restoreFiles: true })).rejects.toThrow('No file snapshot');
    expect(machine.getTask(first.id)?.supersededBy).toBeUndefined();
  });
});

describe('session commands', () => {
  it('/clear starts the next turn with no earlier context and no resumed session', async () => {
    const first = await turn('Earlier work');
    const result = await control.session(first.id, 'clear');
    expect(result.notice).toMatch(/fresh/);
    expect(machine.getTask(first.id)?.contextBoundary).toBe('clear');
    const next = await turn('After clear', machine.getTask(first.id)!);
    expect(threadHistory(store, next)).toEqual([]);
    expect(resumeTargetFor(store, next, 'objective.fulfill.codex')).toBeUndefined();
  });

  it('/compact runs a summary turn that becomes the only earlier context', async () => {
    const first = await turn('Long discussion');
    const result = await control.session(first.id, 'compact');
    expect(result.taskId).toBeDefined();
    await runner.waitForIdle(result.taskId!);
    const summary = machine.getTask(result.taskId!)!;
    expect(summary.objective).toBe(COMPACT_PROMPT);
    expect(summary.contextBoundary).toBe('compact');
    // The summary turn itself sees the whole conversation.
    expect(threadHistory(store, summary).map((t) => t.objective)).toEqual(['Long discussion']);
    const next = await turn('Continue', summary);
    expect(threadHistory(store, next).map((t) => t.objective)).toEqual([COMPACT_PROMPT]);
  });

  it('/restart stops the working agent and runs the message again; refused when idle', async () => {
    const first = await turn('First');
    await expect(control.session(first.id, 'restart')).rejects.toThrow(/No agent process/);
    adapter.hold = true;
    const running = await runner.create({ workspaceId, objective: 'Stuck work', parentTaskId: first.id });
    await until(() => adapter.started === 2);
    adapter.hold = false;
    const result = await control.session(first.id, 'restart');
    expect(machine.getTask(running.id)?.state).toBe('CANCELLED');
    await runner.waitForIdle(result.taskId!);
    expect(machine.getTask(result.taskId!)?.objective).toBe('Stuck work');
    expect(adapter.started).toBe(3);
  });

  it('/clear and /compact wait for an idle thread', async () => {
    adapter.hold = true;
    const running = await runner.create({ workspaceId, objective: 'Working' });
    await until(() => adapter.started === 1);
    await expect(control.session(running.id, 'clear')).rejects.toThrow(/finish/);
    await expect(control.session(running.id, 'compact')).rejects.toThrow(/finish/);
    adapter.release();
    await runner.waitForIdle(running.id);
  });
});

describe('sinceContextBoundary', () => {
  const row = (id: string, boundary: string | null = null) => ({ id, boundary });
  it('keeps everything without a boundary, nothing up to a clear, and the compact turn onward', () => {
    expect(sinceContextBoundary([row('a'), row('b')]).map((r) => r.id)).toEqual(['a', 'b']);
    expect(sinceContextBoundary([row('a'), row('b', 'clear'), row('c')]).map((r) => r.id)).toEqual(['c']);
    expect(sinceContextBoundary([row('a'), row('b', 'compact'), row('c')]).map((r) => r.id)).toEqual(['b', 'c']);
    expect(sinceContextBoundary([row('a', 'compact'), row('b', 'clear')]).map((r) => r.id)).toEqual([]);
  });
});
