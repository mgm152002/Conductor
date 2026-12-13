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
import type { Task, TaskEvent } from '@shared/domain';
import type { TaskDetails } from '@shared/task-view';
import { buildTimeline } from '../../src/renderer/lib/timeline';
import { FakeAdapter, type FakeAdapterScript } from '../fakes/fake-adapter';

let store: SqliteStore;
let root: string;
let workspaceId: string;
let machine: TaskStateMachine;
let events: RecordingTaskEventEmitter;

function setup(script: FakeAdapterScript): { runner: TaskRunner; adapter: FakeAdapter } {
  const audit = new AuditLog(store);
  const workspaces = new WorkspaceService(store);
  workspaceId = workspaces.create({ name: 'Test', rootPath: root }).id;
  const permissions = new PermissionService(store, audit);
  const registry = new Registry();
  machine = new TaskStateMachine(store, audit);
  events = new RecordingTaskEventEmitter();
  const canceller = new TaskCanceller(store, machine, registry, audit);
  const orchestrator = new Orchestrator(store, machine, workspaces, canceller, audit, { registry, permissions, emitter: events, maxStepRetries: 0 });
  const adapter = new FakeAdapter({
    record: {
      id: 'test-agent', name: 'Test Agent',
      capabilities: [{ id: 'objective.fulfill', title: 'Task agent', inputSchema: {}, outputSchema: {}, streaming: true, cancellable: true, resumable: false, requiredPermissions: [] }],
    },
    script: { holdAwait: true, result: { status: 'succeeded', exitCode: 0, output: 'done' }, ...script },
  });
  registry.register(adapter);
  return { runner: new TaskRunner({ store, orchestrator, stateMachine: machine, permissions, registry, audit, emitter: events }), adapter };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'conductor-steer-'));
  store = new SqliteStore(':memory:'); await store.migrate();
});
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const liveSession = (taskId: string): boolean =>
  store.db.prepare("SELECT 1 FROM agent_sessions WHERE task_id = ? AND status = 'live'").get(taskId) !== undefined;
const taskCount = (): number => (store.db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n;

describe('steering a running agent in place', () => {
  it('delivers the message into the running session and records it in the thread', async () => {
    const { runner, adapter } = setup({ steerable: true });
    const task = await runner.create({ workspaceId, objective: 'Refactor the parser' });
    await until(() => liveSession(task.id));
    expect(runner.canSteerInPlace(task.id)).toBe(true);

    const entry = await runner.enqueueMessage({ taskId: task.id, objective: 'Keep the public API unchanged', mode: 'steer' });
    await until(() => adapter.calls.steered.length === 1);
    expect(adapter.calls.steered[0]!.text).toBe('Keep the public API unchanged');
    await until(() => runner.listQueuedMessages(task.id).length === 0);

    // No interrupt, no follow-up task: the same run carries on.
    expect(adapter.calls.cancelled).toHaveLength(0);
    expect(machine.getTask(task.id)?.state).toBe('RUNNING');
    expect(taskCount()).toBe(1);
    const row = store.db.prepare('SELECT status, dispatched_task_id FROM task_message_queue WHERE id = ?').get(entry.id) as { status: string; dispatched_task_id: string };
    expect(row).toEqual({ status: 'dispatched', dispatched_task_id: task.id });

    // Recorded as a user message in the task's timeline, and streamed live.
    const stored = store.db.prepare("SELECT id, kind, payload, step_id, created_at FROM task_events WHERE task_id = ? AND kind = 'log' AND json_extract(payload, '$.steer') = 1").all(task.id) as { id: string; kind: 'log'; payload: string; step_id: string | null; created_at: string }[];
    expect(stored).toHaveLength(1);
    expect(stored[0]!.step_id).not.toBeNull();
    expect(events.payloadsFor('task.stream').some((p) => (p as { event?: TaskEvent }).event?.id === stored[0]!.id)).toBe(true);

    adapter.release();
    await runner.waitForIdle(task.id);
    // Settles normally (this harness has no evidence evaluator, so not COMPLETED).
    expect(['COMPLETED', 'FAILED']).toContain(machine.getTask(task.id)?.state);
    expect(runner.canSteerInPlace(task.id)).toBe(false);
    expect(taskCount()).toBe(1);
  });

  it('falls back to interrupt and follow-up when the session refuses mid-turn input', async () => {
    const { runner, adapter } = setup({ steerable: 'reject' });
    const task = await runner.create({ workspaceId, objective: 'Original task' });
    await until(() => liveSession(task.id));
    await runner.enqueueMessage({ taskId: task.id, objective: 'Do it differently', mode: 'steer' });
    await until(() => adapter.calls.cancelled.length >= 1);
    await until(() => taskCount() === 2);
    expect(machine.getTask(task.id)?.state).toBe('CANCELLED');
    const followUp = store.db.prepare("SELECT id, parent_task_id FROM tasks WHERE objective = 'Do it differently'").get() as { id: string; parent_task_id: string };
    expect(followUp.parent_task_id).toBe(task.id);
    await until(() => adapter.calls.started.length === 2);
    adapter.release();
    await runner.waitForIdle(followUp.id);
  });

  it('falls back for adapters without the capability, and reports it to the composer', async () => {
    const { runner, adapter } = setup({});
    const task = await runner.create({ workspaceId, objective: 'Original task' });
    await until(() => liveSession(task.id));
    expect(runner.canSteerInPlace(task.id)).toBe(false);
    expect(adapter.steerInPlace).toBeUndefined();
    await runner.enqueueMessage({ taskId: task.id, objective: 'Steer me', mode: 'steer' });
    await until(() => adapter.calls.cancelled.length >= 1);
    await until(() => adapter.calls.started.length === 2);
    adapter.release();
    const followUp = store.db.prepare("SELECT id FROM tasks WHERE objective = 'Steer me'").get() as { id: string };
    await runner.waitForIdle(followUp.id);
  });

  it('a queued (not steered) message still waits for the run to finish', async () => {
    const { runner, adapter } = setup({ steerable: true });
    const task = await runner.create({ workspaceId, objective: 'First' });
    await until(() => liveSession(task.id));
    await runner.enqueueMessage({ taskId: task.id, objective: 'Later', mode: 'queue' });
    expect(adapter.calls.steered).toHaveLength(0);
    adapter.release();
    await until(() => taskCount() === 2);
    await until(() => adapter.calls.started.length === 2);
    adapter.release();
    const followUp = store.db.prepare("SELECT id FROM tasks WHERE objective = 'Later'").get() as { id: string };
    await runner.waitForIdle(followUp.id);
    expect(adapter.calls.steered).toHaveLength(0);
  });
});

describe('timeline for a steered turn', () => {
  const task: Task = { id: 't', workspaceId: 'w', objective: 'Refactor', state: 'RUNNING', acceptanceCriteria: ['response: nonempty'], contextRefs: [], createdAt: '2026-10-24T00:00:00Z', updatedAt: '2026-10-24T00:00:00Z' };
  const details = (evts: TaskEvent[]): TaskDetails => ({ task, steps: [], events: evts, artifacts: [], attachments: [], approvals: [], verification: null });
  const at = (s: number): string => `2026-10-24T00:00:${String(s).padStart(2, '0')}Z`;

  it('shows the steer as a user message between the agent\'s replies', () => {
    const items = buildTimeline(task, details([
      { id: 'r1', taskId: 't', kind: 'stream', payload: { kind: 'log', data: { kind: 'reply', key: 'codex:reply:a', message: 'Starting on it.' } }, createdAt: at(1) },
      { id: 's1', taskId: 't', kind: 'log', payload: { steer: true, text: 'Keep the API', phase: 'execution' }, createdAt: at(2) },
      { id: 'r2', taskId: 't', kind: 'stream', payload: { kind: 'log', data: { kind: 'reply', key: 'codex:reply:b', message: 'Understood, keeping it.' } }, createdAt: at(3) },
    ]));
    expect(items.map((i) => [i.kind, 'text' in i ? i.text : ''])).toEqual([
      ['user', 'Refactor'],
      ['assistant', 'Starting on it.'],
      ['user', 'Keep the API'],
      ['assistant', 'Understood, keeping it.'],
    ]);
    expect(items[2]!.id).toBe('steer:s1');
  });
});
