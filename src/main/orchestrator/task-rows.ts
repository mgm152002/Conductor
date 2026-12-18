import type { Task, TaskState } from '@shared/domain';

// Lists and live updates must agree even before the renderer opens a thread.
// The (task_id, ordinal) index lets SQLite seek directly to the last assignment.
export const TASK_SELECT = `SELECT id, workspace_id, objective, acceptance_criteria, state,
    context_refs, recommended_next_action, last_verified_checkpoint_id, thread_id, parent_task_id,
    title, pr_number, pr_url, pr_state, created_at, updated_at,
    json_extract(run_options, '$.supersededBy') AS superseded_by,
    json_extract(run_options, '$.contextBoundary') AS context_boundary,
    COALESCE(
      (SELECT assigned_adapter_id FROM task_steps
       WHERE task_id = tasks.id AND assigned_adapter_id IS NOT NULL AND assigned_adapter_id != ''
       ORDER BY ordinal DESC, rowid DESC LIMIT 1),
      (SELECT planner_adapter_id FROM task_plans WHERE task_id = tasks.id),
      json_extract(run_options, '$.mainAgentId')
    ) AS last_adapter_id
  FROM tasks`;

export interface TaskRow {
  id: string;
  workspace_id: string;
  objective: string;
  acceptance_criteria: string;
  state: TaskState;
  context_refs: string;
  last_adapter_id: string | null;
  recommended_next_action: string | null;
  last_verified_checkpoint_id: string | null;
  thread_id?: string | null;
  parent_task_id?: string | null;
  title?: string | null;
  pr_number?: number | null;
  pr_url?: string | null;
  pr_state?: string | null;
  superseded_by?: string | null;
  context_boundary?: string | null;
  created_at: string;
  updated_at: string;
}

export function rowToTask(row: TaskRow): Task {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    objective: row.objective,
    acceptanceCriteria: JSON.parse(row.acceptance_criteria) as string[],
    state: row.state,
    contextRefs: JSON.parse(row.context_refs) as string[],
    ...(typeof row.last_adapter_id === 'string' && row.last_adapter_id ? { lastAdapterId: row.last_adapter_id } : {}),
    ...(row.recommended_next_action !== null
      ? { recommendedNextAction: row.recommended_next_action }
      : {}),
    ...(row.last_verified_checkpoint_id !== null
      ? { lastVerifiedCheckpointId: row.last_verified_checkpoint_id }
      : {}),
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
    ...(row.parent_task_id ? { parentTaskId: row.parent_task_id } : {}),
    ...(row.title ? { title: row.title } : {}),
    ...(row.pr_number ? { prNumber: row.pr_number } : {}),
    ...(row.pr_url ? { prUrl: row.pr_url } : {}),
    ...(row.pr_state === 'open' || row.pr_state === 'closed' || row.pr_state === 'merged' ? { prState: row.pr_state } : {}),
    ...(typeof row.superseded_by === 'string' && row.superseded_by !== '' ? { supersededBy: row.superseded_by } : {}),
    ...(row.context_boundary === 'clear' || row.context_boundary === 'compact' ? { contextBoundary: row.context_boundary } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
