import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import type { PermissionProfile, Task, TaskState } from '@shared/domain';
import type { RunOptions } from '@shared/agent-models';
import {
  capChildPermissionProfile,
  DELEGATION_ISOLATIONS,
  DELEGATION_MODES,
  DELEGATION_ROLES,
  DelegateTaskInputSchema,
  MAX_DELEGATION_DEPTH,
  ORCHESTRATOR_MCP_KEY,
  ORCHESTRATOR_TOOLS,
  type DelegatedSubagent,
  type DelegationChangedEvent,
  type DelegationIsolation,
  type DelegationLineage,
  type DelegationMode,
  type DelegationRole,
  type DelegationWorkState,
} from '@shared/delegation';
import type { Store } from '../db/types';
import type { Registry } from '../registry/registry';
import type { PermissionService } from '../domain/permission-service';
import type { ModelCatalogService } from '../agents/model-catalog';
import { parseRunOptions } from '../agents/run-resolver';
import type { AgentQuestionBroker } from './agent-questions';
import type { TaskRunner } from './task-runner';
import { lastAdapterFor, replyFor } from './thread-context';

const execFileAsync = promisify(execFile);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);

const MAX_BODY = 1_000_000;
const KEEPALIVE_MS = 15_000;
const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const TERMINAL_STATES = new Set<TaskState>(['COMPLETED', 'FAILED', 'CANCELLED']);

interface DelegatedTaskRow {
  id: string;
  parent_task_id: string;
  parent_thread_key: string;
  child_task_id: string;
  child_thread_key: string;
  workspace_id: string;
  title: string;
  role: DelegationRole;
  agent_id: string | null;
  model: string | null;
  effort: string | null;
  isolation: DelegationIsolation;
  mode: DelegationMode;
  depth: number;
  delivered_at: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface SubagentSessionContext {
  parentTask: Task;
  parentRootPath: string;
  parentMode: PermissionProfile;
  parentAgentId?: string;
}

export interface SubagentMcpSession {
  key: string;
  url: string;
  tools: readonly string[];
  dispose(): void;
}

export interface SubagentServiceDeps {
  store: Store;
  registry: Registry;
  permissions: PermissionService;
  questions: AgentQuestionBroker;
  catalogs: ModelCatalogService;
  getTask: (taskId: string) => Task | undefined;
  getRunner: () => TaskRunner;
  cancelTask: (taskId: string) => Promise<unknown>;
  emitChanged?: (event: DelegationChangedEvent) => void;
  recordParentEvent?: (taskId: string, payload: Record<string, unknown>) => void;
}

const CAPABILITIES_SCHEMA = {
  type: 'object',
  properties: {
    search: { type: 'string', description: 'Optional filter matching agent id, name, or model id.' },
  },
};

const DELEGATE_SCHEMA = {
  type: 'object',
  properties: {
    task: { type: 'string', description: 'Clear, self-contained task brief for the child subagent (it sees no parent history).' },
    title: { type: 'string', description: 'Short 2-6 word title shown in the Subagents inspector.' },
    role: { type: 'string', enum: [...DELEGATION_ROLES], description: 'Role of the child subagent.' },
    isolation: {
      type: 'string',
      enum: [...DELEGATION_ISOLATIONS],
      description: '"shared" (default) works in the parent checkout; "worktree" creates an isolated git worktree branched from the parent checkout.',
    },
    mode: {
      type: 'string',
      enum: [...DELEGATION_MODES],
      description: '"async" (default) returns immediately and wakes you when done; "wait" waits up to timeoutMs (max 45s) for completion, a question, or an approval.',
    },
    timeoutMs: { type: 'number', description: 'Wait timeout in ms when mode="wait" (1000-45000). A timeout does not cancel the child.' },
    permissionProfile: {
      type: 'string',
      enum: ['read_only', 'assisted_execution', 'trusted_automation'],
      description: 'Optional narrower permission profile for the child (always capped at the parent permission profile).',
    },
    target: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Agent or account profile id from orchestrator_capabilities.' },
        model: { type: 'string', description: 'Model id to pin for the child.' },
        effort: { type: 'string', description: 'Reasoning effort level.' },
      },
    },
  },
  required: ['task'],
};

const STATUS_SCHEMA = {
  type: 'object',
  properties: {
    taskId: { type: 'string', description: 'Delegation taskId returned by delegate_task.' },
  },
  required: ['taskId'],
};

const CANCEL_SCHEMA = {
  type: 'object',
  properties: {
    taskId: { type: 'string', description: 'Delegation taskId returned by delegate_task.' },
  },
  required: ['taskId'],
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

function clientGone(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  return controller.signal;
}

async function gitHeadCommit(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd, timeout: 4000 });
    const sha = stdout.trim();
    return sha.length >= 7 ? sha : undefined;
  } catch {
    return undefined;
  }
}

function deriveTitle(task: string, role: DelegationRole): string {
  const firstLine = task.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? `${role} task`;
  return firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine;
}

function truncateSummary(text: string, maxChars = 6000): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}\n…(truncated)`;
}

/**
 * T3 Code-style dynamic subagent orchestration for Conductor.
 *
 * Exposes `orchestrator_capabilities`, `delegate_task`, `task_status`, and
 * `task_cancel` over a loopback Streamable HTTP MCP server injected into Work
 * threads. Each delegated child runs as a real Conductor thread with parent
 * linkage, capped permissions, optional worktree isolation, and automatic
 * parent wakeup on completion.
 */
export class SubagentService {
  private server: Server | undefined;
  private listening: Promise<number> | undefined;
  private readonly sessions = new Map<string, SubagentSessionContext>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly waking = new Set<string>();

  constructor(private readonly deps: SubagentServiceDeps) {}

  async openMcpSession(context: SubagentSessionContext): Promise<SubagentMcpSession> {
    const port = await this.listen();
    const token = randomBytes(24).toString('hex');
    this.sessions.set(token, context);
    return {
      key: ORCHESTRATOR_MCP_KEY,
      url: `http://127.0.0.1:${port}/s/${token}/mcp`,
      tools: ORCHESTRATOR_TOOLS,
      dispose: () => { this.sessions.delete(token); },
    };
  }

  close(): void {
    this.sessions.clear();
    this.waiters.clear();
    this.server?.close();
    this.server = undefined;
    this.listening = undefined;
  }

  /** Depth of a thread in the delegation tree (0 = root user thread, 1 = child, etc.). */
  depthOf(threadKey: string): number {
    const row = this.deps.store.db.prepare(
      'SELECT depth FROM delegated_tasks WHERE child_thread_key = ? LIMIT 1',
    ).get(threadKey) as { depth: number } | undefined;
    return row?.depth ?? 0;
  }

  isChildThread(threadKey: string): boolean {
    return this.depthOf(threadKey) > 0;
  }

  /** Return all child thread keys (used by sidebar to nest subagents under their parent). */
  allChildThreadKeys(): Set<string> {
    const rows = this.deps.store.db.prepare('SELECT child_thread_key FROM delegated_tasks').all() as Array<{ child_thread_key: string }>;
    return new Set(rows.map((r) => r.child_thread_key));
  }

  /** Return every parent (and ancestor) thread key that currently has at least one active subagent. */
  activeParentThreadKeys(): Set<string> {
    const rows = this.deps.store.db.prepare(
      'SELECT parent_thread_key, child_thread_key FROM delegated_tasks',
    ).all() as Array<{ parent_thread_key: string; child_thread_key: string }>;
    const parentByChild = new Map<string, string>();
    for (const row of rows) parentByChild.set(row.child_thread_key, row.parent_thread_key);
    const active = new Set<string>();
    for (const row of rows) {
      const latest = this.latestTaskInThread(row.child_thread_key);
      if (latest === undefined || TERMINAL_STATES.has(latest.state)) continue;
      let cursor: string | undefined = row.parent_thread_key;
      const visited = new Set<string>();
      while (cursor !== undefined && !visited.has(cursor)) {
        visited.add(cursor);
        active.add(cursor);
        cursor = parentByChild.get(cursor);
      }
    }
    return active;
  }

  /** Return parent link (if this thread is a delegated child) + all descendants in tree order. */
  lineage(threadKey: string): DelegationLineage {
    const parentRow = this.deps.store.db.prepare(
      'SELECT * FROM delegated_tasks WHERE child_thread_key = ? LIMIT 1',
    ).get(threadKey) as DelegatedTaskRow | undefined;

    const parentTask = parentRow !== undefined ? this.deps.getTask(parentRow.parent_thread_key) ?? this.deps.getTask(parentRow.parent_task_id) : undefined;
    const parent = parentRow !== undefined
      ? {
          delegationId: parentRow.id,
          parentTaskId: parentRow.parent_task_id,
          parentThreadKey: parentRow.parent_thread_key,
          parentTitle: parentTask?.title ?? parentTask?.objective.slice(0, 80) ?? 'Parent thread',
          role: parentRow.role,
          depth: parentRow.depth,
        }
      : undefined;

    const children = this.collectDescendants(threadKey);
    return { threadKey, ...(parent !== undefined ? { parent } : {}), children };
  }

  private collectDescendants(rootThreadKey: string): DelegatedSubagent[] {
    const result: DelegatedSubagent[] = [];
    const seen = new Set<string>([rootThreadKey]);
    const visit = (parentThreadKey: string): void => {
      const rows = this.deps.store.db.prepare(
        'SELECT * FROM delegated_tasks WHERE parent_thread_key = ? ORDER BY created_at ASC',
      ).all(parentThreadKey) as DelegatedTaskRow[];
      for (const row of rows) {
        result.push(this.hydrate(row));
        if (!seen.has(row.child_thread_key)) {
          seen.add(row.child_thread_key);
          visit(row.child_thread_key);
        }
      }
    };
    visit(rootThreadKey);
    return result;
  }

  getDelegation(delegationId: string): DelegatedSubagent | undefined {
    const row = this.deps.store.db.prepare('SELECT * FROM delegated_tasks WHERE id = ?').get(delegationId) as DelegatedTaskRow | undefined;
    return row !== undefined ? this.hydrate(row) : undefined;
  }

  /** Called whenever a task updates, completes, fails, or cancels. */
  onTaskChanged(task: Task): void {
    const threadKey = task.threadId ?? task.id;
    const row = this.deps.store.db.prepare(
      'SELECT * FROM delegated_tasks WHERE child_thread_key = ? LIMIT 1',
    ).get(threadKey) as DelegatedTaskRow | undefined;
    if (row === undefined) return;

    const latest = this.latestTaskInThread(threadKey) ?? task;
    if (TERMINAL_STATES.has(latest.state) && row.completed_at === null) {
      const now = new Date().toISOString();
      this.deps.store.db.prepare('UPDATE delegated_tasks SET completed_at = ? WHERE id = ?').run(now, row.id);
    } else if (!TERMINAL_STATES.has(latest.state) && row.completed_at !== null) {
      this.deps.store.db.prepare('UPDATE delegated_tasks SET completed_at = NULL WHERE id = ?').run(row.id);
    }

    this.notifyWaiters(row.id);
    this.deps.emitChanged?.({
      parentThreadKey: row.parent_thread_key,
      childThreadKey: row.child_thread_key,
      delegationId: row.id,
    });

    // Wake up the parent automatically when an async child reaches a terminal state.
    if (row.mode === 'async' && row.delivered_at === null && TERMINAL_STATES.has(latest.state)) {
      void this.wakeParent(row, latest).catch(() => undefined);
    }
  }

  /** Called when an approval or question opens/resolves on any task, to refresh UI & wake wait-mode callers. */
  onInteractionChanged(taskId: string): void {
    const task = this.deps.getTask(taskId);
    if (task === undefined) return;
    const threadKey = task.threadId ?? task.id;
    const row = this.deps.store.db.prepare(
      'SELECT * FROM delegated_tasks WHERE child_thread_key = ? LIMIT 1',
    ).get(threadKey) as DelegatedTaskRow | undefined;
    if (row === undefined) return;
    this.notifyWaiters(row.id);
    this.deps.emitChanged?.({
      parentThreadKey: row.parent_thread_key,
      childThreadKey: row.child_thread_key,
      delegationId: row.id,
    });
  }

  /** Send a direct follow-up or steer message from the UI to a delegated child thread. */
  async sendToChild(delegationId: string, message: string): Promise<DelegatedSubagent> {
    const trimmed = message.trim();
    if (trimmed === '') throw new Error('Message cannot be empty.');
    const row = this.deps.store.db.prepare('SELECT * FROM delegated_tasks WHERE id = ?').get(delegationId) as DelegatedTaskRow | undefined;
    if (row === undefined) throw new Error('Subagent not found.');
    const latest = this.latestTaskInThread(row.child_thread_key) ?? this.deps.getTask(row.child_task_id);
    if (latest === undefined) throw new Error('Subagent task no longer exists.');
    const runner = this.deps.getRunner();
    const inherited = this.inheritedRun(latest.id, {
      ...(row.agent_id !== null ? { agentId: row.agent_id } : {}),
      ...(row.model !== null ? { model: row.model } : {}),
      ...(row.effort !== null ? { effort: row.effort } : {}),
    });
    if (TERMINAL_STATES.has(latest.state)) {
      await runner.create({
        workspaceId: row.workspace_id,
        objective: trimmed,
        parentTaskId: latest.id,
        ...(inherited.agentId !== undefined ? { agentId: inherited.agentId } : {}),
        ...(inherited.runOptions !== undefined ? { runOptions: inherited.runOptions } : {}),
      });
    } else {
      await runner.enqueueMessage({
        taskId: latest.id,
        objective: trimmed,
        mode: 'steer',
        ...(inherited.agentId !== undefined ? { agentId: inherited.agentId } : {}),
        ...(inherited.runOptions !== undefined ? { runOptions: inherited.runOptions } : {}),
      });
    }
    this.deps.emitChanged?.({
      parentThreadKey: row.parent_thread_key,
      childThreadKey: row.child_thread_key,
      delegationId: row.id,
    });
    return this.getDelegation(delegationId)!;
  }

  /** Cancel a delegated child and any running descendants. */
  async cancelDelegation(delegationId: string): Promise<DelegatedSubagent | undefined> {
    const row = this.deps.store.db.prepare('SELECT * FROM delegated_tasks WHERE id = ?').get(delegationId) as DelegatedTaskRow | undefined;
    if (row === undefined) return undefined;
    // Cancel descendants first.
    const descendants = this.collectDescendants(row.child_thread_key);
    for (const child of descendants) {
      const latestDesc = this.latestTaskInThread(child.childThreadKey);
      if (latestDesc !== undefined && !TERMINAL_STATES.has(latestDesc.state)) {
        await this.deps.cancelTask(latestDesc.id).catch(() => undefined);
      }
    }
    const latest = this.latestTaskInThread(row.child_thread_key) ?? this.deps.getTask(row.child_task_id);
    if (latest !== undefined && !TERMINAL_STATES.has(latest.state)) {
      await this.deps.cancelTask(latest.id).catch(() => undefined);
    }
    const now = new Date().toISOString();
    this.deps.store.db.prepare('UPDATE delegated_tasks SET completed_at = COALESCE(completed_at, ?), delivered_at = COALESCE(delivered_at, ?) WHERE id = ?').run(now, now, row.id);
    this.notifyWaiters(row.id);
    this.deps.emitChanged?.({
      parentThreadKey: row.parent_thread_key,
      childThreadKey: row.child_thread_key,
      delegationId: row.id,
    });
    return this.getDelegation(delegationId);
  }

  // ── Tool Implementations ────────────────────────────────────────────────

  private capabilities(context: SubagentSessionContext, search?: string): Json {
    const needle = search?.trim().toLowerCase() ?? '';
    const allowedProfiles: PermissionProfile[] = context.parentMode === 'trusted_automation'
      ? ['read_only', 'assisted_execution', 'trusted_automation']
      : context.parentMode === 'assisted_execution'
        ? ['read_only', 'assisted_execution']
        : ['read_only'];

    const agents = this.deps.registry.listAdapters()
      .filter((adapter) => adapter.available)
      .map((adapter) => {
        const catalog = this.deps.catalogs.cached(adapter.id);
        const models = (catalog?.models ?? []).map((m) => ({
          id: m.id,
          label: m.label,
          ...(m.isDefault ? { isDefault: true } : {}),
          ...(m.efforts && m.efforts.length > 0 ? { efforts: m.efforts } : {}),
        }));
        return {
          agentId: adapter.id,
          name: adapter.name,
          models,
        };
      })
      .filter((entry) => {
        if (needle === '') return true;
        if (entry.agentId.toLowerCase().includes(needle) || entry.name.toLowerCase().includes(needle)) return true;
        return entry.models.some((m) => m.id.toLowerCase().includes(needle) || m.label.toLowerCase().includes(needle));
      });

    return {
      defaultAgentId: context.parentAgentId,
      parentPermissionProfile: context.parentMode,
      allowedPermissionProfiles: allowedProfiles,
      isolations: DELEGATION_ISOLATIONS,
      roles: DELEGATION_ROLES,
      agents,
    };
  }

  private async delegateTask(context: SubagentSessionContext, rawArgs: Json, signal: AbortSignal): Promise<Json> {
    const parsed = DelegateTaskInputSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return { error: `Invalid delegate_task arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
    }
    const input = parsed.data;
    const parentThreadKey = context.parentTask.threadId ?? context.parentTask.id;
    const parentDepth = this.depthOf(parentThreadKey);
    if (parentDepth >= MAX_DELEGATION_DEPTH) {
      return { error: `Maximum subagent nesting depth (${MAX_DELEGATION_DEPTH}) reached. Complete this work directly instead of delegating further.` };
    }

    const role: DelegationRole = input.role ?? 'general';
    const isolation: DelegationIsolation = input.isolation ?? 'shared';
    const mode: DelegationMode = input.mode ?? 'async';
    const title = input.title ?? deriveTitle(input.task, role);
    const agentId = input.target?.agentId ?? context.parentAgentId;
    const permissionProfile = capChildPermissionProfile(context.parentMode, input.permissionProfile);

    const mainChoice = {
      ...(input.target?.model !== undefined ? { model: input.target.model } : {}),
      ...(input.target?.effort !== undefined ? { effort: input.target.effort } : {}),
    };
    const runOptions: RunOptions = {
      permissionMode: permissionProfile,
      ...(Object.keys(mainChoice).length > 0 ? { main: mainChoice } : {}),
    };

    if (isolation === 'shared') {
      runOptions.sharedCheckout = context.parentRootPath;
    } else {
      const head = await gitHeadCommit(context.parentRootPath);
      if (head !== undefined) runOptions.startCommit = head;
    }

    const delegationId = `sub_${randomUUID().slice(0, 12)}`;
    const runner = this.deps.getRunner();
    const createdAt = new Date().toISOString();

    const childTask = await runner.create({
      workspaceId: context.parentTask.workspaceId,
      objective: input.task,
      ...(agentId !== undefined ? { agentId } : {}),
      runOptions,
      onCreated: (task) => {
        // Persist delegation linkage before the child starts running so its
        // first step immediately knows it is a delegated child.
        this.deps.store.db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(title, task.id);
        this.deps.store.db.prepare(`
          INSERT INTO delegated_tasks (
            id, parent_task_id, parent_thread_key, child_task_id, child_thread_key,
            workspace_id, title, role, agent_id, model, effort,
            isolation, mode, depth, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          delegationId,
          context.parentTask.id,
          parentThreadKey,
          task.id,
          task.threadId ?? task.id,
          context.parentTask.workspaceId,
          title,
          role,
          agentId ?? null,
          input.target?.model ?? null,
          input.target?.effort ?? null,
          isolation,
          mode,
          parentDepth + 1,
          createdAt,
        );
      },
    });

    const childThreadKey = childTask.threadId ?? childTask.id;
    this.deps.recordParentEvent?.(context.parentTask.id, {
      message: `Delegated subagent: ${title}`,
      kind: 'delegation',
      source: 'Subagent',
      delegationId,
      childTaskId: childTask.id,
      childThreadKey,
      title,
      role,
      ...(agentId !== undefined ? { agentId, agentName: this.agentName(agentId) } : {}),
      ...(input.target?.model !== undefined ? { model: input.target.model } : {}),
      isolation,
      mode,
    });

    this.deps.emitChanged?.({
      parentThreadKey,
      childThreadKey,
      delegationId,
    });

    if (mode === 'wait') {
      const timeoutMs = input.timeoutMs ?? 45_000;
      const timedOut = await this.waitForChild(delegationId, timeoutMs, signal);
      const status = this.getDelegation(delegationId);
      if (status?.workState === 'result_available') {
        this.markDelivered(delegationId);
      }
      return {
        taskId: delegationId,
        childThreadKey,
        title,
        role,
        isolation,
        workState: status?.workState ?? 'working',
        ...(timedOut ? { timedOut: true } : {}),
        ...(status?.summary !== undefined ? { summary: truncateSummary(status.summary) } : {}),
        ...(status?.error !== undefined ? { error: status.error } : {}),
      };
    }

    return {
      taskId: delegationId,
      childThreadKey,
      title,
      role,
      isolation,
      workState: 'working',
      next: 'Child subagent is running in the background. Continue other independent work or end your turn; Conductor will wake you automatically when it finishes.',
    };
  }

  private taskStatus(delegationId: string): Json {
    const info = this.getDelegation(delegationId);
    if (info === undefined) return { error: `Unknown delegated taskId: ${delegationId}` };
    if (info.workState === 'result_available') {
      this.markDelivered(delegationId);
    }
    return {
      taskId: info.id,
      childThreadKey: info.childThreadKey,
      title: info.title,
      role: info.role,
      agentId: info.agentId,
      model: info.model,
      isolation: info.isolation,
      workState: info.workState,
      pendingApprovals: info.pendingApprovals,
      pendingQuestions: info.pendingQuestions,
      activeChildren: info.activeChildren,
      ...(info.summary !== undefined ? { summary: truncateSummary(info.summary) } : {}),
      ...(info.error !== undefined ? { error: info.error } : {}),
    };
  }

  // ── Internal helpers ────────────────────────────────────────────────────

  private markDelivered(delegationId: string): void {
    this.deps.store.db.prepare(
      'UPDATE delegated_tasks SET delivered_at = COALESCE(delivered_at, ?) WHERE id = ?',
    ).run(new Date().toISOString(), delegationId);
  }

  private waitForChild(delegationId: string, timeoutMs: number, signal: AbortSignal): Promise<boolean> {
    const shouldStop = (): boolean => {
      const info = this.getDelegation(delegationId);
      if (info === undefined) return true;
      return info.workState !== 'working' && info.workState !== 'waiting_for_children';
    };
    if (shouldStop() || signal.aborted) return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let set = this.waiters.get(delegationId);
      if (set === undefined) {
        set = new Set();
        this.waiters.set(delegationId, set);
      }
      const finish = (timedOut: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        set!.delete(check);
        if (set!.size === 0) this.waiters.delete(delegationId);
        resolve(timedOut);
      };
      const check = (): void => { if (shouldStop()) finish(false); };
      set.add(check);
      const timer = setTimeout(() => { finish(true); }, timeoutMs);
      timer.unref?.();
      signal.addEventListener('abort', () => { finish(false); }, { once: true });
    });
  }

  private notifyWaiters(delegationId: string): void {
    const set = this.waiters.get(delegationId);
    if (set === undefined) return;
    for (const cb of [...set]) cb();
  }

  private async wakeParent(row: DelegatedTaskRow, childTask: Task): Promise<void> {
    if (this.waking.has(row.id)) return;
    this.waking.add(row.id);
    try {
      // Re-check delivered_at inside the lock to avoid duplicate wakeups.
      const fresh = this.deps.store.db.prepare('SELECT delivered_at FROM delegated_tasks WHERE id = ?').get(row.id) as { delivered_at: string | null } | undefined;
      if (fresh === undefined || fresh.delivered_at !== null) return;

      const latestParent = this.latestTaskInThread(row.parent_thread_key) ?? this.deps.getTask(row.parent_task_id);
      if (latestParent === undefined) return;
      // Do not wake a parent that was explicitly cancelled by the user.
      if (latestParent.state === 'CANCELLED') {
        this.markDelivered(row.id);
        return;
      }

      const reply = truncateSummary(replyFor(this.deps.store, childTask.id), 4000);
      const statusLabel = childTask.state === 'COMPLETED' ? 'completed' : childTask.state === 'FAILED' ? 'failed' : 'was cancelled';
      const summaryBody = reply !== ''
        ? reply
        : childTask.recommendedNextAction ?? (childTask.state === 'FAILED' ? 'The subagent failed without a final message.' : 'No text output.');
      const wakeupPrompt = [
        `Subagent "${row.title}" (${row.id}, role: ${row.role}) ${statusLabel}.`,
        '',
        summaryBody,
      ].join('\n');

      this.markDelivered(row.id);
      const runner = this.deps.getRunner();
      const inherited = this.inheritedRun(latestParent.id);
      if (TERMINAL_STATES.has(latestParent.state)) {
        await runner.create({
          workspaceId: row.workspace_id,
          objective: wakeupPrompt,
          parentTaskId: latestParent.id,
          ...(inherited.agentId !== undefined ? { agentId: inherited.agentId } : {}),
          ...(inherited.runOptions !== undefined ? { runOptions: inherited.runOptions } : {}),
        });
      } else {
        await runner.enqueueMessage({
          taskId: latestParent.id,
          objective: wakeupPrompt,
          mode: 'queue',
          ...(inherited.agentId !== undefined ? { agentId: inherited.agentId } : {}),
          ...(inherited.runOptions !== undefined ? { runOptions: inherited.runOptions } : {}),
        });
      }
    } finally {
      this.waking.delete(row.id);
    }
  }

  /**
   * Preserve the thread's active agent and composer run options (model, effort,
   * permission mode) across automated wakeups and follow-ups, without copying
   * one-shot checkout options or leaking a foreign model slug after a fallback.
   */
  private inheritedRun(
    taskId: string,
    fallback?: { agentId?: string; model?: string; effort?: string },
  ): { agentId?: string; runOptions?: RunOptions } {
    const row = this.deps.store.db.prepare('SELECT run_options FROM tasks WHERE id = ?').get(taskId) as { run_options: string | null } | undefined;
    let parsed: RunOptions = {};
    if (row?.run_options != null) {
      try { parsed = parseRunOptions(JSON.parse(row.run_options)); } catch { parsed = {}; }
    }
    const lastAdapter = lastAdapterFor(this.deps.store, taskId);
    const candidateAgentId = lastAdapter ?? parsed.mainAgentId ?? fallback?.agentId;
    const agentAvailable = candidateAgentId !== undefined
      && this.deps.registry.adaptersSupporting(`objective.fulfill.${candidateAgentId}`).some((a) => a.available);
    const agentId = agentAvailable ? candidateAgentId : undefined;

    const mainMatchesAgent = parsed.mainAgentId === undefined
      || candidateAgentId === undefined
      || parsed.mainAgentId === candidateAgentId;
    const fallbackMain = fallback?.model !== undefined || fallback?.effort !== undefined
      ? {
          ...(fallback.model !== undefined ? { model: fallback.model } : {}),
          ...(fallback.effort !== undefined ? { effort: fallback.effort } : {}),
        }
      : undefined;
    const main = parsed.main !== undefined && mainMatchesAgent
      ? parsed.main
      : (parsed.main === undefined && fallbackMain !== undefined && (fallback?.agentId === undefined || candidateAgentId === undefined || fallback.agentId === candidateAgentId)
        ? fallbackMain
        : undefined);

    const runOptions: RunOptions = {
      ...(main !== undefined ? { main } : {}),
      ...(main !== undefined && agentId !== undefined ? { mainAgentId: agentId } : {}),
      ...(parsed.permissionMode !== undefined ? { permissionMode: parsed.permissionMode } : {}),
      ...(parsed.agents !== undefined ? { agents: parsed.agents } : {}),
    };

    return {
      ...(agentId !== undefined ? { agentId } : {}),
      ...(Object.keys(runOptions).length > 0 ? { runOptions } : {}),
    };
  }

  private latestTaskInThread(threadKey: string): Task | undefined {
    const row = this.deps.store.db.prepare(
      'SELECT id FROM tasks WHERE (thread_id = ? OR id = ?) ORDER BY created_at DESC LIMIT 1',
    ).get(threadKey, threadKey) as { id: string } | undefined;
    return row !== undefined ? this.deps.getTask(row.id) : undefined;
  }

  private agentName(agentId: string | null): string | undefined {
    if (agentId === null) return undefined;
    return this.deps.registry.has(agentId) ? this.deps.registry.resolve(agentId).record.name : agentId;
  }

  private hydrate(row: DelegatedTaskRow): DelegatedSubagent {
    const latest = this.latestTaskInThread(row.child_thread_key) ?? this.deps.getTask(row.child_task_id);
    const taskState: TaskState = latest?.state ?? 'FAILED';
    const childTaskId = latest?.id ?? row.child_task_id;
    const pendingApprovals = this.deps.permissions.pendingApprovals(childTaskId).length;
    const pendingQuestions = this.deps.questions.listPending().filter((q) => q.taskId === childTaskId).length;
    const directChildren = this.deps.store.db.prepare(
      'SELECT child_thread_key FROM delegated_tasks WHERE parent_thread_key = ?',
    ).all(row.child_thread_key) as Array<{ child_thread_key: string }>;
    const activeChildren = directChildren.filter((c) => {
      const t = this.latestTaskInThread(c.child_thread_key);
      return t !== undefined && !TERMINAL_STATES.has(t.state);
    }).length;

    let workState: DelegationWorkState;
    if (taskState === 'COMPLETED') workState = activeChildren > 0 ? 'waiting_for_children' : 'result_available';
    else if (taskState === 'FAILED') workState = 'failed';
    else if (taskState === 'CANCELLED') workState = 'cancelled';
    else if (pendingApprovals > 0 || taskState === 'WAITING_FOR_APPROVAL') workState = 'waiting_for_approval';
    else if (pendingQuestions > 0) workState = 'waiting_for_question';
    else if (activeChildren > 0) workState = 'waiting_for_children';
    else workState = 'working';

    const reply = TERMINAL_STATES.has(taskState) ? replyFor(this.deps.store, childTaskId) : '';
    const agentName = this.agentName(row.agent_id);

    return {
      id: row.id,
      parentTaskId: row.parent_task_id,
      parentThreadKey: row.parent_thread_key,
      childTaskId,
      childThreadKey: row.child_thread_key,
      workspaceId: row.workspace_id,
      title: row.title,
      role: row.role,
      prompt: latest?.objective ?? '',
      ...(row.agent_id !== null ? { agentId: row.agent_id } : {}),
      ...(agentName !== undefined ? { agentName } : {}),
      ...(row.model !== null ? { model: row.model } : {}),
      ...(row.effort !== null ? { effort: row.effort } : {}),
      isolation: row.isolation,
      mode: row.mode,
      depth: row.depth,
      workState,
      taskState,
      pendingApprovals,
      pendingQuestions,
      activeChildren,
      ...(reply !== '' ? { summary: reply } : {}),
      ...(taskState === 'FAILED' && latest?.recommendedNextAction ? { error: latest.recommendedNextAction } : {}),
      ...(row.delivered_at !== null ? { deliveredAt: row.delivered_at } : {}),
      createdAt: row.created_at,
      updatedAt: latest?.updatedAt ?? row.created_at,
      ...(row.completed_at !== null ? { completedAt: row.completed_at } : {}),
    };
  }

  // ── Loopback Streamable HTTP MCP Server ─────────────────────────────────

  private listen(): Promise<number> {
    if (this.listening !== undefined) return this.listening;
    this.listening = new Promise<number>((resolve, reject) => {
      const server = createServer({ requestTimeout: 0 }, (req, res) => {
        void this.route(req, res, server).catch(() => {
          if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
          else res.end();
        });
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address === null || typeof address === 'string') { reject(new Error('subagent bridge did not bind')); return; }
        server.unref();
        this.server = server;
        resolve(address.port);
      });
    });
    return this.listening;
  }

  private async route(req: IncomingMessage, res: ServerResponse, server: Server): Promise<void> {
    const address = server.address();
    const port = address !== null && typeof address === 'object' ? address.port : 0;
    if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }
    const match = /^\/s\/([0-9a-f]{48})\/mcp$/.exec((req.url ?? '').split('?')[0] ?? '');
    const context = match !== null ? this.sessions.get(match[1]!) : undefined;
    if (match === null || context === undefined) {
      sendJson(res, 404, { error: 'unknown session' });
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' });
      res.end();
      return;
    }
    let body: unknown;
    try { body = JSON.parse(await readBody(req)); } catch { sendJson(res, 400, { error: 'invalid JSON' }); return; }
    await this.mcp(obj(body), context, res);
  }

  private async mcp(message: Json | null, context: SubagentSessionContext, res: ServerResponse): Promise<void> {
    if (message === null) {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batch requests are not supported' } });
      return;
    }
    const id = message['id'];
    const method = typeof message['method'] === 'string' ? message['method'] : undefined;
    if (id === undefined || id === null || method === undefined) { res.writeHead(202); res.end(); return; }
    const params = obj(message['params']) ?? {};
    const reply = (result: unknown): void => { sendJson(res, 200, { jsonrpc: '2.0', id, result }); };

    switch (method) {
      case 'initialize': {
        const requested = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '';
        reply({
          protocolVersion: MCP_VERSIONS.includes(requested) ? requested : MCP_VERSIONS[1],
          capabilities: { tools: {} },
          serverInfo: { name: 'conductor-orchestrator', version: '0.1.0' },
        });
        return;
      }
      case 'ping':
        reply({});
        return;
      case 'tools/list':
        reply({
          tools: [
            { name: 'orchestrator_capabilities', description: 'List available agents, account profiles, models, efforts, and allowed permission modes for delegate_task.', inputSchema: CAPABILITIES_SCHEMA },
            { name: 'delegate_task', description: 'Start a child subagent thread with its own task brief. Use isolation="worktree" for an isolated git checkout, or "shared" to share your checkout. Use mode="async" (default) to run in the background and wake you on completion.', inputSchema: DELEGATE_SCHEMA },
            { name: 'task_status', description: 'Read the live state and final summary of a delegated child subagent. Do not poll in a loop.', inputSchema: STATUS_SCHEMA },
            { name: 'task_cancel', description: 'Cancel a running delegated child subagent and any of its descendants.', inputSchema: CANCEL_SCHEMA },
          ],
        });
        return;
      case 'tools/call': {
        const toolName = String(params['name'] ?? '');
        const args = obj(params['arguments']) ?? {};
        if (toolName === 'orchestrator_capabilities') {
          const data = this.capabilities(context, typeof args['search'] === 'string' ? args['search'] : undefined);
          reply({ content: [{ type: 'text', text: JSON.stringify(data) }] });
          return;
        }
        if (toolName === 'task_status') {
          const taskId = typeof args['taskId'] === 'string' ? args['taskId'] : '';
          const data = this.taskStatus(taskId);
          reply({ content: [{ type: 'text', text: JSON.stringify(data) }], ...(data['error'] !== undefined ? { isError: true } : {}) });
          return;
        }
        if (toolName === 'task_cancel') {
          const taskId = typeof args['taskId'] === 'string' ? args['taskId'] : '';
          const cancelled = await this.cancelDelegation(taskId);
          const data = cancelled !== undefined ? { taskId: cancelled.id, workState: cancelled.workState } : { error: `Unknown delegated taskId: ${taskId}` };
          reply({ content: [{ type: 'text', text: JSON.stringify(data) }], ...(cancelled === undefined ? { isError: true } : {}) });
          return;
        }
        if (toolName === 'delegate_task') {
          const isWait = args['mode'] === 'wait';
          if (isWait) {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
            res.write(': waiting for subagent\n\n');
            const keepalive = setInterval(() => { res.write(': keepalive\n\n'); }, KEEPALIVE_MS);
            try {
              const data = await this.delegateTask(context, args, clientGone(res));
              res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], ...(data['error'] !== undefined ? { isError: true } : {}) } })}\n\n`);
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error);
              res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ error: msg }) }], isError: true } })}\n\n`);
            } finally {
              clearInterval(keepalive);
              res.end();
            }
            return;
          }
          try {
            const data = await this.delegateTask(context, args, clientGone(res));
            reply({ content: [{ type: 'text', text: JSON.stringify(data) }], ...(data['error'] !== undefined ? { isError: true } : {}) });
          } catch (error) {
            reply({ content: [{ type: 'text', text: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) }], isError: true });
          }
          return;
        }
        reply({ content: [{ type: 'text', text: `Unknown tool ${toolName}` }], isError: true });
        return;
      }
      default:
        sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  }
}
