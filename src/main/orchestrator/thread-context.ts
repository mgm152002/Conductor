import type { Task } from '@shared/domain';
import type { Store } from '../db/types';
import { responseText } from '../adapters/objective-cli-adapter';

// Conversation-thread context for follow-up tasks. A follow-up is a new task
// linked to its predecessor; the agent either resumes the provider session
// (Codex records a thread id in its JSONL `thread.started` event) or, when that
// is not possible, receives the earlier turns as labelled reference data.

/** Max earlier turns included as reference, newest kept. */
export const MAX_THREAD_TURNS = 10;
/** Max characters of each earlier reply included as reference. */
export const MAX_TURN_REPLY_CHARS = 4_000;

export interface ThreadTurn {
  objective: string;
  reply: string;
  state: Task['state'];
}

/** Agents whose stdout is Codex JSONL (local or over SSH). */
export function isCodexProtocol(adapterId: string | null | undefined): boolean {
  return adapterId === 'codex' || (adapterId?.startsWith('remote:') ?? false);
}

/** The adapter that ran a task's last step, if any. */
export function lastAdapterFor(store: Store, taskId: string): string | undefined {
  const row = store.db.prepare(
    `SELECT assigned_adapter_id FROM task_steps WHERE task_id = ? AND assigned_adapter_id IS NOT NULL
     ORDER BY ordinal DESC, rowid DESC LIMIT 1`,
  ).get(taskId) as { assigned_adapter_id: string } | undefined;
  return row?.assigned_adapter_id;
}

function latestSessionStdout(store: Store, taskId: string): string[] {
  const session = store.db.prepare(
    `SELECT id FROM agent_sessions WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(taskId) as { id: string } | undefined;
  if (session === undefined) return [];
  const rows = store.db.prepare(
    `SELECT payload FROM task_events WHERE task_id = ? AND kind = 'stream'
       AND json_extract(payload, '$.kind') = 'stdout' AND json_extract(payload, '$.sessionId') = ?
     ORDER BY rowid`,
  ).all(taskId, session.id) as { payload: string }[];
  return rows.flatMap((row) => {
    const data = (JSON.parse(row.payload) as { data?: unknown }).data;
    return typeof data === 'string' ? [data] : [];
  });
}

function sessionStdout(store: Store, taskId: string, sessionId: string): string[] {
  const rows = store.db.prepare(
    `SELECT payload FROM task_events WHERE task_id = ? AND kind = 'stream'
       AND json_extract(payload, '$.kind') = 'stdout' AND json_extract(payload, '$.sessionId') = ?
     ORDER BY rowid`,
  ).all(taskId, sessionId) as { payload: string }[];
  return rows.flatMap((row) => {
    const data = (JSON.parse(row.payload) as { data?: unknown }).data;
    return typeof data === 'string' ? [data] : [];
  });
}

/**
 * One step's reply: the stdout of its successful session (or, failing that,
 * its latest session), parsed for Codex JSONL.
 */
export function stepReply(store: Store, taskId: string, stepId: string): string {
  const step = store.db.prepare('SELECT assigned_adapter_id FROM task_steps WHERE id = ?').get(stepId) as { assigned_adapter_id: string | null } | undefined;
  const success = store.db.prepare(`SELECT snapshot FROM checkpoints WHERE task_id = ? AND step_id = ?
    AND json_extract(snapshot, '$.status') = 'succeeded' ORDER BY rowid DESC LIMIT 1`).get(taskId, stepId) as { snapshot: string } | undefined;
  let sessionId = success !== undefined ? (JSON.parse(success.snapshot) as { sessionId?: unknown }).sessionId : undefined;
  if (typeof sessionId !== 'string') {
    const latest = store.db.prepare('SELECT id FROM agent_sessions WHERE task_id = ? AND step_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(taskId, stepId) as { id: string } | undefined;
    sessionId = latest?.id;
  }
  if (typeof sessionId !== 'string') return '';
  const raw = sessionStdout(store, taskId, sessionId).join('\n');
  return isCodexProtocol(step?.assigned_adapter_id) ? responseText(raw) : raw.trim();
}

function stepCount(store: Store, taskId: string): number {
  return (store.db.prepare('SELECT COUNT(*) AS n FROM task_steps WHERE task_id = ?').get(taskId) as { n: number }).n;
}

/**
 * The agent's final reply text for a task (empty when none was recorded). A
 * task with several steps (plan mode) replies with every step's answer, each
 * under its step description.
 */
export function replyFor(store: Store, taskId: string): string {
  if (stepCount(store, taskId) > 1) {
    const steps = store.db.prepare('SELECT id, description FROM task_steps WHERE task_id = ? ORDER BY ordinal').all(taskId) as { id: string; description: string }[];
    return steps.map((s) => ({ s, reply: stepReply(store, taskId, s.id) }))
      .filter(({ reply }) => reply !== '')
      .map(({ s, reply }) => `### ${s.description}\n${reply}`)
      .join('\n\n');
  }
  const lines = latestSessionStdout(store, taskId);
  const raw = lines.join('\n');
  return isCodexProtocol(lastAdapterFor(store, taskId)) ? responseText(raw) : raw.trim();
}

/**
 * The Codex provider thread id recorded by a task's latest session. A task
 * with several steps has several provider threads, so there is none to resume.
 */
export function codexSessionId(store: Store, taskId: string): string | undefined {
  if (stepCount(store, taskId) > 1) return undefined;
  for (const line of latestSessionStdout(store, taskId)) {
    if (!line.trimStart().startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as { type?: string; thread_id?: unknown };
      if (parsed.type === 'thread.started' && typeof parsed.thread_id === 'string' && /^[\w-]{8,128}$/.test(parsed.thread_id)) {
        return parsed.thread_id;
      }
    } catch { /* not JSON */ }
  }
  return undefined;
}

const IN_PROGRESS_STATES = new Set<Task['state']>([
  'CREATED',
  'CONTEXT_LOADING',
  'PLANNING',
  'RUNNING',
  'WAITING_FOR_APPROVAL',
  'VERIFYING',
]);

function liveProgressSummary(store: Store, taskId: string, state: Task['state']): string {
  const sections: string[] = [];
  const session = store.db.prepare(
    `SELECT id FROM agent_sessions WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(taskId) as { id: string } | undefined;

  if (session !== undefined) {
    const rows = store.db.prepare(
      `SELECT payload FROM task_events WHERE task_id = ? AND kind = 'stream'
         AND json_extract(payload, '$.kind') IN ('progress', 'log')
         AND json_extract(payload, '$.sessionId') = ?
       ORDER BY rowid DESC LIMIT 20`,
    ).all(taskId, session.id) as { payload: string }[];
    const lines: string[] = [];
    for (const row of rows.reverse()) {
      try {
        const data = (JSON.parse(row.payload) as { data?: unknown }).data;
        let line: string | undefined;
        if (typeof data === 'string') {
          line = data.trim();
        } else if (data !== null && typeof data === 'object') {
          const obj = data as Record<string, unknown>;
          const candidate = obj['message'] ?? obj['summary'] ?? obj['text'] ?? obj['title'] ?? obj['detail'];
          if (typeof candidate === 'string') line = candidate.trim();
        }
        if (line && line.length > 0 && !line.startsWith('{')) {
          lines.push(line.slice(0, 240));
        }
      } catch { /* ignore malformed payload */ }
    }
    if (lines.length > 0) {
      sections.push(`Recent activity:\n${lines.slice(-8).map((l) => `- ${l}`).join('\n')}`);
    }
  }

  try {
    const subagents = store.db.prepare(
      `SELECT d.title, d.role, d.agent_id, d.model, d.isolation, t.state
       FROM delegated_tasks d
       JOIN tasks t ON t.id = d.child_task_id
       WHERE d.parent_task_id = ?
       ORDER BY d.created_at ASC`,
    ).all(taskId) as { title: string; role: string; agent_id: string | null; model: string | null; isolation: string; state: string }[];
    if (subagents.length > 0) {
      const formatted = subagents.map((s) => {
        const meta = [s.role, s.agent_id, s.model, s.isolation].filter(Boolean).join(', ');
        return `- ${s.title} [${s.state}]${meta ? ` (${meta})` : ''}`;
      });
      sections.push(`Subagents:\n${formatted.join('\n')}`);
    }
  } catch { /* delegated_tasks table unavailable */ }

  if (sections.length === 0) return `[Task is currently ${state}; no final reply yet.]`;
  return `[Task is currently ${state}]\n${sections.join('\n')}`;
}

/** Earlier turns of the task's thread (oldest first), excluding the task itself. */
export function threadHistory(store: Store, task: Task): ThreadTurn[] {
  if (task.parentTaskId === undefined) return [];
  const threadId = task.threadId ?? task.parentTaskId;
  const rows = sinceContextBoundary(conversationRows(store, threadId, task.id, task.createdAt, 0));
  return rows.slice(-MAX_THREAD_TURNS).map((row) => {
    const baseReply = replyFor(store, row.id);
    const reply = IN_PROGRESS_STATES.has(row.state)
      ? [baseReply, liveProgressSummary(store, row.id, row.state)].filter(Boolean).join('\n\n')
      : baseReply;
    return {
      objective: row.objective,
      reply: reply.length > MAX_TURN_REPLY_CHARS ? `${reply.slice(0, MAX_TURN_REPLY_CHARS)}… (truncated)` : reply,
      state: row.state,
    };
  });
}

type TurnRow = { id: string; objective: string; state: Task['state']; boundary: string | null };

/**
 * The turns a fresh provider session should see after /clear or /compact:
 * nothing up to a clear, or the compact turn (its reply is the summary) onward.
 */
export function sinceContextBoundary<T extends { boundary: string | null }>(rows: readonly T[]): T[] {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const boundary = rows[index]!.boundary;
    if (boundary === 'clear') return rows.slice(index + 1);
    if (boundary === 'compact') return rows.slice(index);
  }
  return [...rows];
}
/** How many forks deep the history follows back. */
const MAX_FORK_DEPTH = 8;

/**
 * A thread's turns up to `before` (excluding `excludeId`), oldest first. A
 * forked thread's root follows on from a task in another thread, so that
 * thread's turns up to and including the fork point come first.
 */
function conversationRows(store: Store, threadId: string, excludeId: string, before: string, depth: number): TurnRow[] {
  const own = store.db.prepare(
    `SELECT id, objective, state, json_extract(run_options, '$.contextBoundary') AS boundary FROM tasks
      WHERE (thread_id = ? OR id = ?) AND id != ? AND created_at <= ?
        AND json_extract(run_options, '$.supersededBy') IS NULL
      ORDER BY created_at ASC, rowid ASC`,
  ).all(threadId, threadId, excludeId, before) as TurnRow[];
  const source = forkSource(store, threadId);
  if (source === undefined || depth >= MAX_FORK_DEPTH) return own;
  return [...conversationRows(store, source.threadId, '', source.createdAt, depth + 1), ...own];
}

/** For a forked thread: the task it was forked from, and that task's thread. */
export function forkSource(store: Store, threadId: string): { taskId: string; threadId: string; createdAt: string } | undefined {
  const root = store.db.prepare('SELECT thread_id, parent_task_id FROM tasks WHERE id = ?').get(threadId) as { thread_id: string | null; parent_task_id: string | null } | undefined;
  // A fork root names its own thread and has a parent; a plain follow-up's
  // parent is in the same thread.
  if (root?.parent_task_id == null || root.thread_id !== threadId) return undefined;
  const parent = store.db.prepare('SELECT id, thread_id, created_at FROM tasks WHERE id = ?').get(root.parent_task_id) as { id: string; thread_id: string | null; created_at: string } | undefined;
  if (parent === undefined) return undefined;
  const parentThread = parent.thread_id ?? parent.id;
  return parentThread === threadId ? undefined : { taskId: parent.id, threadId: parentThread, createdAt: parent.created_at };
}

/**
 * The provider session a follow-up should resume, when its step is pinned to
 * the same agent that ran the previous turn and that agent recorded a session.
 */
export function resumeTargetFor(store: Store, task: Task, requiredCapability: string): { adapterId: string; sessionId: string } | undefined {
  if (task.parentTaskId === undefined) return undefined;
  // Never resume across a fork: the provider would append the fork's turns to
  // the source thread's own session. The fork gets the history as text instead.
  if (task.threadId === task.id) return undefined;
  // An edited (superseded) turn or a /clear or /compact boundary ends the
  // provider session: the next turn starts fresh with the kept turns as text.
  const parent = store.db.prepare(`SELECT json_extract(run_options, '$.supersededBy') AS superseded,
    json_extract(run_options, '$.contextBoundary') AS boundary FROM tasks WHERE id = ?`).get(task.parentTaskId) as { superseded: string | null; boundary: string | null } | undefined;
  if (parent?.superseded != null || parent?.boundary != null) return undefined;
  const adapterId = lastAdapterFor(store, task.parentTaskId);
  if (adapterId === undefined || requiredCapability !== `objective.fulfill.${adapterId}` || !isCodexProtocol(adapterId)) return undefined;
  const sessionId = codexSessionId(store, task.parentTaskId);
  return sessionId === undefined ? undefined : { adapterId, sessionId };
}
