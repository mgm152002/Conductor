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
import { LimitRecovery, limitResetAt, limitWaitOf } from '@main/orchestrator/limit-recovery';
import { QuotaRecorder } from '@main/usage/quota';
import type { CapabilityDescriptor } from '@shared/adapter';
import { makeFakeAdapter } from '../fakes/fake-adapter';

let store: SqliteStore;
let registry: Registry;
let runner: TaskRunner;
let workspaceId: string;
let root: string;
let recovery: LimitRecovery | undefined;
let autoResume = true;
const timers: { run: () => void; ms: number }[] = [];

const capability = (id: string): CapabilityDescriptor => ({
  id: `objective.fulfill.${id}`, title: id, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
  streaming: true, cancellable: true, resumable: false, requiredPermissions: [],
});
const agent = (status: 'failed' | 'succeeded') => makeFakeAdapter({
  record: { id: 'opencode', name: 'OpenCode', capabilities: [capability('opencode')] },
  script: status === 'failed'
    ? { result: { status: 'failed', error: 'You have hit your usage limit' } }
    : { events: [{ kind: 'stdout', data: 'done' }], result: { status: 'succeeded', exitCode: 0 } },
});

function newRecovery(): LimitRecovery {
  return new LimitRecovery({
    store,
    resume: (taskId) => { runner.drive(taskId); },
    autoResume: () => autoResume,
    setTimer: (run, ms) => { const timer = { run, ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { const i = timers.indexOf(timer as never); if (i >= 0) timers.splice(i, 1); },
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'conductor-limit-'));
  store = new SqliteStore(':memory:'); await store.migrate();
  const audit = new AuditLog(store);
  const workspaces = new WorkspaceService(store);
  workspaceId = workspaces.create({ name: 'Test', rootPath: root }).id;
  const permissions = new PermissionService(store, audit);
  registry = new Registry();
  const machine = new TaskStateMachine(store, audit);
  const events = new RecordingTaskEventEmitter();
  const canceller = new TaskCanceller(store, machine, registry, audit);
  const orchestrator = new Orchestrator(store, machine, workspaces, canceller, audit, {
    registry, permissions, emitter: events, maxStepRetries: 0,
    limitResetAt: (adapterId) => limitResetAt(store, adapterId),
  });
  runner = new TaskRunner({ store, orchestrator, stateMachine: machine, permissions, registry, audit, emitter: events,
    onStuck: (task) => { recovery?.observe(task.id); } });
  autoResume = true;
  timers.length = 0;
  recovery = newRecovery();
});
afterEach(() => { recovery?.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); });

function recordQuota(resetsAt: string, usedPercent = 100): void {
  new QuotaRecorder(store).record({ adapterId: 'opencode', sample: { windows: [{ kind: 'session', usedPercent, resetsAt }] } });
}

async function parkedTask(): Promise<string> {
  registry.register(agent('failed'));
  const task = await runner.create({ workspaceId, objective: 'do the thing', agentId: 'opencode' });
  await runner.waitForIdle(task.id);
  return task.id;
}

describe('limitResetAt', () => {
  it('prefers the latest reset among exhausted windows, else the soonest future reset', () => {
    const now = new Date('2030-01-01T00:00:00.000Z');
    const q = new QuotaRecorder(store, () => now);
    q.record({ adapterId: 'codex', sample: { windows: [
      { kind: 'session', usedPercent: 40, resetsAt: '2030-01-01T02:00:00.000Z' },
      { kind: 'weekly', usedPercent: 70, resetsAt: '2030-01-05T00:00:00.000Z' },
    ] } });
    expect(limitResetAt(store, 'codex', now)).toBe('2030-01-01T02:00:00.000Z');
    q.record({ adapterId: 'codex', sample: { windows: [{ kind: 'weekly', remainingPercent: 0, resetsAt: '2030-01-05T00:00:00.000Z' }] } });
    expect(limitResetAt(store, 'codex', now)).toBe('2030-01-05T00:00:00.000Z');
    expect(limitResetAt(store, 'unknown', now)).toBeUndefined();
    expect(limitResetAt(store, 'codex', new Date('2031-01-01T00:00:00.000Z'))).toBeUndefined();
  });
});

describe('LimitRecovery', () => {
  it('parks the thread at a known reset and resumes it automatically when the timer fires', async () => {
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    recordQuota(resetsAt);
    const taskId = await parkedTask();

    expect(store.db.prepare('SELECT state FROM tasks WHERE id=?').get(taskId)).toEqual({ state: 'RECOVERABLE_INTERRUPTION' });
    expect(limitWaitOf(store, taskId)).toEqual({ adapterId: 'opencode', resetsAt });
    expect(recovery!.wait(taskId)).toEqual({ adapterId: 'opencode', resetsAt, autoResume: true });
    expect(recovery!.armed(taskId)).toBe(true);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBeGreaterThan(3_590_000);
    expect(timers[0]!.ms).toBeLessThanOrEqual(3_605_000);

    // The limit resets: the agent works again and the parked step re-runs.
    registry.deregister('opencode');
    const working = agent('succeeded');
    registry.register(working);
    timers[0]!.run();
    await runner.waitForIdle(taskId);

    expect(working.calls.started).toHaveLength(1);
    expect(store.db.prepare('SELECT status FROM task_steps WHERE task_id=?').get(taskId)).toEqual({ status: 'succeeded' });
    expect(limitWaitOf(store, taskId)).toBeUndefined();
  });

  it('re-arms persisted waits on boot', async () => {
    recordQuota(new Date(Date.now() + 60_000).toISOString());
    const taskId = await parkedTask();
    recovery!.dispose();
    timers.length = 0;

    recovery = newRecovery();
    expect(recovery.restore()).toEqual([taskId]);
    expect(timers).toHaveLength(1);
  });

  it('does not resume at the reset when auto-resume is off, but Resume now still works', async () => {
    recordQuota(new Date(Date.now() + 60_000).toISOString());
    const taskId = await parkedTask();
    autoResume = false;
    timers[0]!.run();
    await runner.waitForIdle(taskId);
    expect(limitWaitOf(store, taskId)).toBeDefined();
    expect(recovery!.wait(taskId)?.autoResume).toBe(false);

    registry.deregister('opencode');
    const working = agent('succeeded');
    registry.register(working);
    recovery!.resumeNow(taskId);
    await runner.waitForIdle(taskId);
    expect(working.calls.started).toHaveLength(1);
    expect(() => { recovery!.resumeNow(taskId); }).toThrow(/not waiting/);
  });

  it('skips the automatic resume when a newer message replaced the parked turn', async () => {
    recordQuota(new Date(Date.now() + 60_000).toISOString());
    const taskId = await parkedTask();
    const timer = timers[0]!;
    // A follow-up row in the same thread, as the composer would create.
    const parent = store.db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId) as Record<string, unknown>;
    store.db.prepare(`INSERT INTO tasks (id, workspace_id, objective, acceptance_criteria, state, context_refs, thread_id, parent_task_id, created_at, updated_at)
      VALUES ('00000000-0000-4000-8000-000000000001', ?, 'next', '[]', 'COMPLETED', '[]', ?, ?, '2999-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z')`)
      .run(parent['workspace_id'], parent['thread_id'] ?? taskId, taskId);
    timer.run();
    await runner.waitForIdle(taskId);
    expect(runner.isRunning(taskId)).toBe(false);
    expect(limitWaitOf(store, taskId)).toBeDefined();
  });

  it('fails as before (no wait) when the reset time is unknown', async () => {
    const taskId = await parkedTask();
    expect(limitWaitOf(store, taskId)).toBeUndefined();
    expect(timers).toHaveLength(0);
  });
});
