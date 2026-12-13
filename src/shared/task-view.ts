import type { AttachmentRef } from './attachments';
import type { ApprovalRequest, Task, TaskEvent, TaskStep } from './domain';
import type { TaskPlanView } from './plan';
import type { TaskUsage } from './usage';

/** Metadata for an output actually recorded by a task, never input context. */
export interface ArtifactSummary {
  id: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  stepId?: string;
  createdAt: string;
  /** True for a file the agent handed back on purpose (not a stored copy of its output). */
  delivered?: boolean;
}

export interface TaskCriterionResult {
  criterion: string;
  index: number;
  satisfied: boolean;
  detail?: string;
}

/** Persisted verification evidence; task state alone is not proof of success. */
export interface TaskVerification {
  checkpointId: string;
  verified: boolean;
  verifiedAt?: string;
  finished: boolean;
  criteria: TaskCriterionResult[];
}

export interface TaskDetails {
  task: Task;
  steps: TaskStep[];
  events: TaskEvent[];
  artifacts: ArtifactSummary[];
  attachments: AttachmentRef[];
  approvals: ApprovalRequest[];
  verification: TaskVerification | null;
  /** Plan mode: the plan and its waves (null for a single-agent task). */
  plan?: TaskPlanView | null;
  /** Token usage recorded for this task. */
  usage?: TaskUsage;
  /** Set while the task waits for an agent's usage limit to reset. */
  limitWait?: LimitWait;
  /** Latest context-window usage the agent reported for this task. */
  context?: ContextUsage;
}

/** A task parked until an agent's usage limit resets. */
export interface LimitWait {
  adapterId: string;
  /** ISO time the limit resets. */
  resetsAt: string;
  /** Whether the thread resumes by itself at the reset. */
  autoResume: boolean;
}

/**
 * How full the agent's context window is, normalized across CLIs. The window
 * size is only present when the agent (or its model) reports one.
 */
export interface ContextUsage {
  usedTokens: number;
  windowTokens?: number;
  adapterId?: string;
  /** ISO time of the report. */
  at: string;
}

export interface ArtifactPreview {
  text: string;
  truncated: boolean;
}

/** A file in the project's working tree that differs from the last commit. */
export type ChangedFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted';

export interface ChangedFile {
  /** Path relative to the workspace root, using forward slashes. */
  path: string;
  /** Previous path when the change is a rename. */
  previousPath?: string;
  status: ChangedFileStatus;
  additions?: number;
  deletions?: number;
}

export interface ChangedFileDiff {
  path: string;
  /** Unified diff text. Empty when the file has no textual changes. */
  patch: string;
  truncated: boolean;
}

/** Uncommitted files in a workspace, plus whether the folder is a Git repo. */
export interface WorkspaceChanges {
  files: ChangedFile[];
  /** False when the workspace folder is not inside a Git work tree. */
  isRepository: boolean;
  /** True when these changes come from the thread's own Git worktree. */
  worktree?: boolean;
  shared?: boolean;
  /** The thread worktree's branch, e.g. `conductor/<thread>`. */
  branch?: string;
  /**
   * Base ref the branch is compared against (e.g. `main`) when committed
   * branch changes are included — after a PR is raised the worktree is clean
   * against HEAD, but its commits still differ from this base.
   */
  baseBranch?: string;
}
