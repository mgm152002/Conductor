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
import { ResumeCenter } from '@main/orchestrator/resume-center';
import { TaskQueries } from '@main/orchestrator/task-queries';
import { RunResolver, capPermission, parseRunOptions } from '@main/agents/run-resolver';
import { continuableAfterRestart, continueAfterRestart } from '@main/orchestrator/restart-continuation';
import { DiskManagedStorage } from '@main/storage/managed-storage';
import type { CapabilityDescriptor } from '@shared/adapter';
import { makeFakeAdapter } from '../fakes/fake-adapter';

let store: SqliteStore;
let audit: AuditLog;
let registry: Registry;
let machine: TaskStateMachine;
let orchestrator: Orchestrator;
let permissions: PermissionService;
let workspaceId: string;
let root: string;

const capability = (id: string): CapabilityDescriptor => ({
  id: `objective.fulfill.${id}`, title: id, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
  streaming: true, cancellable: true, resumable: false, requiredPermissions: [],
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'conductor-runtime-'));
  store = new SqliteStore(':memory:'); await store.migrate();
  audit = new AuditLog(store);
  const workspaces = new WorkspaceService(store);
  workspaceId = workspaces.create({ name: 'Test', rootPath: root }).id;
  permissions = new PermissionService(store, audit);
  registry = new Registry();
  machine = new TaskStateMachine(store, audit);
  const canceller = new TaskCanceller(store, machine, registry, audit);
  orchestrator = new Orchestrator(store, machine, workspaces, canceller, audit, { registry, permissions, maxStepRetries: 0 });
});
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

async function plannedTask(agentId = 'codex', parentTaskId?: string): Promise<string> {
  const task = await orchestrator.createTask({ workspaceId, objective: 'work', ...(parentTaskId !== undefined ? { parentTaskId } : {}) });
  await orchestrator.beginExecution(task.id, {
    steps: [{ id: 'step-1', description: 'Do it', requiredCapability: `objective.fulfill.${agentId}` }],
  });
  return task.id;
}

describe('per-thread permission mode', () => {
  it('parses only known profiles and caps a choice at the global ceiling', () => {
    expect(parseRunOptions({ permissionMode: 'trusted_automation' })).toEqual({ permissionMode: 'trusted_automation' });
    expect(parseRunOptions({ permissionMode: 'root' })).toEqual({});
    expect(capPermission('trusted_automation', 'assisted_execution')).toBe('assisted_execution');
    expect(capPermission('read_only', 'trusted_automation')).toBe('read_only');
  });

  it('uses the thread choice, inherits it in follow-ups, and defaults to the global profile', async () => {
    registry.register(makeFakeAdapter({ record: { id: 'codex', name: 'Codex', capabilities: [capability('codex')] } }));
    const resolver = new RunResolver(store, undefined, undefined);
    const first = await plannedTask();
    expect(resolver.permissionMode({ id: first }, 'assisted_execution')).toBe('assisted_execution');

    resolver.save(first, { permissionMode: 'read_only' });
    expect(resolver.permissionMode({ id: first }, 'assisted_execution')).toBe('read_only');

    // A follow-up without its own choice inherits the parent's mode.
    machine.transition({ taskId: first, to: 'RUNNING' });
    machine.transition({ taskId: first, to: 'VERIFYING' });
    machine.transition({ taskId: first, to: 'COMPLETED' });
    const followUp = await orchestrator.createTask({ workspaceId, objective: 'more', parentTaskId: first });
    resolver.save(followUp.id, { main: { model: 'gpt-5' } }, 'codex');
    expect(resolver.permissionMode(followUp, 'trusted_automation')).toBe('read_only');

    // A choice above a lowered global profile runs at the global profile.
    resolver.save(followUp.id, { permissionMode: 'trusted_automation' });
    expect(resolver.permissionMode(followUp, 'assisted_execution')).toBe('assisted_execution');
  });
});

describe('task view: context usage and limit wait', () => {
  it('reports the latest context usage with its agent and keeps an earlier window size', async () => {
    registry.register(makeFakeAdapter({
      record: { id: 'codex', name: 'Codex', capabilities: [capability('codex')] },
      script: {
        events: [
          { kind: 'log', data: { context: { usedTokens: 1000, windowTokens: 200_000 } } },
          { kind: 'log', data: { message: 'working' } },
          { kind: 'log', data: { context: { usedTokens: 5000 } } },
        ],
        result: { status: 'succeeded' },
      },
    }));
    const taskId = await plannedTask();
    await orchestrator.runSteps(taskId);
    const queries = new TaskQueries(store, orchestrator, permissions, new DiskManagedStorage(join(root, 'blobs')), undefined, undefined, undefined,
      (id) => (id === taskId ? { adapterId: 'codex', resetsAt: '2099-01-01T00:00:00.000Z', autoResume: true } : undefined));
    const details = queries.details(taskId);
    expect(details.context).toMatchObject({ usedTokens: 5000, windowTokens: 200_000, adapterId: 'codex' });
    expect(details.limitWait).toEqual({ adapterId: 'codex', resetsAt: '2099-01-01T00:00:00.000Z', autoResume: true });
  });
});

describe('continue interrupted threads after restart', () => {
  it('continues threads this boot interrupted when their agent can resume, only when enabled', async () => {
    registry.register(makeFakeAdapter({ record: { id: 'codex', name: 'Codex', capabilities: [capability('codex')] } }));
    // Interrupted by the restart: RUNNING with no live session.
    const interrupted = await plannedTask();
    machine.transition({ taskId: interrupted, to: 'RUNNING' });
    // Interrupted earlier for another reason: not continued.
    const earlier = await plannedTask();
    machine.transition({ taskId: earlier, to: 'RUNNING' });
    machine.transition({ taskId: earlier, to: 'RECOVERABLE_INTERRUPTION', eventPayload: { reason: 'crash' } });
    // Its agent is gone: not continued.
    registry.register(makeFakeAdapter({ record: { id: 'opencode', name: 'OpenCode', capabilities: [capability('opencode')] } }));
    const orphan = await plannedTask('opencode');
    machine.transition({ taskId: orphan, to: 'RUNNING' });
    registry.deregister('opencode');
    // Parked on a usage limit: its own timer resumes it.
    const parked = await plannedTask();
    machine.transition({ taskId: parked, to: 'RUNNING' });
    machine.transition({ taskId: parked, to: 'RECOVERABLE_INTERRUPTION', eventPayload: { reason: 'usage-limit', adapterId: 'codex', resetsAt: '2099-01-01T00:00:00.000Z' } });

    // Boot reconciliation runs a little later than the transitions above.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const snapshot = await new ResumeCenter(store, machine, registry, audit).onBoot();
    expect(continuableAfterRestart(store, registry, snapshot)).toEqual([interrupted]);

    const resumed: string[] = [];
    expect(continueAfterRestart({ store, registry, snapshot, enabled: () => false, resume: (id) => { resumed.push(id); } })).toEqual([]);
    expect(resumed).toEqual([]);
    expect(continueAfterRestart({ store, registry, snapshot, enabled: () => true, resume: (id) => { resumed.push(id); } })).toEqual([interrupted]);
    expect(resumed).toEqual([interrupted]);
  });
});
