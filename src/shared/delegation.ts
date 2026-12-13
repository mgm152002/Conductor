import { z } from 'zod';
import type { PermissionProfile, TaskState } from './domain';

export const DELEGATION_ROLES = ['implementation', 'research', 'review', 'design', 'test', 'general'] as const;
export type DelegationRole = (typeof DELEGATION_ROLES)[number];

export const DELEGATION_ISOLATIONS = ['shared', 'worktree'] as const;
export type DelegationIsolation = (typeof DELEGATION_ISOLATIONS)[number];

export const DELEGATION_MODES = ['async', 'wait'] as const;
export type DelegationMode = (typeof DELEGATION_MODES)[number];

export type DelegationWorkState =
  | 'working'
  | 'waiting_for_approval'
  | 'waiting_for_question'
  | 'waiting_for_children'
  | 'result_available'
  | 'failed'
  | 'cancelled';

/** True while a delegated subagent is still running or awaiting interaction. */
export function isDelegationActive(state: DelegationWorkState): boolean {
  return state === 'working'
    || state === 'waiting_for_children'
    || state === 'waiting_for_approval'
    || state === 'waiting_for_question';
}

/** Maximum parent -> child -> grandchild delegation nesting depth. */
export const MAX_DELEGATION_DEPTH = 3;

/** MCP server key injected into agent runs for T3-style dynamic subagents. */
export const ORCHESTRATOR_MCP_KEY = 'conductor_orchestrator';

export const ORCHESTRATOR_TOOLS = [
  'orchestrator_capabilities',
  'delegate_task',
  'task_status',
  'task_cancel',
] as const;

export interface DelegatedSubagent {
  id: string;
  parentTaskId: string;
  parentThreadKey: string;
  childTaskId: string;
  childThreadKey: string;
  workspaceId: string;
  title: string;
  role: DelegationRole;
  prompt: string;
  agentId?: string;
  agentName?: string;
  model?: string;
  effort?: string;
  isolation: DelegationIsolation;
  mode: DelegationMode;
  depth: number;
  workState: DelegationWorkState;
  taskState: TaskState;
  pendingApprovals: number;
  pendingQuestions: number;
  activeChildren: number;
  summary?: string;
  error?: string;
  deliveredAt?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface DelegationParentLink {
  delegationId: string;
  parentTaskId: string;
  parentThreadKey: string;
  parentTitle: string;
  role: DelegationRole;
  depth: number;
}

export interface DelegationLineage {
  threadKey: string;
  parent?: DelegationParentLink;
  children: DelegatedSubagent[];
}

export interface DelegationListRequest {
  threadKey: string;
}

export interface DelegationSendRequest {
  delegationId: string;
  message: string;
}

export interface DelegationCancelRequest {
  delegationId: string;
}

export interface DelegationChangedEvent {
  parentThreadKey: string;
  childThreadKey: string;
  delegationId: string;
}

export const DelegateTaskInputSchema = z.object({
  task: z.string().trim().min(1).max(32_000),
  title: z.string().trim().min(1).max(160).optional(),
  role: z.enum(DELEGATION_ROLES).optional(),
  isolation: z.enum(DELEGATION_ISOLATIONS).optional(),
  mode: z.enum(DELEGATION_MODES).optional(),
  timeoutMs: z.number().int().min(1_000).max(45_000).optional(),
  permissionProfile: z.enum(['read_only', 'assisted_execution', 'trusted_automation']).optional(),
  target: z.object({
    agentId: z.string().trim().min(1).max(120).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    effort: z.string().trim().min(1).max(40).optional(),
  }).optional(),
});

export type DelegateTaskInput = z.infer<typeof DelegateTaskInputSchema>;

const PROFILE_RANK: Record<PermissionProfile, number> = {
  read_only: 0,
  assisted_execution: 1,
  trusted_automation: 2,
};

/** Cap a requested child permission profile so it can never exceed its parent's profile. */
export function capChildPermissionProfile(
  parent: PermissionProfile,
  requested?: PermissionProfile,
): PermissionProfile {
  if (requested === undefined) return parent;
  return PROFILE_RANK[requested] <= PROFILE_RANK[parent] ? requested : parent;
}

/** Concise orchestration instructions given to Work threads so agents use dynamic subagents instead of manual plan mode. */
export function orchestrationGuidance(isChild: boolean): string {
  if (isChild) {
    return [
      '## Delegated Subagent',
      'You are running as a delegated subagent for a parent thread. Do the assigned work yourself and return a clear, concise final result.',
      'Do not spawn further subagents unless your task explicitly asks you to.',
    ].join('\n');
  }
  return [
    '## Subagent Orchestration',
    'For parallel, independent, or specialized work (research, implementation in an isolated worktree, code review, testing, or running a different model/provider), use Conductor\'s orchestration MCP tools:',
    '- `orchestrator_capabilities`: list available agents, account profiles, models, and permission modes.',
    '- `delegate_task`: start a child subagent with a clear `task` brief (it starts with no parent history). Set `isolation: "worktree"` for an isolated git checkout, or `"shared"` (default) to work in your current checkout. Use `mode: "async"` (default) to run in the background and wake you automatically when finished, or `mode: "wait"` (max 45s) only if you need the result immediately.',
    '- `task_status`: read a delegated child\'s live state and final `summary`. Do not poll in a loop — for async children, finish your turn and Conductor will wake you when they finish.',
    '- `task_cancel`: cancel a running child subagent you no longer need.',
  ].join('\n');
}
