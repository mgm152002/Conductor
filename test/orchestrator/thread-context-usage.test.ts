import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { PermissionService } from '@main/domain/permission-service';
import { AuditLog } from '@main/domain/audit-log';
import { Registry } from '@main/registry/registry';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import { TaskCanceller } from '@main/orchestrator/cancellation';
import { Orchestrator } from '@main/orchestrator/orchestrator';
import { TaskQueries } from '@main/orchestrator/task-queries';
import { DiskManagedStorage } from '@main/storage/managed-storage';
import { UsageRecorder } from '@main/usage/usage';
import { ChatService } from '@main/domain/chat-service';
import type { AgentAdapter, AdapterResult, AdapterSessionHandle, AdapterStreamEvent } from '@shared/adapter';

const dirs: string[] = [];
const stores: SqliteStore[] = [];

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'conductor-thread-ctx-'));
  dirs.push(root);
  const store = new SqliteStore(':memory:');
  await store.migrate();
  stores.push(store);
  const audit = new AuditLog(store);
  const permissions = new PermissionService(store, audit);
  const registry = new Registry();
  const machine = new TaskStateMachine(store, audit);
  const workspaces = new WorkspaceService(store);
  const ws = workspaces.create({ name: 'repo', rootPath: root });
  const canceller = new TaskCanceller(store, machine, registry, audit);
  const orchestrator = new Orchestrator(store, machine, workspaces, canceller, audit);
  const storage = new DiskManagedStorage(join(root, 'blobs'));
  const queries = new TaskQueries(
    store,
    orchestrator,
    permissions,
    storage,
    undefined,
    undefined,
    undefined,
    undefined,
    (model) => (model === 'custom-model' ? 512_000 : undefined),
  );
  return { root, store, registry, orchestrator, queries, ws };
}

function insertTask(
  store: SqliteStore,
  workspaceId: string,
  opts: { id: string; threadId: string; parentTaskId?: string; createdAt: string; runOptions?: Record<string, unknown> },
): void {
  store.db.prepare(
    `INSERT INTO tasks (id, workspace_id, thread_id, parent_task_id, objective, state, acceptance_criteria, run_options, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'work', 'COMPLETED', '[]', ?, ?, ?)`,
  ).run(opts.id, workspaceId, opts.threadId, opts.parentTaskId ?? null, JSON.stringify(opts.runOptions ?? {}), opts.createdAt, opts.createdAt);
}

describe('thread-wide context usage', () => {
  it('inherits context from an earlier turn in the same thread and resets after /clear', async () => {
    const { store, queries, ws } = await setup();
    const t1 = randomUUID();
    const t2 = randomUUID();
    const t3 = randomUUID();
    const t4 = randomUUID();
    insertTask(store, ws.id, { id: t1, threadId: t1, createdAt: '2026-01-01T00:00:01.000Z' });
    insertTask(store, ws.id, { id: t2, threadId: t1, parentTaskId: t1, createdAt: '2026-01-01T00:00:02.000Z' });
    insertTask(store, ws.id, { id: t3, threadId: t1, parentTaskId: t2, createdAt: '2026-01-01T00:00:03.000Z', runOptions: { contextBoundary: 'clear' } });
    insertTask(store, ws.id, { id: t4, threadId: t1, parentTaskId: t3, createdAt: '2026-01-01T00:00:04.000Z' });

    const stepId = randomUUID();
    store.db.prepare(
      `INSERT INTO task_steps (id, task_id, ordinal, description, depends_on, status, assigned_adapter_id, execution_input)
       VALUES (?, ?, 0, 'step', '[]', 'succeeded', 'antigravity', ?)`,
    ).run(stepId, t1, JSON.stringify({ models: { antigravity: 'custom-model' } }));
    store.db.prepare(
      `INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at)
       VALUES (?, ?, ?, 'stream', ?, '2026-01-01T00:00:01.500Z')`,
    ).run(randomUUID(), t1, stepId, JSON.stringify({ kind: 'log', data: { context: { usedTokens: 42_000 } }, at: '2026-01-01T00:00:01.500Z' }));

    // Turn 2 has no events yet, so it inherits Turn 1's context and resolves the window size.
    expect(queries.details(t2).context).toEqual({
      usedTokens: 42_000,
      windowTokens: 512_000,
      adapterId: 'antigravity',
      at: '2026-01-01T00:00:01.500Z',
    });

    // Turn 4 comes after a /clear boundary on Turn 3, so Turn 1's context is not carried across.
    expect(queries.details(t4).context).toBeUndefined();
  });

  it('falls back to agent_usage when no explicit context event was emitted', async () => {
    const { store, queries, ws } = await setup();
    const t1 = randomUUID();
    insertTask(store, ws.id, { id: t1, threadId: t1, createdAt: '2026-01-01T00:00:01.000Z' });
    new UsageRecorder(store).record({
      sessionId: 'sess-1',
      taskId: t1,
      adapterId: 'antigravity',
      sample: { model: 'gemini-3-pro', inputTokens: 18_000, outputTokens: 2_000, totalTokens: 20_000 },
    });

    const ctx = queries.details(t1).context;
    expect(ctx).toMatchObject({
      usedTokens: 20_000,
      windowTokens: 1_000_000,
      adapterId: 'antigravity',
    });
  });

  it('tracks live and persisted context usage in Casual Chat threads', async () => {
    const { root, store, registry } = await setup();
    const adapter: AgentAdapter = {
      record: {
        id: 'antigravity',
        name: 'Antigravity',
        version: '1.0.0',
        class: 'local_cli_agent',
        available: true,
        config: {},
        capabilities: [{ id: 'objective.fulfill', title: 'Chat', inputSchema: {}, outputSchema: {}, streaming: true, cancellable: true, resumable: false, requiredPermissions: [] }],
      },
      async start(): Promise<AdapterSessionHandle> {
        return { sessionId: 's1', adapterId: 'antigravity', resumable: false };
      },
      async *stream(): AsyncIterable<AdapterStreamEvent> {
        yield { sequence: 1, kind: 'log', data: { context: { usedTokens: 12_500 } }, at: '2026-01-01T00:00:01.000Z' };
        yield { sequence: 2, kind: 'log', data: { usage: { inputTokens: 12_000, outputTokens: 500, totalTokens: 12_500, model: 'gemini-3-pro' } }, at: '2026-01-01T00:00:01.000Z' };
        yield { sequence: 3, kind: 'stdout', data: 'Hello!', at: '2026-01-01T00:00:02.000Z' };
      },
      async await(): Promise<AdapterResult> { return { status: 'succeeded', exitCode: 0 }; },
      async cancel(): Promise<void> {},
      async probeLiveness() { return true; },
    };
    registry.register(adapter);

    const updates: Array<number | undefined> = [];
    const chat = new ChatService(store, registry, join(root, 'chat-sandbox'), (snap) => {
      if (snap.context !== undefined) updates.push(snap.context.usedTokens);
    });

    const initial = await chat.send({ content: 'Hi', agentId: 'antigravity' });
    await new Promise((r) => setTimeout(r, 50));
    const finished = chat.get(initial.thread.id);
    expect(finished.context).toMatchObject({
      usedTokens: 12_500,
      windowTokens: 1_000_000,
      adapterId: 'antigravity',
    });
    expect(updates).toContain(12_500);

    // A fresh ChatService instance (simulating app restart) still recovers context from chat_usage.
    const reloaded = new ChatService(store, registry, join(root, 'chat-sandbox'));
    expect(reloaded.get(initial.thread.id).context).toMatchObject({
      usedTokens: 12_500,
      windowTokens: 1_000_000,
      adapterId: 'antigravity',
    });
  });
});
