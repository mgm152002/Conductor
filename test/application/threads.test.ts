import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Task } from '@shared/domain';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { PermissionService } from '@main/domain/permission-service';
import { AuditLog } from '@main/domain/audit-log';
import { Registry } from '@main/registry/registry';
import { CliRegistrar } from '@main/catalog/registrar';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import { TaskCanceller } from '@main/orchestrator/cancellation';
import { Orchestrator, TaskValidationError } from '@main/orchestrator/orchestrator';
import { TaskRunner } from '@main/orchestrator/task-runner';
import { TaskQueries } from '@main/orchestrator/task-queries';
import { evidenceEvaluator } from '@main/orchestrator/evidence-evaluator';
import { RecordingTaskEventEmitter } from '@main/orchestrator/event-emitter';
import { DiskManagedStorage } from '@main/storage/managed-storage';
import { replyFor, resumeTargetFor, threadHistory } from '@main/orchestrator/thread-context';
import { buildObjectiveLaunch } from '@main/adapters/objective-cli-adapter';
import { RunResolver } from '@main/agents/run-resolver';

// A Codex-protocol fixture: prints a thread.started id, then a reply that
// reports whether it was resumed and how many earlier turns it received.
const CODEX_FIXTURE = `#!${process.execPath}
let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{
  const body=JSON.parse(input.split('\\n').slice(1).join('\\n'));
  const i=process.argv.indexOf('resume');
  const resumed=i>=0?process.argv[process.argv.length-2]:'none';
  console.log(JSON.stringify({type:'thread.started',thread_id:'0b9c3d1e-7a2f-4c1b-9e8d-123456789abc'}));
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Reply to '+body.objective+' | resumed='+resumed+' | history='+((body.conversation||[]).length)}}));
});
`;
// A plain-text fixture registered as claude-code: echoes the turn count.
const TEXT_FIXTURE = `#!${process.execPath}
let input='';process.stdin.on('data',d=>input+=d);process.stdin.on('end',()=>{
  const body=JSON.parse(input.split('\\n').slice(1).join('\\n'));
  console.log('Text reply to '+body.objective+' with '+((body.conversation||[]).length)+' earlier turns: '+((body.conversation||[]).map(t=>t.reply).join(' / ')));
});
`;

let root: string | undefined;
let store: SqliteStore | undefined;
afterEach(() => { store?.close(); if (root) rmSync(root, { recursive: true, force: true }); });

async function setup() {
  root = mkdtempSync(join(tmpdir(), 'conductor-threads-'));
  const codex = join(root, 'codex-fixture');
  const text = join(root, 'text-fixture');
  writeFileSync(codex, CODEX_FIXTURE, { mode: 0o755 });
  writeFileSync(text, TEXT_FIXTURE, { mode: 0o755 });
  store = new SqliteStore(':memory:');
  await store.migrate();
  const s = store;
  const workspaces = new WorkspaceService(s);
  const workspace = workspaces.create({ name: 'Threads', rootPath: root });
  const other = workspaces.create({ name: 'Other', rootPath: tmpdir() });
  const audit = new AuditLog(s);
  const permissions = new PermissionService(s, audit);
  const registry = new Registry();
  const registrar = new CliRegistrar(registry);
  registrar.ensureRegistered({ id: 'codex', displayName: 'Codex fixture', candidateBinaryNames: [codex], installMethod: { kind: 'unconfigured' } }, codex);
  registrar.ensureRegistered({ id: 'claude-code', displayName: 'Text fixture', candidateBinaryNames: [text], installMethod: { kind: 'unconfigured' } }, text);
  permissions.grant({ subject: { type: 'agent', id: 'orchestrator' }, profile: 'trusted_automation' });
  const machine = new TaskStateMachine(s, audit);
  const canceller = new TaskCanceller(s, machine, registry, audit);
  const storage = new DiskManagedStorage(join(root, 'blobs'));
  const emitter = new RecordingTaskEventEmitter();
  const rootPath = root;
  const orchestrator = new Orchestrator(s, machine, workspaces, canceller, audit, {
    registry, permissions, storage, emitter, maxStepRetries: 0, criterionEvaluator: evidenceEvaluator(s),
    executionInput: (task: Task, step) => {
      const conversation = threadHistory(s, task);
      const resume = resumeTargetFor(s, task, step.requiredCapability);
      return { objective: task.objective, rootPath, mode: 'trusted_automation', ...(conversation.length ? { conversation } : {}), ...(resume ? { resume } : {}) };
    },
  });
  const runOptions = new RunResolver(s, undefined, undefined);
  const runner = new TaskRunner({ store: s, orchestrator, stateMachine: machine, permissions, registry, audit, emitter, runOptions });
  return { s, runner, machine, orchestrator, workspace, other, runOptions, queries: new TaskQueries(s, orchestrator, permissions, storage) };
}

describe('conversation threads', () => {
  it('shows the chosen agent, planner and finally the last assigned agent in every task summary', async () => {
    const { s, orchestrator, workspace, queries, runOptions } = await setup();
    const task = await orchestrator.createTask({ workspaceId: workspace.id, objective: 'Plan a release' });
    const expectAgent = (agent: string | undefined): void => {
      const current = orchestrator.getTask(task.id);
      expect(current?.lastAdapterId).toBe(agent);
      expect(queries.list({ workspaceId: workspace.id })).toEqual([current]);
      expect(queries.thread(task.id)).toEqual([current]);
      expect(orchestrator.listActive()).toEqual([current]);
    };
    expectAgent(undefined);
    runOptions.save(task.id, {}, 'codex');
    expectAgent('codex');
    s.db.prepare(`INSERT INTO task_plans (task_id, planner_adapter_id, status, created_at, updated_at)
      VALUES (?, 'kiro', 'planning', ?, ?)`).run(task.id, task.createdAt, task.updatedAt);
    expectAgent('kiro');

    // Step order, not insert order, determines the latest assignment. An
    // unassigned final step must not erase the preceding agent's logo.
    const step = s.db.prepare(`INSERT INTO task_steps (id, task_id, ordinal, description, assigned_adapter_id, status)
      VALUES (?, ?, ?, 'Release step', ?, 'pending')`);
    step.run('review', task.id, 1, 'claude-code');
    step.run('build', task.id, 0, 'codex');
    step.run('publish', task.id, 2, null);
    expectAgent('claude-code');
    s.db.prepare("UPDATE task_steps SET assigned_adapter_id = 'remote:mac' WHERE id = 'review'").run();
    expectAgent('remote:mac');
  });

  it('continues a Codex thread by resuming the provider session', async () => {
    const { s, runner, machine, workspace, queries } = await setup();
    const first = await runner.create({ workspaceId: workspace.id, objective: 'first question', agentId: 'codex' });
    await runner.waitForIdle(first.id);
    expect(first.lastAdapterId).toBe('codex');
    expect(machine.getTask(first.id)?.state).toBe('COMPLETED');
    expect(machine.getTask(first.id)?.threadId).toBe(first.id);
    expect(replyFor(s, first.id)).toBe('Reply to first question | resumed=none | history=0');

    const second = await runner.create({ workspaceId: workspace.id, objective: 'follow up', parentTaskId: first.id });
    await runner.waitForIdle(second.id);
    expect(second.lastAdapterId).toBe('codex');
    const done = machine.getTask(second.id)!;
    expect(done.state).toBe('COMPLETED');
    expect(done.threadId).toBe(first.id);
    expect(done.parentTaskId).toBe(first.id);
    // Pinned to the same agent, resumed with the recorded thread id, and the
    // resumed session is not re-sent the earlier turns.
    expect(replyFor(s, second.id)).toBe('Reply to follow up | resumed=0b9c3d1e-7a2f-4c1b-9e8d-123456789abc | history=0');
    expect(queries.thread(first.id).map((t) => t.id)).toEqual([first.id, second.id]);
  });

  it('passes earlier turns as reference when another agent continues the thread', async () => {
    const { s, runner, machine, workspace, queries } = await setup();
    const first = await runner.create({ workspaceId: workspace.id, objective: 'plan the launch', agentId: 'codex' });
    await runner.waitForIdle(first.id);
    const second = await runner.create({ workspaceId: workspace.id, objective: 'summarize it', parentTaskId: first.id, agentId: 'claude-code' });
    await runner.waitForIdle(second.id);
    expect(second.lastAdapterId).toBe('claude-code');
    expect(machine.getTask(second.id)?.state).toBe('COMPLETED');
    expect(queries.list().map((turn) => turn.lastAdapterId)).toEqual(['claude-code', 'codex']);
    expect(queries.thread(first.id).map((turn) => turn.lastAdapterId)).toEqual(['codex', 'claude-code']);
    expect(replyFor(s, second.id)).toBe('Text reply to summarize it with 1 earlier turns: Reply to plan the launch | resumed=none | history=0');
  });

  it('forks a thread: a new thread that carries the turns up to the fork point, without resuming the source session', async () => {
    const { s, runner, machine, workspace, queries } = await setup();
    const first = await runner.create({ workspaceId: workspace.id, objective: 'first question', agentId: 'codex' });
    await runner.waitForIdle(first.id);
    const second = await runner.create({ workspaceId: workspace.id, objective: 'second question', parentTaskId: first.id });
    await runner.waitForIdle(second.id);

    // Fork from the first message: the second turn is not carried over.
    const fork = await runner.create({ workspaceId: workspace.id, objective: 'other direction', parentTaskId: first.id, fork: true });
    await runner.waitForIdle(fork.id);
    const done = machine.getTask(fork.id)!;
    expect(done.state).toBe('COMPLETED');
    expect(done.threadId).toBe(fork.id);
    expect(done.parentTaskId).toBe(first.id);
    expect(threadHistory(s, done).map((turn) => turn.objective)).toEqual(['first question']);
    expect(replyFor(s, fork.id)).toBe('Reply to other direction | resumed=none | history=1');
    // The source thread is untouched; the fork is its own thread.
    expect(queries.thread(first.id).map((t) => t.id)).toEqual([first.id, second.id]);
    expect(queries.thread(fork.id).map((t) => t.id)).toEqual([fork.id]);

    // A follow-up in the fork sees the source turn and the fork's own turn.
    const next = await runner.create({ workspaceId: workspace.id, objective: 'and then', parentTaskId: fork.id, agentId: 'claude-code' });
    await runner.waitForIdle(next.id);
    expect(machine.getTask(next.id)?.threadId).toBe(fork.id);
    expect(threadHistory(s, machine.getTask(next.id)!).map((turn) => turn.objective)).toEqual(['first question', 'other direction']);
  });

  it('inherits parent model and effort on side-thread forks without leaking across agents', async () => {
    const { runner, workspace, runOptions } = await setup();
    const first = await runner.create({
      workspaceId: workspace.id,
      objective: 'main task',
      agentId: 'codex',
      runOptions: { main: { model: 'gpt-5.4', effort: 'high' } },
    });
    await runner.waitForIdle(first.id);

    // Side thread using default ("Same as main thread") inherits agent + model/effort.
    const sameAgentFork = await runner.create({
      workspaceId: workspace.id,
      objective: 'btw status?',
      parentTaskId: first.id,
      fork: true,
    });
    await runner.waitForIdle(sameAgentFork.id);
    expect(runOptions.options(sameAgentFork.id)).toEqual({
      mainAgentId: 'codex',
      main: { model: 'gpt-5.4', effort: 'high' },
    });

    // Side thread explicitly switching to another agent does NOT inherit Codex's model slug.
    const otherAgentFork = await runner.create({
      workspaceId: workspace.id,
      objective: 'btw from claude',
      parentTaskId: first.id,
      fork: true,
      agentId: 'claude-code',
    });
    await runner.waitForIdle(otherAgentFork.id);
    expect(runOptions.options(otherAgentFork.id)).toEqual({
      mainAgentId: 'claude-code',
    });
  });

  it('includes live activity and subagent status in threadHistory for an in-progress parent turn', async () => {
    const { s, workspace } = await setup();
    const now = new Date().toISOString();
    const parentId = '11111111-1111-4111-8111-111111111111';
    const childId = '22222222-2222-4222-8222-222222222222';
    const sideId = '33333333-3333-4333-8333-333333333333';
    s.db.prepare(
      `INSERT INTO tasks (id, workspace_id, objective, acceptance_criteria, state, context_refs, thread_id, parent_task_id, created_at, updated_at)
       VALUES (?, ?, ?, '[]', 'RUNNING', '[]', ?, NULL, ?, ?)`,
    ).run(parentId, workspace.id, 'Redesign subagent UI', parentId, now, now);
    s.db.prepare(
      `INSERT INTO tasks (id, workspace_id, objective, acceptance_criteria, state, context_refs, thread_id, parent_task_id, created_at, updated_at)
       VALUES (?, ?, ?, '[]', 'RUNNING', '[]', ?, NULL, ?, ?)`,
    ).run(childId, workspace.id, 'Build SubagentsPanel', childId, now, now);
    s.db.prepare(
      `INSERT INTO agent_sessions (id, task_id, step_id, adapter_id, status, created_at)
       VALUES ('sess-1', ?, NULL, 'codex', 'live', ?)`,
    ).run(parentId, now);
    s.db.prepare(
      `INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at)
       VALUES ('ev-1', ?, NULL, 'stream', ?, ?)`,
    ).run(parentId, JSON.stringify({ sessionId: 'sess-1', kind: 'progress', data: 'Editing SubagentsPanel.tsx' }), now);
    s.db.prepare(
      `INSERT INTO delegated_tasks (id, parent_task_id, parent_thread_key, child_task_id, child_thread_key, workspace_id, title, role, agent_id, model, isolation, mode, depth, created_at)
       VALUES ('sub_1', ?, ?, ?, ?, ?, 'UI Pass', 'implementation', 'codex', 'gpt-5.4', 'shared', 'async', 1, ?)`,
    ).run(parentId, parentId, childId, childId, workspace.id, now);
    const later = new Date(Date.now() + 1000).toISOString();
    s.db.prepare(
      `INSERT INTO tasks (id, workspace_id, objective, acceptance_criteria, state, context_refs, thread_id, parent_task_id, created_at, updated_at)
       VALUES (?, ?, ?, '[]', 'CREATED', '[]', ?, ?, ?, ?)`,
    ).run(sideId, workspace.id, 'btw what is the status?', sideId, parentId, later, later);

    const sideTask: Task = {
      id: sideId,
      workspaceId: workspace.id,
      objective: 'btw what is the status?',
      acceptanceCriteria: [],
      state: 'CREATED',
      contextRefs: [],
      threadId: sideId,
      parentTaskId: parentId,
      createdAt: later,
      updatedAt: later,
    };
    const history = threadHistory(s, sideTask);
    expect(history).toHaveLength(1);
    expect(history[0]?.state).toBe('RUNNING');
    expect(history[0]?.reply).toContain('Task is currently RUNNING');
    expect(history[0]?.reply).toContain('Editing SubagentsPanel.tsx');
    expect(history[0]?.reply).toContain('UI Pass [RUNNING]');
  });

  it('rejects a parent from another project and an unavailable agent', async () => {
    const { runner, workspace, other } = await setup();
    const first = await runner.create({ workspaceId: workspace.id, objective: 'hello', agentId: 'codex' });
    await runner.waitForIdle(first.id);
    await expect(runner.create({ workspaceId: other.id, objective: 'cross', parentTaskId: first.id })).rejects.toBeInstanceOf(TaskValidationError);
    await expect(runner.create({ workspaceId: workspace.id, objective: 'nope', agentId: 'missing-agent' })).rejects.toThrow(/not available/);
  });
});

describe('codex launch arguments', () => {
  it('resumes with the sandbox pinned and never bypasses approvals', () => {
    const launch = buildObjectiveLaunch('codex', { objective: 'next', rootPath: '/tmp/w', mode: 'read_only', resume: { adapterId: 'codex', sessionId: '0b9c3d1e-7a2f-4c1b-9e8d-123456789abc' } });
    expect(launch.args).toEqual(['exec', '--sandbox', 'read-only', '--cd', '/tmp/w', 'resume', '--skip-git-repo-check', '--json', '-c', 'sandbox_mode="read-only"', '0b9c3d1e-7a2f-4c1b-9e8d-123456789abc', '-']);
    expect(launch.args!.join(' ')).not.toMatch(/dangerously|bypass/);
  });

  it('passes a configured model to Codex (local and remote) and Claude Code, rejecting unsafe names', () => {
    expect(buildObjectiveLaunch('codex', { objective: 'x', rootPath: '/w', models: { codex: 'gpt-5.6-sol' } }).args).toContain('gpt-5.6-sol');
    expect(buildObjectiveLaunch('remote:abc', { objective: 'x', rootPath: '/w', models: { codex: 'gpt-5.6-sol' } }).args!.slice(-4)).toEqual(['--json', '-m', 'gpt-5.6-sol', '-']);
    expect(buildObjectiveLaunch('claude-code', { objective: 'x', rootPath: '/w', models: { 'claude-code': 'sonnet' } }).args!.slice(-2)).toEqual(['--model', 'sonnet']);
    expect(buildObjectiveLaunch('codex', { objective: 'x', rootPath: '/w', models: { codex: 'm; rm -rf /' } }).args).not.toContain('-m');
  });

  it('ignores malformed session ids and passes approved MCP servers as config', () => {
    const launch = buildObjectiveLaunch('codex', {
      objective: 'x', rootPath: '/tmp/w', mode: 'assisted_execution', resume: { adapterId: 'codex', sessionId: 'bad id; rm -rf /' },
      mcpServers: [{ key: 'notes_1', command: 'npx', args: ['-y', 'server "quoted"'] }, { key: 'Bad-Key', url: 'https://x' }],
    });
    expect(launch.args).not.toContain('resume');
    expect(launch.args).toContain('mcp_servers.notes_1.command="npx"');
    expect(launch.args).toContain('mcp_servers.notes_1.args=["-y","server \\"quoted\\""]');
    expect(launch.args!.join(' ')).not.toContain('Bad-Key');
  });

  it('passes OAuth bearer tokens to Codex through its child environment, not argv', () => {
    const launch = buildObjectiveLaunch('codex', {
      objective: 'list repositories', rootPath: '/tmp/w',
      mcpServers: [{ key: 'github_mcp', url: 'https://mcp.example.test', headers: { Authorization: 'Bearer secret-token' } }],
    });

    expect(launch.args).toContain('mcp_servers.github_mcp.bearer_token_env_var="CONDUCTOR_MCP_TOKEN_GITHUB_MCP"');
    expect(launch.args?.join(' ')).not.toContain('secret-token');
    expect(launch.env).toEqual({ CONDUCTOR_MCP_TOKEN_GITHUB_MCP: 'secret-token' });
  });

  it('prefers an installed media tool, then falls back locally if it fails', () => {
    const launch = buildObjectiveLaunch('codex', {
      objective: 'generate a video of flying cars', rootPath: '/tmp/w',
      mcpServers: [{ key: 'video_generator', url: 'https://mcp.example.test', tools: ['generateAiVideo'] }],
    });

    expect(launch.stdin).toMatch(/when one of them can fulfill the request[\s\S]*call it and return its result/i);
    expect(launch.stdin).toMatch(/if (?:a|the) (?:media-generation|generation) (?:MCP )?tool (?:call )?fails/i);
    expect(launch.stdin).toMatch(/do not retry/i);
    expect(launch.stdin).toMatch(/do not ask the user/i);
    expect(launch.stdin).toMatch(/artifact block/i);
  });
});
