/** Normalized status for a task/step created by an agent while working. */
export type AgentTaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped';

/** One task/step item in an agent-created checklist or plan. */
export interface AgentTaskItem {
  id?: string;
  title: string;
  status: AgentTaskStatus;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** Normalize status strings from Antigravity, Claude Code, Codex, and ACP into one enum. */
export function normalizeAgentTaskStatus(raw: unknown): AgentTaskStatus {
  if (typeof raw === 'boolean') return raw ? 'completed' : 'pending';
  if (typeof raw !== 'string') return 'pending';
  const normalized = raw
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (normalized === 'done' || normalized === 'completed' || normalized === 'complete' || normalized === 'succeeded' || normalized === 'success') {
    return 'completed';
  }
  if (normalized === 'in_progress' || normalized === 'running' || normalized === 'active' || normalized === 'working') {
    return 'in_progress';
  }
  if (normalized === 'failed' || normalized === 'error') {
    return 'failed';
  }
  if (normalized === 'skipped' || normalized === 'cancelled' || normalized === 'canceled') {
    return 'skipped';
  }
  return 'pending';
}

/**
 * Normalize an array of task/step/todo items from any agent protocol:
 * - Antigravity `update_steps`: `{ title, status }`
 * - Claude Code `TodoWrite`: `{ content, status, activeForm? }`
 * - Claude Code `TaskCreate`/`TaskUpdate`: `{ id, subject, status }`
 * - Codex `todo_list`: `{ text, completed }`
 * - Codex `turn/plan/updated`: `{ step, status }`
 * - ACP `plan`: `{ content, status }`
 */
export function normalizeAgentTasks(raw: unknown): AgentTaskItem[] {
  if (!Array.isArray(raw)) return [];
  const tasks: AgentTaskItem[] = [];
  for (const entry of raw) {
    const item = obj(entry);
    if (item === null) continue;
    const title = str(item['title'])
      ?? str(item['subject'])
      ?? str(item['content'])
      ?? str(item['text'])
      ?? str(item['step'])
      ?? str(item['description']);
    if (title === undefined) continue;
    const status = item['status'] !== undefined
      ? normalizeAgentTaskStatus(item['status'])
      : normalizeAgentTaskStatus(item['completed']);
    const id = str(item['id']);
    tasks.push({ ...(id !== undefined ? { id } : {}), title, status });
  }
  return tasks;
}

/** Compact label for a checklist summary row, e.g. "Tasks · 2/5 done". */
export function agentTasksLabel(tasks: readonly AgentTaskItem[]): string {
  if (tasks.length === 0) return 'Tasks updated';
  const done = tasks.filter((task) => task.status === 'completed').length;
  return `Tasks · ${done}/${tasks.length} done`;
}

/** Plain-text fallback representation for compact detail views. */
export function agentTasksDetail(tasks: readonly AgentTaskItem[]): string {
  return tasks.map((task) => {
    const mark = task.status === 'completed'
      ? '✓'
      : task.status === 'in_progress'
        ? '◐'
        : task.status === 'failed'
          ? '✕'
          : task.status === 'skipped'
            ? '–'
            : '○';
    return `${mark} ${task.title}`;
  }).join('\n');
}
