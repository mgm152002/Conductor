import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { AuditLog } from '@main/domain/audit-log';
import { PermissionService } from '@main/domain/permission-service';
import { Registry } from '@main/registry/registry';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import { TaskCanceller } from '@main/orchestrator/cancellation';
import { Orchestrator } from '@main/orchestrator/orchestrator';
import { TaskRunner } from '@main/orchestrator/task-runner';
import { evidenceEvaluator } from '@main/orchestrator/evidence-evaluator';
import { RecordingTaskEventEmitter } from '@main/orchestrator/event-emitter';
import { AgentQuestionBroker } from '@main/orchestrator/agent-questions';
import { ModelCatalogService } from '@main/agents/model-catalog';
import { SubagentService } from '@main/orchestrator/subagent-service';
import { FakeAdapter } from '../fakes/fake-adapter';
import { capChildPermissionProfile, MAX_DELEGATION_DEPTH } from '@shared/delegation';
import { buildTimeline } from '../../src/renderer/lib/timeline';
import type { TaskDetails } from '@shared/task-view';

const stores: SqliteStore[] = [];
const roots: string[] = [];
const services: SubagentService[] = [];

afterEach(() => {
  for (const s of services.splice(0)) s.close();
  for (const s of stores.splice(0)) s.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

async function setup(adapterBehavior?: { reply?: string; delayMs?: number }) {
  const root = mkdtempSync(join(tmpdir(), 'conductor-subagent-'));
  roots.push(root);
  const store = new SqliteStore(':memory:');
  stores.push(store);
  await store.migrate();

  const workspaces = new WorkspaceService(store);
  const workspace = workspaces.create({ name: 'TestRepo', rootPath: root });
  const audit = new AuditLog(store);
  const permissions = new PermissionService(store, audit);
  permissions.grant({ subject: { type: 'agent', id: 'orchestrator' }, profile: 'assisted_execution' });

  const registry = new Registry();
  const reply = adapterBehavior?.reply ?? 'Subagent result ready.';
  const fake = new FakeAdapter({
    record: {
      id: 'claude-code',
      name: 'Claude Code',
      available: true,
      capabilities: [
        { id: 'objective.fulfill', title: 'Fulfill objective', inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, streaming: true, cancellable: true, resumable: false, requiredPermissions: [] },
        { id: 'objective.fulfill.claude-code', title: 'Fulfill via Claude Code', inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, streaming: true, cancellable: true, resumable: false, requiredPermissions: [] },
      ],
    },
    script: {
      ...(adapterBehavior?.delayMs !== undefined ? { streamDelayMs: adapterBehavior.delayMs } : {}),
      events: [{ kind: 'stdout', data: reply }],
      result: { status: 'succeeded', output: reply },
    },
  });
  registry.register(fake);

  const stateMachine = new TaskStateMachine(store, audit);
  const canceller = new TaskCanceller(store, stateMachine, registry, audit);
  const emitter = new RecordingTaskEventEmitter();
  const questions = new AgentQuestionBroker();
  const catalogs = new ModelCatalogService(registry);

  const orchestrator = new Orchestrator(store, stateMachine, workspaces, canceller, audit, {
    registry, permissions, emitter, maxStepRetries: 0, criterionEvaluator: evidenceEvaluator(store),
    executionInput: (task) => ({ objective: task.objective, rootPath: root, mode: 'assisted_execution' }),
  });

  const runner = new TaskRunner({ store, orchestrator, stateMachine, permissions, registry, audit, emitter });
  const events: Array<{ parentThreadKey: string; childThreadKey: string; delegationId: string }> = [];
  const recordedLogs: Array<{ taskId: string; payload: Record<string, unknown> }> = [];

  const subagents = new SubagentService({
    store,
    registry,
    permissions,
    questions,
    catalogs,
    getTask: (id) => stateMachine.getTask(id),
    getRunner: () => runner,
    cancelTask: (id) => orchestrator.cancelTask(id),
    emitChanged: (ev) => { events.push(ev); },
    recordParentEvent: (taskId, payload) => { recordedLogs.push({ taskId, payload }); },
  });
  services.push(subagents);

  return { root, store, workspace, stateMachine, runner, subagents, events, recordedLogs };
}

async function mcpRpc(url: string, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).pop()!;
    return JSON.parse(data) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

describe('SubagentService (T3-style dynamic delegation)', () => {
  it('caps child permission profiles at parent mode', () => {
    expect(capChildPermissionProfile('read_only', 'trusted_automation')).toBe('read_only');
    expect(capChildPermissionProfile('assisted_execution', 'trusted_automation')).toBe('assisted_execution');
    expect(capChildPermissionProfile('assisted_execution', 'read_only')).toBe('read_only');
    expect(capChildPermissionProfile('trusted_automation', undefined)).toBe('trusted_automation');
  });

  it('exposes orchestrator_capabilities, delegate_task, task_status, and task_cancel over MCP', async () => {
    const { root, workspace, runner, subagents } = await setup();
    const parent = await runner.create({ workspaceId: workspace.id, objective: 'Parent task', agentId: 'claude-code' });
    await runner.waitForIdle(parent.id);

    const session = await subagents.openMcpSession({
      parentTask: parent,
      parentRootPath: root,
      parentMode: 'assisted_execution',
      parentAgentId: 'claude-code',
    });

    const list = await mcpRpc(session.url, 'tools/list');
    const toolNames = ((list['result'] as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
    expect(toolNames).toEqual(['orchestrator_capabilities', 'delegate_task', 'task_status', 'task_cancel']);

    const caps = await mcpRpc(session.url, 'tools/call', { name: 'orchestrator_capabilities', arguments: {} });
    const capsBody = JSON.parse(((caps['result'] as { content: Array<{ text: string }> }).content[0]!).text) as {
      allowedPermissionProfiles: string[];
      agents: Array<{ agentId: string; models: Array<{ id: string }> }>;
    };
    expect(capsBody.allowedPermissionProfiles).toEqual(['read_only', 'assisted_execution']);
    expect(capsBody.agents.some((a) => a.agentId === 'claude-code' && a.models.some((m) => m.id === 'sonnet'))).toBe(true);

    session.dispose();
  });

  it('delegates an async child, tracks lineage, and reports status + summary', async () => {
    const { root, workspace, runner, subagents, stateMachine, recordedLogs } = await setup({ reply: 'Found 3 bugs.' });
    const parent = await runner.create({ workspaceId: workspace.id, objective: 'Audit codebase', agentId: 'claude-code' });
    await runner.waitForIdle(parent.id);

    const session = await subagents.openMcpSession({
      parentTask: parent,
      parentRootPath: root,
      parentMode: 'assisted_execution',
      parentAgentId: 'claude-code',
    });

    const delegated = await mcpRpc(session.url, 'tools/call', {
      name: 'delegate_task',
      arguments: {
        task: 'Search for bugs in auth',
        title: 'Auth bug audit',
        role: 'research',
        isolation: 'shared',
        mode: 'async',
      },
    });
    const payload = JSON.parse(((delegated['result'] as { content: Array<{ text: string }> }).content[0]!).text) as {
      taskId: string;
      childThreadKey: string;
      workState: string;
    };
    expect(payload.taskId).toMatch(/^sub_/);
    expect(payload.workState).toBe('working');
    expect(recordedLogs).toHaveLength(1);
    expect(recordedLogs[0]!.payload['kind']).toBe('delegation');

    await runner.waitForIdle(payload.childThreadKey);
    const childTask = stateMachine.getTask(payload.childThreadKey)!;
    subagents.onTaskChanged(childTask);

    const status = await mcpRpc(session.url, 'tools/call', { name: 'task_status', arguments: { taskId: payload.taskId } });
    const statusBody = JSON.parse(((status['result'] as { content: Array<{ text: string }> }).content[0]!).text) as {
      workState: string;
      summary: string;
    };
    expect(statusBody.workState).toBe('result_available');
    expect(statusBody.summary).toContain('Found 3 bugs.');

    const parentLineage = subagents.lineage(parent.threadId ?? parent.id);
    expect(parentLineage.children).toHaveLength(1);
    expect(parentLineage.children[0]!.title).toBe('Auth bug audit');
    expect(parentLineage.children[0]!.role).toBe('research');

    const childLineage = subagents.lineage(payload.childThreadKey);
    expect(childLineage.parent?.parentThreadKey).toBe(parent.threadId ?? parent.id);
    expect(subagents.allChildThreadKeys().has(payload.childThreadKey)).toBe(true);

    session.dispose();
  });

  it('cancels a running child via task_cancel', async () => {
    const { root, workspace, runner, subagents } = await setup({ delayMs: 2500 });
    const parent = await runner.create({ workspaceId: workspace.id, objective: 'Parent', agentId: 'claude-code' });
    await runner.waitForIdle(parent.id);

    const session = await subagents.openMcpSession({
      parentTask: parent,
      parentRootPath: root,
      parentMode: 'assisted_execution',
      parentAgentId: 'claude-code',
    });

    const delegated = await mcpRpc(session.url, 'tools/call', {
      name: 'delegate_task',
      arguments: { task: 'Long running task', title: 'Slow worker', mode: 'async' },
    });
    const { taskId } = JSON.parse(((delegated['result'] as { content: Array<{ text: string }> }).content[0]!).text) as { taskId: string };

    const cancelled = await mcpRpc(session.url, 'tools/call', { name: 'task_cancel', arguments: { taskId } });
    const body = JSON.parse(((cancelled['result'] as { content: Array<{ text: string }> }).content[0]!).text) as { workState: string };
    expect(body.workState).toBe('cancelled');

    session.dispose();
  });

  it('enforces MAX_DELEGATION_DEPTH to prevent runaway nesting', async () => {
    const { root, store, workspace, runner, subagents } = await setup();
    const parent = await runner.create({ workspaceId: workspace.id, objective: 'Deep child', agentId: 'claude-code' });
    await runner.waitForIdle(parent.id);

    // Seed parent as already at MAX_DELEGATION_DEPTH.
    store.db.prepare(`
      INSERT INTO delegated_tasks (id, parent_task_id, parent_thread_key, child_task_id, child_thread_key, workspace_id, title, role, isolation, mode, depth, created_at)
      VALUES ('sub_seed', ?, ?, ?, ?, ?, 'Seed', 'general', 'shared', 'async', ?, ?)
    `).run(parent.id, 'root-key', parent.id, parent.threadId ?? parent.id, workspace.id, MAX_DELEGATION_DEPTH, new Date().toISOString());

    const session = await subagents.openMcpSession({
      parentTask: parent,
      parentRootPath: root,
      parentMode: 'assisted_execution',
      parentAgentId: 'claude-code',
    });

    const res = await mcpRpc(session.url, 'tools/call', { name: 'delegate_task', arguments: { task: 'Too deep' } });
    const body = JSON.parse(((res['result'] as { content: Array<{ text: string }> }).content[0]!).text) as { error?: string };
    expect(body.error).toContain('Maximum subagent nesting depth');

    session.dispose();
  });

  it('renders delegation log events as inline delegation cards in the timeline', async () => {
    const { workspace, runner } = await setup();
    const parent = await runner.create({ workspaceId: workspace.id, objective: 'Build feature', agentId: 'claude-code' });
    await runner.waitForIdle(parent.id);

    const details: TaskDetails = {
      task: parent,
      steps: [],
      artifacts: [],
      attachments: [],
      approvals: [],
      verification: null,
      events: [{
        id: 'ev-1',
        taskId: parent.id,
        kind: 'log',
        payload: {
          kind: 'delegation',
          delegationId: 'sub_abc123',
          childTaskId: 'child-1',
          childThreadKey: 'child-1',
          title: 'Review API types',
          role: 'review',
          agentName: 'Claude Code',
          model: 'sonnet',
          isolation: 'worktree',
          mode: 'async',
        },
        createdAt: new Date().toISOString(),
      }],
    };
    const items = buildTimeline(parent, details);
    const card = items.find((i) => i.kind === 'delegation');
    expect(card).toMatchObject({
      kind: 'delegation',
      delegationId: 'sub_abc123',
      title: 'Review API types',
      role: 'review',
      agentName: 'Claude Code',
      model: 'sonnet',
      isolation: 'worktree',
    });
  });
});
