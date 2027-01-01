import { z } from 'zod';

// Flows: a canvas of agent steps joined by arrows. A step starts when every
// step pointing at it has finished, and is handed what they said. A flow runs
// by hand or on a schedule.

export const FLOW_MAX_NODES = 24;
/** Review steps: feedback rounds after which the flow proceeds anyway. */
export const DEFAULT_MAX_ROUNDS = 3;
/** Default pause duration for delay steps (in minutes). */
export const DEFAULT_DELAY_MINUTES = 15;
/** Default polling interval for watcher steps (in minutes). */
export const DEFAULT_WATCH_INTERVAL_MINUTES = 15;
/** Default items per batch for batch loader steps. */
export const DEFAULT_BATCH_SIZE = 3;
/** Default safety cap on batches emitted per run. */
export const DEFAULT_MAX_BATCHES = 20;
/** The two verdicts a review step's reply settles on. */
export type ReviewVerdict = 'approve' | 'revise';
export type FlowNodeKind = 'agent' | 'reply' | 'review' | 'condition' | 'delay' | 'notify' | 'watch' | 'batch';
/** Which channel a reply or review step listens on ('auto' uses whichever of email/Slack was used). */
export type FlowWaitChannel = 'auto' | 'email' | 'slack';
/** How a watcher step inspects its pinned URL for changes. */
export type FlowWatchMode = 'auto' | 'github' | 'webpage' | 'json';
/** How a batch loader splits upstream output into individual items. */
export type FlowBatchMode = 'auto' | 'json' | 'markdown' | 'lines' | 'delimiter';
/** What a batch loader does if one batch fails downstream. */
export type FlowBatchErrorPolicy = 'continue' | 'stop';

export interface FlowWatcherState {
  nodeId: string;
  url: string;
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
  lastError: string | null;
  hasBaseline: boolean;
}

export interface FlowNode {
  id: string;
  /** An agent step does work; a reply step pauses the flow until the user answers; a review step waits for a verdict and can send the work back; a watch step polls a URL and triggers on new changes; a batch step splits items into sequential batches. */
  kind?: FlowNodeKind;
  /** Reply and review steps: which channel to wait on (default 'auto' = email or Slack). */
  channel?: FlowWaitChannel;
  /** The agent that does the step (empty for built-in steps). */
  agentId: string;
  /** Review steps: selecting a CLI enables agent-directed feedback routing. */
  /** Run this step on this CLI instead of the agent's first available one. */
  cli?: string;
  /** Model and effort for that CLI; omitted means Auto. */
  model?: string;
  effort?: string;
  /** Reply and review steps: how long to wait for the answer before giving up. */
  waitHours?: number;
  /** Delay steps: how many minutes to pause before continuing. */
  waitMinutes?: number;
  /** Condition steps: regex or keyword pattern matched against previous output (blank = non-empty check). */
  condition?: string;
  /** Notify steps: optional email subject or notification heading. */
  subject?: string;
  /** Watch steps: URL to watch (e.g. GitHub repo/README, job board, webpage, or JSON feed). */
  watchUrl?: string;
  /** Watch steps: polling interval in minutes (default 15). */
  watchIntervalMinutes?: number;
  /** Watch steps: how to inspect the target URL (default 'auto'). */
  watchMode?: FlowWatchMode;
  /** Watch steps: optional regex/keyword filter; only trigger when detected changes match. */
  watchFilter?: string;
  /** Watch steps: whether background polling is enabled (default true). */
  watchEnabled?: boolean;
  /** Batch steps: number of items per batch (default 3). */
  batchSize?: number;
  /** Batch steps: how to split upstream data into items (default 'auto'). */
  batchMode?: FlowBatchMode;
  /** Batch steps: custom delimiter string when batchMode is 'delimiter'. */
  batchDelimiter?: string;
  /** Batch steps: maximum number of batches to run per flow execution (default 20). */
  maxBatches?: number;
  /** Batch steps: whether to continue remaining batches if one batch fails (default 'continue'). */
  onBatchError?: FlowBatchErrorPolicy;
  /** Review steps: send the feedback back to this step (a direct predecessor) for another pass. */
  loopTo?: string;
  /** Review steps: feedback rounds before the flow proceeds anyway (default 3). */
  maxRounds?: number;
  /** Review steps: what silence after waitHours means (default 'fail'). */
  onTimeout?: 'fail' | 'approve';
  /** What this step should do. `{{input}}` stands for the flow's input text. */
  prompt: string;
  x: number;
  y: number;
}

/** A run may contain generated bookkeeping nodes that are never editable or saved. */
/** A step as a run executes it. `attemptOf`: the saved step a rewind or batch expansion re-runs. */
export type FlowExecutionNode = Omit<FlowNode, 'kind'> & {
  kind?: FlowNodeKind | 'rewind' | 'batch_item';
  attemptOf?: string;
  batchIndex?: number;
  batchTotal?: number;
};
/**
 * A branch condition on an arrow leaving a reply or review step: the reply
 * text is matched against `match` (case-insensitively) and the first arrow
 * whose condition fires stores its `label` as the step's branch, which is
 * what decides which arrows continue. `label` is free-form for reply steps
 * and exactly 'approve' | 'revise' for review steps; a review step's arrow
 * may omit `match` to fire on the built-in verdict instead.
 */
export interface FlowBranch { label: string; match?: string | undefined }
export interface FlowEdge { from: string; to: string; when?: FlowBranch | undefined }
/** A 5-field cron expression in the computer's local time. */
export interface FlowSchedule { cron: string; enabled: boolean }

export interface AgentFlow {
  id: string;
  name: string;
  /** Text every run starts from; steps see it as `{{input}}`. */
  input: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  schedule: FlowSchedule | null;
  /** When true, automatic triggers (schedule & watchers) are paused without clearing them. */
  paused: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type FlowNodeStatus = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
export interface FlowRunNode {
  nodeId: string; status: FlowNodeStatus; taskId: string | null; output: string; note: string;
  /** The saved step this is (a rewind or batch expansion re-runs steps as fresh copies with new ids). */
  stepId: string;
  /** Which run of that step this is: 1, then 2, 3… after each rewind or batch. */
  attempt: number;
  /** Review steps: how many feedback rounds have come back so far. */
  rounds?: number;
  /** The branch a reply or review step settled on; which arrows continue. */
  branch?: string;
  /** Batch steps: 1-based batch index and total batch count when part of a batch loop. */
  batchIndex?: number;
  batchTotal?: number;
}
export interface FlowRun {
  id: string;
  flowId: string;
  trigger: 'manual' | 'schedule' | 'watch';
  status: 'running' | 'paused' | 'done' | 'failed';
  /** The input this run started from. */
  input: string;
  startedAt: string;
  pausedAt: string | null;
  finishedAt: string | null;
  nodes: FlowRunNode[];
}

const id = z.string().trim().min(1).max(64);
const branch = z.object({ label: z.string().trim().min(1).max(40), match: z.string().min(1).max(200).optional() });
export const FlowInputSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  input: z.string().max(10_000).default(''),
  nodes: z.array(z.object({
    id, kind: z.enum(['agent', 'reply', 'review', 'condition', 'delay', 'notify', 'watch', 'batch']).optional(), channel: z.enum(['auto', 'email', 'slack']).optional(), agentId: z.string().max(64), waitHours: z.number().int().min(1).max(24 * 14).optional(),
    waitMinutes: z.number().int().min(1).max(60 * 24 * 7).optional(), condition: z.string().max(500).optional(), subject: z.string().max(200).optional(),
    watchUrl: z.string().trim().max(2_000).optional(), watchIntervalMinutes: z.number().int().min(1).max(60 * 24).optional(),
    watchMode: z.enum(['auto', 'github', 'webpage', 'json']).optional(), watchFilter: z.string().max(500).optional(), watchEnabled: z.boolean().optional(),
    batchSize: z.number().int().min(1).max(50).optional(), batchMode: z.enum(['auto', 'json', 'markdown', 'lines', 'delimiter']).optional(),
    batchDelimiter: z.string().max(100).optional(), maxBatches: z.number().int().min(1).max(100).optional(), onBatchError: z.enum(['continue', 'stop']).optional(),
    cli: z.string().regex(/^[\w:.-]{1,200}$/).optional(), model: z.string().regex(/^[\w./:@-]{1,100}$/).optional(), effort: z.string().regex(/^[a-z]{2,12}$/).optional(),
    loopTo: id.optional(), maxRounds: z.number().int().min(1).max(10).optional(), onTimeout: z.enum(['fail', 'approve']).optional(),
    prompt: z.string().max(10_000), x: z.number().finite(), y: z.number().finite(),
  }).refine((node) => node.kind === 'reply' || node.kind === 'review' || node.kind === 'condition' || node.kind === 'delay' || node.kind === 'notify' || node.kind === 'watch' || node.kind === 'batch' || z.string().uuid().safeParse(node.agentId).success, { message: 'A step needs an agent.' })
    .refine((node) => node.kind === 'review' || (node.loopTo === undefined && node.maxRounds === undefined && node.onTimeout === undefined), { message: 'Only a review step can send work back.' })).min(1).max(FLOW_MAX_NODES),
  edges: z.array(z.object({ from: id, to: id, when: branch.optional() })).max(FLOW_MAX_NODES * FLOW_MAX_NODES),
  schedule: z.object({ cron: z.string().trim().min(1).max(100), enabled: z.boolean() }).nullable().default(null),
});
export type FlowInput = z.infer<typeof FlowInputSchema>;

function isValidWatchUrl(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const trimmed = raw.trim();
  if (trimmed === '') return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Why a flow can't be saved or run, or undefined when it is sound. */
export function flowProblem(
  nodes: readonly { id: string; kind?: FlowExecutionNode['kind'] | undefined; loopTo?: string | undefined; watchUrl?: string | undefined; watchFilter?: string | undefined }[],
  edges: readonly { from: string; to: string; when?: FlowBranch | undefined }[],
): string | undefined {
  const ids = new Set(nodes.map((node) => node.id));
  if (ids.size !== nodes.length) return 'Two steps share an id.';
  for (const node of nodes) {
    if (node.kind === 'watch') {
      if (!isValidWatchUrl(node.watchUrl)) return 'A watcher step needs a valid http:// or https:// URL to watch.';
      const filter = node.watchFilter?.trim();
      if (filter !== undefined && filter !== '') {
        try { new RegExp(filter, 'i'); } catch { return 'A watcher filter is not a valid regex pattern.'; }
      }
      if (edges.some((edge) => edge.to === node.id)) return 'A watcher step starts the flow and cannot have incoming arrows.';
    }
    if (node.loopTo === undefined) continue;
    // The loop is a field, not a back-edge: the graph stays a DAG, and only a
    // review step may reset a direct predecessor of itself.
    if (node.kind !== 'review') return 'Only a review step can send work back to an earlier step.';
    if (node.loopTo === node.id || !ids.has(node.loopTo)) return 'A review step must send work back to a step that exists.';
    if (!edges.some((edge) => edge.from === node.loopTo && edge.to === node.id)) return 'A review step can only send work back to a step it waits on directly.';
  }
  for (const edge of edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) return 'An arrow points at a step that does not exist.';
    if (edge.from === edge.to) return 'A step cannot wait for itself.';
    if (edge.when !== undefined) {
      const source = nodes.find((node) => node.id === edge.from);
      if (source?.kind !== 'reply' && source?.kind !== 'review' && source?.kind !== 'condition') return 'Only a reply or review step, or a condition step, can branch.';
      if (edge.when.label.trim() === '') return 'A branch needs a name.';
      const match = edge.when.match?.trim();
      if (match !== undefined && match !== '') {
        try { new RegExp(match, 'i'); } catch { return 'A branch condition is not a valid pattern.'; }
      } else if (source.kind !== 'review' && source.kind !== 'condition') {
        return 'A reply step’s branch needs a pattern to match what came back.';
      }
      if (source.kind === 'review' && edge.when.label !== 'approve' && edge.when.label !== 'revise') return 'A review step’s arrows are labelled “approve” or “revise”.';
    }
  }
  const waiting = new Map(nodes.map((node) => [node.id, edges.filter((edge) => edge.to === node.id).length]));
  const queue = nodes.filter((node) => waiting.get(node.id) === 0).map((node) => node.id);
  let seen = 0;
  while (queue.length > 0) {
    const current = queue.pop()!;
    seen += 1;
    for (const edge of edges) {
      if (edge.from !== current) continue;
      const left = (waiting.get(edge.to) ?? 0) - 1;
      waiting.set(edge.to, left);
      if (left === 0) queue.push(edge.to);
    }
  }
  if (seen !== nodes.length) return 'The arrows form a loop; a step cannot wait on itself through other steps.';

  // Prevent nested batch loaders (a batch step downstream of another batch step).
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    if (node.kind !== 'batch') continue;
    const visited = new Set<string>();
    const stack = edges.filter((edge) => edge.from === node.id).map((edge) => edge.to);
    while (stack.length > 0) {
      const nextId = stack.pop()!;
      if (visited.has(nextId)) continue;
      visited.add(nextId);
      if (byId.get(nextId)?.kind === 'batch') return 'A batch loader cannot be placed downstream of another batch loader.';
      for (const edge of edges) {
        if (edge.from === nextId) stack.push(edge.to);
      }
    }
  }
  return undefined;
}

export const DEFAULT_REPLY_HOURS = 24;
