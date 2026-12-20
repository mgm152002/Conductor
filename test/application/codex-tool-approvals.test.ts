import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { PermissionService } from '@main/domain/permission-service';
import { AuditLog } from '@main/domain/audit-log';
import { Registry } from '@main/registry/registry';
import { CliRegistrar } from '@main/catalog/registrar';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import { TaskCanceller } from '@main/orchestrator/cancellation';
import { Orchestrator } from '@main/orchestrator/orchestrator';
import { TaskRunner } from '@main/orchestrator/task-runner';
import { evidenceEvaluator } from '@main/orchestrator/evidence-evaluator';
import { RecordingTaskEventEmitter } from '@main/orchestrator/event-emitter';
import { ToolApprovalBroker } from '@main/orchestrator/tool-approvals';
import { replyFor, codexSessionId } from '@main/orchestrator/thread-context';
import { approvalPolicyFor, CodexAppServerAdapter, execItem } from '@main/adapters/codex-app-server-adapter';
import { responseText } from '@main/adapters/objective-cli-adapter';

const FIXTURE = resolve(__dirname, '../fixtures/codex-app-server-fixture.mjs');
let root: string | undefined;
let store: SqliteStore | undefined;
afterEach(() => { store?.close(); if (root) rmSync(root, { recursive: true, force: true }); });

async function setup() {
  root = mkdtempSync(join(tmpdir(), 'conductor-appserver-'));
  const binary = join(root, 'codex');
  writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
  chmodSync(binary, 0o755);
  store = new SqliteStore(':memory:');
  await store.migrate();
  const s = store;
  const workspaces = new WorkspaceService(s);
  const workspace = workspaces.create({ name: 'W', rootPath: root });
  const audit = new AuditLog(s);
  const permissions = new PermissionService(s, audit);
  permissions.grant({ subject: { type: 'agent', id: 'orchestrator' }, profile: 'assisted_execution' });
  const registry = new Registry();
  const changes: string[] = [];
  const broker = new ToolApprovalBroker(s, permissions, (taskId) => { changes.push(taskId); });
  new CliRegistrar(registry, undefined, undefined, (request, signal) => broker.request(request, signal))
    .ensureRegistered({ id: 'codex', displayName: 'Codex', candidateBinaryNames: [binary], installMethod: { kind: 'unconfigured' } }, binary);
  const machine = new TaskStateMachine(s, audit);
  const canceller = new TaskCanceller(s, machine, registry, audit);
  const emitter = new RecordingTaskEventEmitter();
  const rootPath = root;
  const orchestrator = new Orchestrator(s, machine, workspaces, canceller, audit, {
    registry, permissions, emitter, maxStepRetries: 0, criterionEvaluator: evidenceEvaluator(s),
    executionInput: (task) => ({ objective: task.objective, rootPath, mode: 'assisted_execution' }),
  });
  const runner = new TaskRunner({ store: s, orchestrator, stateMachine: machine, permissions, registry, audit, emitter, toolApprovals: broker });
  return { s, runner, machine, permissions, workspace, broker, changes };
}

async function waitForApproval(permissions: PermissionService, taskId: string) {
  for (let i = 0; i < 200; i += 1) {
    const pending = permissions.pendingApprovals(taskId);
    if (pending.length > 0) return pending[0]!;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('no approval requested');
}

describe('Codex over app-server with per-tool-call approvals', () => {
  it('delivers attachment manifests, extracted text, and local images to the turn', async () => {
    root = mkdtempSync(join(tmpdir(), 'conductor-appserver-attachments-'));
    const binary = join(root, 'codex');
    writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${FIXTURE}" "$@"\n`);
    chmodSync(binary, 0o755);
    const imagePath = join(root, 'chart.png');
    const pdfPath = join(root, 'report.pdf');
    writeFileSync(imagePath, 'image bytes');
    writeFileSync(pdfPath, 'pdf bytes');
    const adapter = new CodexAppServerAdapter(
      { id: 'codex', name: 'Codex', command: binary, capabilities: [] },
      async () => 'decline',
    );
    const base = { sizeBytes: 11, sha256: 'a'.repeat(64), createdAt: '2026-10-26T00:00:00Z' };
    const handle = await adapter.start({
      objective: 'inspect attachments', rootPath: root, mode: 'read_only', models: { codex: 'gpt-good' },
      attachments: [
        { ...base, id: 'image-1', name: 'chart.png', kind: 'image', mimeType: 'image/png', path: imagePath },
        { ...base, id: 'pdf-1', name: 'report.pdf', kind: 'pdf', mimeType: 'application/pdf', path: pdfPath, extractedText: 'Revenue rose 18 percent.', pageCount: 2 },
      ],
    });
    let reply = '';
    for await (const event of adapter.stream(handle)) {
      if (event.kind === 'stdout' && typeof event.data === 'string') reply += responseText(event.data);
    }
    expect(await adapter.await(handle)).toMatchObject({ status: 'succeeded' });
    expect(JSON.parse(reply)).toEqual({
      inputTypes: ['text', 'localImage'],
      imagePaths: [imagePath],
      attachmentPaths: [imagePath, pdfPath],
      attachmentContents: [{ name: 'report.pdf', kind: 'pdf', text: 'Revenue rose 18 percent.' }],
    });
  });

  it('reads the current quota snapshot when a session starts', async () => {
    // `setup` writes the fake codex binary at the temp root.
    await setup();
    const adapter = new CodexAppServerAdapter(
      { id: 'codex', name: 'Codex', command: join(root!, 'codex'), capabilities: [] },
      async () => 'decline',
    );
    const handle = await adapter.start({ objective: 'make notes', rootPath: root!, mode: 'read_only', models: { codex: 'gpt-good' } });
    let quota: unknown;
    for await (const event of adapter.stream(handle)) {
      if (event.kind !== 'log') continue;
      const data = event.data as { quota?: unknown } | null;
      if (data !== null && typeof data === 'object' && data.quota !== undefined) quota = data.quota;
    }
    expect(await adapter.await(handle)).toMatchObject({ status: 'succeeded' });
    expect(quota).toMatchObject({
      source: 'codex',
      windows: [
        { kind: 'session', usedPercent: 25, remainingPercent: 75 },
        { kind: 'weekly', usedPercent: 60, remainingPercent: 40 },
      ],
    });
  }, 30_000);

  it('starts without an up-front approval and asks only when Codex runs a command', async () => {
    const { s, runner, machine, permissions, workspace } = await setup();
    const task = await runner.create({ workspaceId: workspace.id, objective: 'make notes', acceptanceCriteria: ['contains: decision=accept'] });
    const approval = await waitForApproval(permissions, task.id);
    // The task is already running Codex; the request is for the specific command.
    expect(machine.getTask(task.id)?.state).toBe('RUNNING');
    expect(approval.summary).toContain('Codex wants to run a command');
    expect(approval.summary).toContain('touch notes.txt');
    expect(approval.requirements).toEqual([{ kind: 'command_exec', scope: 'touch notes.txt' }]);

    await runner.resolveApproval({ approvalId: approval.id, decision: 'approved' });
    await runner.waitForIdle(task.id);
    expect(machine.getTask(task.id)?.state).toBe('COMPLETED');
    // Fell back from the rejected default model to one the account offers.
    expect(replyFor(s, task.id)).toBe('decision=accept model=gpt-good prompt=make notes');
    expect(codexSessionId(s, task.id)).toBe('0b9c3d1e-7a2f-4c1b-9e8d-aaaaaaaaaaaa');
  }, 30_000);

  it('declines only that action when the user denies it; the task continues', async () => {
    const { s, runner, machine, permissions, workspace } = await setup();
    const task = await runner.create({ workspaceId: workspace.id, objective: 'make notes', acceptanceCriteria: ['contains: decision=decline'] });
    const approval = await waitForApproval(permissions, task.id);
    await runner.resolveApproval({ approvalId: approval.id, decision: 'denied' });
    await runner.waitForIdle(task.id);
    expect(machine.getTask(task.id)?.state).toBe('COMPLETED');
    expect(replyFor(s, task.id)).toContain('decision=decline');
  }, 30_000);

  it('expires an open tool approval when the task is cancelled', async () => {
    const { runner, permissions, workspace, machine } = await setup();
    const task = await runner.create({ workspaceId: workspace.id, objective: 'make notes' });
    const approval = await waitForApproval(permissions, task.id);
    await machine; // keep reference
    await (runner as unknown as { deps: { orchestrator: Orchestrator } }).deps.orchestrator.cancelTask(task.id);
    await runner.waitForIdle(task.id);
    expect(permissions.getApproval(approval.id)?.status).toBe('expired');
    expect(machine.getTask(task.id)?.state).toBe('CANCELLED');
  }, 30_000);

  it.each(['modern', 'legacy'])('lets trusted Codex workflow steps authorize a Drive write over the %s protocol', async (protocol) => {
    await setup();
    const approver = vi.fn(async () => 'decline' as const);
    const adapter = new CodexAppServerAdapter(
      { id: 'codex', name: 'Codex', command: join(root!, 'codex'), capabilities: [] },
      approver,
    );
    const handle = await adapter.start({
      objective: `test MCP approval ${protocol}`, rootPath: root!, mode: 'trusted_automation', sandboxOnly: true,
      sandboxQuestions: false, taskId: 'workflow-task', stepId: 'workflow-step', models: { codex: 'gpt-good' },
    });
    const { output, result } = await collectReply(adapter, handle);
    expect(result.status).toBe('succeeded');
    expect(output).toContain('Created folder: Applications');
    expect(approver).not.toHaveBeenCalled();
  });

  it('routes a connector configured to always ask to the approval broker, even in trusted automation', async () => {
    await setup();
    const approver = vi.fn(async () => 'decline' as const);
    const adapter = new CodexAppServerAdapter(
      { id: 'codex', name: 'Codex', command: join(root!, 'codex'), capabilities: [] },
      approver,
    );
    const handle = await adapter.start({
      objective: 'test MCP approval explicit', rootPath: root!, mode: 'trusted_automation', sandboxOnly: true,
      taskId: 'workflow-task', stepId: 'workflow-step', models: { codex: 'gpt-good' },
    });
    const { output, result } = await collectReply(adapter, handle);
    expect(result.status).toBe('succeeded');
    expect(output).toContain('user rejected MCP tool call');
    expect(approver).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'workflow-task', stepId: 'workflow-step', kind: 'permissions', summary: expect.stringContaining('createFolder'),
    }), expect.any(AbortSignal));
  });

  it('applies and remembers an Assisted execution approval through the Conductor broker', async () => {
    const { s, runner, machine, permissions, workspace } = await setup();
    const task = await runner.create({ workspaceId: workspace.id, objective: 'test MCP approval modern' });
    const approval = await waitForApproval(permissions, task.id);
    expect(approval.summary).toContain('createFolder');
    expect(approval.requirements).toEqual([{ kind: 'external_comm' }]);
    await runner.resolveApproval({ approvalId: approval.id, decision: 'approved', remember: true });
    await runner.waitForIdle(task.id);
    expect(machine.getTask(task.id)?.state).toBe('COMPLETED');
    expect(replyFor(s, task.id)).toBe('persistence=session');
  });

  it('does not treat a regular MCP form as a tool approval', async () => {
    await setup();
    const approver = vi.fn(async () => 'accept' as const);
    const adapter = new CodexAppServerAdapter(
      { id: 'codex', name: 'Codex', command: join(root!, 'codex'), capabilities: [] },
      approver,
    );
    const handle = await adapter.start({
      objective: 'test MCP approval and form', rootPath: root!, mode: 'trusted_automation', sandboxOnly: true,
      taskId: 'workflow-task', stepId: 'workflow-step', models: { codex: 'gpt-good' },
    });
    const { output } = await collectReply(adapter, handle);
    expect(output).toContain('Created folder: Applications');
    expect(output).toContain('form=decline');
    expect(approver).not.toHaveBeenCalled();
  });
});

async function collectReply(adapter: CodexAppServerAdapter, handle: Awaited<ReturnType<CodexAppServerAdapter['start']>>) {
  let output = '';
  for await (const event of adapter.stream(handle)) {
    if (event.kind === 'stdout' && typeof event.data === 'string') output += event.data;
  }
  return { output, result: await adapter.await(handle) };
}

describe('app-server mapping', () => {
  it('maps profiles to sandbox and approval policy', () => {
    expect(approvalPolicyFor('read_only')).toEqual({ sandbox: 'read-only', approvalPolicy: 'never' });
    expect(approvalPolicyFor('assisted_execution')).toEqual({ sandbox: 'workspace-write', approvalPolicy: 'untrusted' });
    expect(approvalPolicyFor('trusted_automation')).toEqual({
      sandbox: 'danger-full-access',
      approvalPolicy: { granular: { sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false } },
    });
    expect(approvalPolicyFor('trusted_automation', false, true)).toEqual({
      sandbox: 'workspace-write',
      approvalPolicy: { granular: { sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false } },
    });
    expect(approvalPolicyFor('read_only', true)).toEqual({ sandbox: 'workspace-write', approvalPolicy: 'untrusted' });
  });
  it('translates items to the exec JSONL shape', () => {
    expect(execItem({ type: 'agentMessage', id: 'a', text: 'hi' })).toEqual({ id: 'a', type: 'agent_message', text: 'hi' });
    expect(execItem({ type: 'commandExecution', id: 'c', command: 'ls', status: 'completed', exitCode: 0, aggregatedOutput: 'x' }))
      .toEqual({ id: 'c', type: 'command_execution', command: 'ls', aggregated_output: 'x', exit_code: 0, status: 'completed' });
    expect(execItem({ type: 'fileChange', id: 'f', status: 'completed', changes: [{ path: 'a.ts', kind: { type: 'add' } }] }))
      .toEqual({ id: 'f', type: 'file_change', status: 'completed', changes: [{ path: 'a.ts', kind: 'add' }] });
  });
});
