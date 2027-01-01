import { randomUUID } from 'node:crypto';
import type { Task } from '@shared/domain';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_DELAY_MINUTES,
  DEFAULT_MAX_BATCHES,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_REPLY_HOURS,
  DEFAULT_WATCH_INTERVAL_MINUTES,
  flowProblem,
  type AgentFlow,
  type FlowEdge,
  type FlowExecutionNode,
  type FlowInput,
  type FlowNode,
  type FlowNodeStatus,
  type FlowRun,
  type FlowSchedule,
  type FlowWatcherState,
  type ReviewVerdict,
} from '@shared/agent-flows';
import type { Store } from '../db/types';
import { nextCronRun } from './cron';
import type { TaskCreator, ReplyReader } from './sandbox-agents';
import { draftPrompt, parseDraft } from './flow-draft';
import { applyFeedbackDecision, feedbackPrompt, feedbackRetryPrompt, safeParseFeedbackDecision } from './flow-feedback';
import { checkWatchTarget } from './flow-watcher';
import { chunkItems, downstreamSubgraph, expandBatchGraph, parseBatchItems } from './flow-batch';
import type { AgentMail, MailMessage } from './agentmail';
import type { SlackBot, SlackMessage } from './slack-bot';

const SETTLED = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'RECOVERABLE_INTERRUPTION']);
const MAX_HANDOFF = 6_000;
const MAX_BATCH_HANDOFF = 12_000;
const MAX_OUTPUT = 100_000;
const TICK_MS = 30_000;
/** Sandbox keys starting with `group-` use the shared workspace volume. */
const FLOW_SANDBOX_PREFIX = 'group-flow-';
/** The sandbox every step of a flow shares. */
export const flowSandboxKey = (flowId: string): string => `${FLOW_SANDBOX_PREFIX}${flowId}`;

interface FlowRow { id: string; name: string; input: string; nodes: string; edges: string; schedule: string | null; paused: number; next_run_at: string | null; last_run_at: string | null; created_at: string; updated_at: string }
interface RunRow { id: string; flow_id: string; trigger: 'manual' | 'schedule'; status: 'running' | 'done' | 'failed'; input: string; definition: string; started_at: string; paused_at: string | null; finished_at: string | null }
interface NodeRow { run_id: string; node_id: string; status: FlowNodeStatus; task_id: string | null; output: string; note: string; started_at: string | null; rounds: number; branch: string | null; pending_input: string | null }
interface WatcherRow { flow_id: string; node_id: string; url: string; etag: string | null; last_modified: string | null; last_hash: string | null; last_snapshot: string | null; last_checked_at: string | null; last_changed_at: string | null; last_error: string | null }
export interface RunThreadState {
  mailThreadId?: string;
  mailReplyMessageId?: string;
  mailSubject?: string;
  slackThreadTs?: string;
}

export interface RunThreadContext extends RunThreadState {
  runId: string;
}

interface Definition {
  name: string;
  nodes: FlowExecutionNode[];
  edges: FlowEdge[];
  feedbackMessages?: string[];
  /** Shared thread ids for this workflow run so all agent messages & confirmations stay in one thread. */
  thread?: RunThreadState;
  /** Set when this run was triggered by a pinned watcher step. */
  triggeredBy?: 'watch';
  /** Pre-computed watcher diff output keyed by watcher nodeId. */
  watchTriggerOutput?: Record<string, string>;
}

/** Reply and review steps both pause the flow on an email or Slack message from the user. */
const isWaitKind = (kind: FlowExecutionNode['kind']): kind is 'reply' | 'review' => kind === 'reply' || kind === 'review';
/** Built-in control/notification steps that do not run as a sandbox agent. */
const isSystemKind = (kind: FlowExecutionNode['kind']): boolean =>
  kind === 'reply' || kind === 'review' || kind === 'condition' || kind === 'delay' || kind === 'notify' || kind === 'watch' || kind === 'batch' || kind === 'batch_item';

function formatDelayLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} h` : `${minutes} min`;
}

/**
 * Which saved step each node of a run belongs to, and which attempt of it it is. A rewind adds
 * fresh copies with new ids and marks them `attemptOf`; copies made before that mark existed
 * are matched to the earlier node doing the same work (same kind, agent, CLI and prompt).
 */
export function stepsOf(nodes: readonly FlowExecutionNode[]): Map<string, { stepId: string; attempt: number; order: number }> {
  const out = new Map<string, { stepId: string; attempt: number; order: number }>();
  const count = new Map<string, number>();
  const work = (node: FlowExecutionNode): string => JSON.stringify([node.kind ?? 'agent', node.agentId, node.cli ?? '', node.prompt]);
  const firstWith = new Map<string, string>();
  // Copies are appended after the rewind that made them; saved steps all come before any rewind.
  let rewound = false;
  nodes.forEach((node, order) => {
    if (node.kind === 'rewind') rewound = true;
    const stepId = node.attemptOf ?? (node.kind === 'rewind' || !rewound ? node.id : firstWith.get(work(node)) ?? node.id);
    if (node.kind !== 'rewind' && !firstWith.has(work(node))) firstWith.set(work(node), stepId);
    const attempt = (count.get(stepId) ?? 0) + 1;
    count.set(stepId, attempt);
    out.set(node.id, { stepId, attempt, order });
  });
  return out;
}

export interface FlowServiceDeps {
  store: Store;
  /** The sandbox agents a flow's steps run as. */
  agents: {
    get(id: string): { id: string; name: string } | undefined;
    list(): Array<{ id: string; name: string; description: string }>;
    startingCli(agentId: string, preferred?: string, anyCli?: boolean): string;
    bindThread(threadId: string, agentId: string): void;
  };
  /** The hidden workspace agent chats use. */
  workspaceId: () => string;
  /** The email inbox reply steps wait on. */
  mail?: AgentMail;
  /** Optional Slack bot for posting in workflow threads and receiving review/reply messages. */
  slack?: SlackBot;
  /** Optional fetch implementation for watcher polling (defaults to global fetch). */
  fetch?: typeof fetch;
  now?: () => Date;
}

const parse = <T>(text: string, fallback: T): T => { try { return JSON.parse(text) as T; } catch { return fallback; } };

/** The label of the first arrow out of `nodeId` whose condition the reply text matches, or null when none fires. */
function matchBranch(definition: Definition, nodeId: string, text: string): string | null {
  for (const edge of definition.edges) {
    if (edge.from !== nodeId || edge.when?.match === undefined || edge.when.match.trim() === '') continue;
    try { if (new RegExp(edge.when.match, 'i').test(text)) return edge.when.label; } catch { /* an invalid pattern is refused when the flow is saved */ }
  }
  return null;
}

// Heuristic verdicts when a review flow brings no conditions of its own.
// Explicit "no changes" phrasing is checked before change-request words so
// "no changes needed" does not read as a request for changes; anything still
// ambiguous goes back for another pass, which maxRounds bounds anyway. A
// flow's own branch conditions always decide first.
const CLEAR_APPROVE = /\b(no changes|nothing to (?:change|fix|edit)|all (?:good|clear|fine)|looks perfect|perfect|great work|good to (?:go|merge)|ready to (?:ship|publish|merge))\b/i;
const CHANGE_WORDS = /\b(revise|rework|redo|fix(?:es|ed)?|changes?|not (?:yet )?approved|doesn'?t work|wrong|too (?:long|short|wordy)|again|try again|nope|reject(?:ed)?|disagree|improve|tighten|shorten|expand)\b/i;
const APPROVE_WORDS = /\b(approv(?:e|ed|al)|looks good|lgtm|ship it|go ahead|accepted|yes|yep|ok(?:ay)?|fine|great|send it)\b/i;

/** The verdict a review step's reply settles on: the flow's conditions first, then the phrasing heuristics. */
function classifyReview(definition: Definition, node: FlowExecutionNode, text: string): ReviewVerdict {
  const conditioned = matchBranch(definition, node.id, text);
  if (conditioned !== null) return conditioned === 'approve' ? 'approve' : 'revise';
  if (CLEAR_APPROVE.test(text)) return 'approve';
  if (CHANGE_WORDS.test(text)) return 'revise';
  return APPROVE_WORDS.test(text) ? 'approve' : 'revise';
}

/** Flows of agent steps: saved on a canvas, run by hand or on a cron schedule. */
export class AgentFlowService {
  private createTask: TaskCreator | undefined;
  private readReply: ReplyReader | undefined;
  private canceller: ((taskId: string) => Promise<unknown>) | undefined;
  private planner: ((prompt: string) => Promise<string | undefined>) | undefined;
  private feedbackRouter: ((input: { prompt: string; cli: string; model?: string; effort?: string }) => Promise<string | undefined>) | undefined;
  private readonly routing = new Set<string>();
  private readonly runLocks = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopMail: (() => void) | undefined;
  private stopSlack: (() => void) | undefined;

  constructor(private readonly deps: FlowServiceDeps) {}

  setTaskCreator(create: TaskCreator): void { this.createTask = create; }
  setReplyReader(read: ReplyReader): void { this.readReply = read; }
  setTaskCanceller(cancel: (taskId: string) => Promise<unknown>): void { this.canceller = cancel; }
  setPlanner(ask: (prompt: string) => Promise<string | undefined>): void { this.planner = ask; }

  setFeedbackRouter(route: NonNullable<AgentFlowService['feedbackRouter']>): void { this.feedbackRouter = route; }

  /** A flow drafted from a description, not saved. */
  async draft(description: string): Promise<Omit<FlowInput, 'id'>> {
    const agents = this.deps.agents.list();
    if (agents.length === 0) throw new Error('Create at least one agent first; a flow is made of their steps.');
    if (this.planner === undefined) throw new Error('Conductor is still starting.');
    const mail = this.deps.mail?.status().configured === true;
    const reply = await this.planner(draftPrompt(description, agents, mail));
    if (reply === undefined || reply.trim() === '') throw new Error('No agent CLI answered. Sign in to one in Settings and try again.');
    const drafted = parseDraft(reply, agents, mail);
    if ('error' in drafted) throw new Error(drafted.error);
    return drafted.flow;
  }

  private now(): Date { return (this.deps.now ?? (() => new Date()))(); }
  private get db() { return this.deps.store.db; }

  // ---- flows ----------------------------------------------------------------

  private toFlow(row: FlowRow): AgentFlow {
    return {
      id: row.id, name: row.name, input: row.input, nodes: parse<FlowNode[]>(row.nodes, []), edges: parse<FlowEdge[]>(row.edges, []),
      schedule: row.schedule === null ? null : parse<FlowSchedule | null>(row.schedule, null),
      paused: row.paused === 1,
      nextRunAt: row.next_run_at, lastRunAt: row.last_run_at, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  list(): AgentFlow[] {
    return (this.db.prepare('SELECT * FROM agent_flows ORDER BY updated_at DESC').all() as FlowRow[]).map((row) => this.toFlow(row));
  }

  get(id: string): AgentFlow | undefined {
    const row = this.db.prepare('SELECT * FROM agent_flows WHERE id = ?').get(id) as FlowRow | undefined;
    return row === undefined ? undefined : this.toFlow(row);
  }

  save(input: FlowInput): AgentFlow {
    const problem = flowProblem(input.nodes, input.edges);
    if (problem !== undefined) throw new Error(problem);
    for (const node of input.nodes) if (!isSystemKind(node.kind) && this.deps.agents.get(node.agentId) === undefined) throw new Error('A step uses an agent that no longer exists.');
    let next: string | null = null;
    if (input.schedule !== null) {
      const at = nextCronRun(input.schedule.cron, this.now());
      if (at === undefined) throw new Error('That schedule is not a valid cron expression (minute hour day month weekday).');
      next = input.schedule.enabled ? at.toISOString() : null;
    }
    const now = this.now().toISOString();
    const id = input.id ?? randomUUID();
    const fields = [input.name, input.input, JSON.stringify(input.nodes), JSON.stringify(input.edges), input.schedule === null ? null : JSON.stringify(input.schedule), next];
    if (input.id !== undefined && this.get(input.id) !== undefined) {
      this.db.prepare('UPDATE agent_flows SET name=?, input=?, nodes=?, edges=?, schedule=?, next_run_at=?, updated_at=? WHERE id=?').run(...fields, now, id);
    } else {
      this.db.prepare('INSERT INTO agent_flows (id, name, input, nodes, edges, schedule, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, ...fields, now, now);
    }
    this.syncWatcherRows(id, input.nodes as FlowNode[]);
    return this.get(id)!;
  }

  private syncWatcherRows(flowId: string, nodes: readonly FlowNode[]): void {
    const watchNodes = new Map(
      nodes
        .filter((node) => node.kind === 'watch' && node.watchUrl !== undefined && node.watchUrl.trim() !== '')
        .map((node) => [node.id, node.watchUrl!.trim()]),
    );
    const existing = this.db.prepare('SELECT node_id, url FROM agent_flow_watchers WHERE flow_id = ?').all(flowId) as Array<{ node_id: string; url: string }>;
    for (const row of existing) {
      const nextUrl = watchNodes.get(row.node_id);
      if (nextUrl === undefined) {
        this.db.prepare('DELETE FROM agent_flow_watchers WHERE flow_id = ? AND node_id = ?').run(flowId, row.node_id);
      } else if (nextUrl !== row.url) {
        this.db.prepare(
          'UPDATE agent_flow_watchers SET url = ?, etag = NULL, last_modified = NULL, last_hash = NULL, last_snapshot = NULL, last_error = NULL WHERE flow_id = ? AND node_id = ?',
        ).run(nextUrl, flowId, row.node_id);
      }
    }
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM agent_flows WHERE id = ?').run(id);
  }

  /** Pause or resume automatic triggers (cron schedule and watchers) without clearing them. */
  setPaused(id: string, paused: boolean): AgentFlow {
    const flow = this.get(id);
    if (flow === undefined) throw new Error('That flow no longer exists.');
    const now = this.now();
    let nextRunAt = flow.nextRunAt;
    if (!paused && flow.schedule?.enabled === true) {
      nextRunAt = nextCronRun(flow.schedule.cron, now)?.toISOString() ?? null;
    }
    this.db.prepare('UPDATE agent_flows SET paused = ?, next_run_at = ?, updated_at = ? WHERE id = ?')
      .run(paused ? 1 : 0, nextRunAt, now.toISOString(), id);
    return this.get(id)!;
  }

  // ---- scheduling -----------------------------------------------------------

  /** Check for due flows now and every half minute. A flow overdue after the app was closed runs once. */
  start(): void {
    if (this.timer !== undefined) return;
    this.stopMail = this.deps.mail?.onMessage((message) => { void this.mailArrived(message).catch(() => undefined); });
    this.deps.mail?.listen();
    this.stopSlack = this.deps.slack?.onMessage((message) => { void this.slackArrived(message).catch(() => undefined); });
    this.deps.slack?.listen();
    void this.tick();
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    this.stopMail?.();
    this.stopMail = undefined;
    this.deps.mail?.stop();
    this.stopSlack?.();
    this.stopSlack = undefined;
    this.deps.slack?.stop();
  }

  async tick(): Promise<void> {
    await this.checkDelays().catch(() => undefined);
    await this.checkReplies().catch(() => undefined);
    await this.checkWatchers().catch(() => undefined);
    const now = this.now();
    const due = this.db.prepare('SELECT id FROM agent_flows WHERE paused = 0 AND next_run_at IS NOT NULL AND next_run_at <= ?').all(now.toISOString()) as Array<{ id: string }>;
    for (const { id } of due) {
      const flow = this.get(id);
      if (flow === undefined) continue;
      const at = flow.schedule?.enabled === true ? nextCronRun(flow.schedule.cron, now) : undefined;
      this.db.prepare('UPDATE agent_flows SET next_run_at = ? WHERE id = ?').run(at?.toISOString() ?? null, id);
      // One run at a time: a run that is still going swallows this firing.
      if (this.db.prepare("SELECT 1 FROM agent_flow_runs WHERE flow_id = ? AND status = 'running'").get(id) !== undefined) continue;
      await this.run(id, 'schedule').catch(() => undefined);
    }
  }

  // ---- watchers -------------------------------------------------------------

  /** Live polling state for all watcher nodes in a saved flow. */
  watcherStates(flowId: string): FlowWatcherState[] {
    const rows = this.db.prepare('SELECT * FROM agent_flow_watchers WHERE flow_id = ?').all(flowId) as WatcherRow[];
    return rows.map((row) => ({
      nodeId: row.node_id,
      url: row.url,
      lastCheckedAt: row.last_checked_at,
      lastChangedAt: row.last_changed_at,
      lastError: row.last_error,
      hasBaseline: row.last_hash !== null && row.last_hash !== '',
    }));
  }

  private async pollWatcherNode(
    flowId: string,
    node: FlowExecutionNode,
    now: Date,
  ): Promise<{ status: 'unchanged' | 'baseline' | 'changed' | 'error'; summary: string; matchedFilter: boolean }> {
    const url = (node.watchUrl ?? '').trim();
    if (url === '') return { status: 'error', summary: 'Watcher step has no URL configured.', matchedFilter: false };
    const prev = this.db.prepare('SELECT * FROM agent_flow_watchers WHERE flow_id = ? AND node_id = ?').get(flowId, node.id) as WatcherRow | undefined;
    const sameUrl = prev !== undefined && prev.url === url;
    const nowIso = now.toISOString();
    try {
      const result = await checkWatchTarget({
        url,
        mode: node.watchMode ?? 'auto',
        etag: sameUrl ? prev.etag : null,
        lastModified: sameUrl ? prev.last_modified : null,
        lastHash: sameUrl ? prev.last_hash : null,
        lastSnapshot: sameUrl ? prev.last_snapshot : null,
        filter: node.watchFilter ?? null,
        ...(this.deps.fetch !== undefined ? { fetchFn: this.deps.fetch } : {}),
      });
      const changedAt = result.status === 'changed' ? nowIso : (sameUrl ? prev.last_changed_at : null);
      this.db.prepare(`
        INSERT INTO agent_flow_watchers (flow_id, node_id, url, etag, last_modified, last_hash, last_snapshot, last_checked_at, last_changed_at, last_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(flow_id, node_id) DO UPDATE SET
          url = excluded.url,
          etag = excluded.etag,
          last_modified = excluded.last_modified,
          last_hash = excluded.last_hash,
          last_snapshot = excluded.last_snapshot,
          last_checked_at = excluded.last_checked_at,
          last_changed_at = excluded.last_changed_at,
          last_error = NULL
      `).run(flowId, node.id, url, result.etag, result.lastModified, result.hash, result.snapshot, nowIso, changedAt);
      return { status: result.status, summary: result.summary, matchedFilter: result.matchedFilter };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.db.prepare(`
        INSERT INTO agent_flow_watchers (flow_id, node_id, url, last_checked_at, last_error)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(flow_id, node_id) DO UPDATE SET
          url = excluded.url,
          last_checked_at = excluded.last_checked_at,
          last_error = excluded.last_error
      `).run(flowId, node.id, url, nowIso, message);
      return { status: 'error', summary: message, matchedFilter: false };
    }
  }

  /** Poll all due enabled watcher steps across saved flows and trigger runs when new changes appear. */
  async checkWatchers(): Promise<void> {
    const now = this.now();
    const nowMs = now.getTime();
    for (const flow of this.list()) {
      if (flow.paused) continue;
      for (const node of flow.nodes) {
        if (node.kind !== 'watch' || node.watchEnabled === false) continue;
        const url = (node.watchUrl ?? '').trim();
        if (url === '') continue;
        const state = this.db.prepare('SELECT last_checked_at FROM agent_flow_watchers WHERE flow_id = ? AND node_id = ?')
          .get(flow.id, node.id) as { last_checked_at: string | null } | undefined;
        const intervalMs = (node.watchIntervalMinutes ?? DEFAULT_WATCH_INTERVAL_MINUTES) * 60_000;
        if (state?.last_checked_at !== undefined && state.last_checked_at !== null) {
          const elapsed = nowMs - new Date(state.last_checked_at).getTime();
          if (elapsed < intervalMs) continue;
        }
        const checked = await this.pollWatcherNode(flow.id, node, now);
        if (checked.status !== 'changed' || !checked.matchedFilter) continue;
        // One run at a time: if a run is already going, do not overlap.
        if (this.db.prepare("SELECT 1 FROM agent_flow_runs WHERE flow_id = ? AND status = 'running'").get(flow.id) !== undefined) continue;
        await this.run(flow.id, 'watch', undefined, { [node.id]: checked.summary }).catch(() => undefined);
      }
    }
  }

  /** Immediately poll a single pinned watcher step (triggered from the Flow Inspector). */
  async checkWatcherNow(flowId: string, nodeId: string): Promise<{ status: 'unchanged' | 'baseline' | 'changed' | 'error'; summary: string; runId?: string }> {
    const flow = this.get(flowId);
    if (flow === undefined) throw new Error('That flow no longer exists.');
    const node = flow.nodes.find((item) => item.id === nodeId && item.kind === 'watch');
    if (node === undefined) throw new Error('That watcher step no longer exists.');
    const checked = await this.pollWatcherNode(flowId, node, this.now());
    if (checked.status === 'changed' && checked.matchedFilter) {
      const running = this.db.prepare("SELECT 1 FROM agent_flow_runs WHERE flow_id = ? AND status = 'running'").get(flowId);
      if (running === undefined) {
        const started = await this.run(flowId, 'watch', undefined, { [node.id]: checked.summary });
        return { status: checked.status, summary: checked.summary, runId: started.id };
      }
    }
    return { status: checked.status, summary: checked.summary };
  }

  /** The steps of one flow share one sandbox, so files (resumes, lists) carry from step to step and only one sandbox's memory is used. */
  sandboxScopeFor(taskId: string): { key: string; name: string; label: string } | undefined {
    const row = this.db.prepare(`SELECT r.flow_id AS id, r.definition FROM agent_flow_run_nodes n JOIN agent_flow_runs r ON r.id = n.run_id WHERE n.task_id = ?`).get(taskId) as { id: string; definition: string } | undefined;
    if (row === undefined) return undefined;
    return { key: flowSandboxKey(row.id), name: parse<Definition>(row.definition, { name: 'Workflow', nodes: [], edges: [] }).name, label: 'workflow' };
  }

  /** The agent a flow step's task runs as (steps are not part of the agent's own chats). */
  agentIdForTask(taskId: string): string | undefined {
    const row = this.db.prepare('SELECT n.node_id, r.definition FROM agent_flow_run_nodes n JOIN agent_flow_runs r ON r.id = n.run_id WHERE n.task_id = ?').get(taskId) as { node_id: string; definition: string } | undefined;
    if (row === undefined) return undefined;
    const agentId = parse<Definition>(row.definition, { name: '', nodes: [], edges: [] }).nodes.find((node) => node.id === row.node_id)?.agentId;
    return agentId === undefined || agentId === '' ? undefined : agentId;
  }

  /** Shared thread context for the workflow run owning `taskId`, so all agents post in one thread. */
  runThreadForTask(taskId: string): RunThreadContext | undefined {
    const row = this.db.prepare('SELECT r.id, r.definition FROM agent_flow_run_nodes n JOIN agent_flow_runs r ON r.id = n.run_id WHERE n.task_id = ?').get(taskId) as { id: string; definition: string } | undefined;
    if (row === undefined) return undefined;
    const def = parse<Definition>(row.definition, { name: '', nodes: [], edges: [] });
    return { runId: row.id, ...def.thread };
  }

  /** Persist a workflow run's email/Slack thread ids once any step posts or receives a reply in that run. */
  recordRunThread(taskId: string, patch: Partial<RunThreadState>): void {
    const row = this.db.prepare('SELECT r.id FROM agent_flow_run_nodes n JOIN agent_flow_runs r ON r.id = n.run_id WHERE n.task_id = ?').get(taskId) as { id: string } | undefined;
    if (row === undefined) return;
    this.updateRunThread(row.id, patch);
  }

  private updateRunThread(runId: string, patch: Partial<RunThreadState>): void {
    const row = this.db.prepare('SELECT definition FROM agent_flow_runs WHERE id = ?').get(runId) as { definition: string } | undefined;
    if (row === undefined) return;
    const def = parse<Definition>(row.definition, { name: '', nodes: [], edges: [] });
    const prev = def.thread ?? {};
    const next: RunThreadState = {
      ...prev,
      ...(patch.mailThreadId !== undefined && patch.mailThreadId !== '' ? { mailThreadId: prev.mailThreadId ?? patch.mailThreadId } : {}),
      ...(patch.mailReplyMessageId !== undefined && patch.mailReplyMessageId !== '' ? { mailReplyMessageId: patch.mailReplyMessageId } : {}),
      ...(patch.mailSubject !== undefined && patch.mailSubject !== '' ? { mailSubject: prev.mailSubject ?? patch.mailSubject } : {}),
      ...(patch.slackThreadTs !== undefined && patch.slackThreadTs !== '' ? { slackThreadTs: prev.slackThreadTs ?? patch.slackThreadTs } : {}),
    };
    def.thread = next;
    this.db.prepare('UPDATE agent_flow_runs SET definition = ? WHERE id = ?').run(JSON.stringify(def), runId);
  }

  /** Send a review step's action confirmation back into the workflow run's active Slack and/or email thread. */
  private async sendReviewConfirmation(runId: string, definition: Definition, message: string): Promise<void> {
    const row = this.db.prepare('SELECT definition FROM agent_flow_runs WHERE id = ?').get(runId) as { definition: string } | undefined;
    const latest = row !== undefined ? parse<Definition>(row.definition, definition) : definition;
    const thread = latest.thread;
    const slack = this.deps.slack;
    if (slack !== undefined && slack.status().configured && thread?.slackThreadTs !== undefined && thread.slackThreadTs !== '') {
      await slack.sendReply(message, undefined, { threadTs: thread.slackThreadTs }).catch(() => undefined);
    }
    const mail = this.deps.mail;
    if (mail !== undefined && mail.status().configured && thread?.mailThreadId !== undefined && thread.mailThreadId !== '') {
      const subject = thread.mailSubject !== undefined ? (thread.mailSubject.startsWith('Re:') ? thread.mailSubject : `Re: ${thread.mailSubject}`) : `Re: ${latest.name || 'Workflow review'}`;
      const sent = await mail.sendWithMeta(subject, message, undefined, {
        threadId: thread.mailThreadId,
        ...(thread.mailReplyMessageId !== undefined ? { replyToMessageId: thread.mailReplyMessageId } : {}),
      }).catch(() => undefined);
      if (sent !== undefined && sent.messageId !== '') {
        this.updateRunThread(runId, { mailReplyMessageId: sent.messageId });
      }
    }
  }

  /** Stop a run: cancel the steps that are working, skip the ones still waiting. */
  async stopRun(runId: string): Promise<FlowRun> {
    const run = this.db.prepare('SELECT status FROM agent_flow_runs WHERE id = ?').get(runId) as { status: string } | undefined;
    if (run === undefined) throw new Error('That run no longer exists.');
    if (run.status !== 'running') return this.runById(runId)!;
    const working = this.db.prepare("SELECT task_id FROM agent_flow_run_nodes WHERE run_id = ? AND status = 'running' AND task_id IS NOT NULL").all(runId) as Array<{ task_id: string }>;
    this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = 'Stopped by you.' WHERE run_id = ? AND status = 'running'").run(runId);
    this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'skipped', note = 'The run was stopped before this step.' WHERE run_id = ? AND status = 'waiting'").run(runId);
    this.db.prepare("UPDATE agent_flow_runs SET status = 'failed', paused_at = NULL, finished_at = ? WHERE id = ?").run(this.now().toISOString(), runId);
    for (const { task_id } of working) await this.canceller?.(task_id).catch(() => undefined);
    return this.runById(runId)!;
  }

  /** Pause a running flow immediately: cancel any in-flight steps and reset them to waiting so they re-run on resume. */
  async pauseRun(runId: string): Promise<FlowRun> {
    let toCancel: string[] = [];
    await this.withRunLock(runId, async () => {
      const run = this.db.prepare('SELECT status, paused_at FROM agent_flow_runs WHERE id = ?').get(runId) as { status: string; paused_at: string | null } | undefined;
      if (run === undefined) throw new Error('That run no longer exists.');
      if (run.status !== 'running' || run.paused_at !== null) return;
      const working = this.db.prepare("SELECT task_id FROM agent_flow_run_nodes WHERE run_id = ? AND status = 'running' AND task_id IS NOT NULL").all(runId) as Array<{ task_id: string }>;
      toCancel = working.map((row) => row.task_id);
      const pausedAt = this.now().toISOString();
      this.deps.store.transaction(({ db }) => {
        db.prepare('UPDATE agent_flow_runs SET paused_at = ? WHERE id = ?').run(pausedAt, runId);
        db.prepare("UPDATE agent_flow_run_nodes SET status = 'waiting', task_id = NULL, started_at = NULL, note = 'Paused by you — will re-run when resumed.' WHERE run_id = ? AND status = 'running'").run(runId);
      });
    });
    for (const taskId of toCancel) await this.canceller?.(taskId).catch(() => undefined);
    return this.runById(runId)!;
  }

  /** Resume a paused flow run from where it left off. */
  async resumeRun(runId: string): Promise<FlowRun> {
    let shouldAdvance = false;
    await this.withRunLock(runId, async () => {
      const run = this.db.prepare('SELECT status, paused_at FROM agent_flow_runs WHERE id = ?').get(runId) as { status: string; paused_at: string | null } | undefined;
      if (run === undefined) throw new Error('That run no longer exists.');
      if (run.status !== 'running' || run.paused_at === null) return;
      this.deps.store.transaction(({ db }) => {
        db.prepare('UPDATE agent_flow_runs SET paused_at = NULL WHERE id = ?').run(runId);
        db.prepare("UPDATE agent_flow_run_nodes SET note = '' WHERE run_id = ? AND status = 'waiting' AND note LIKE 'Paused by you%'").run(runId);
      });
      shouldAdvance = true;
    });
    if (shouldAdvance) await this.advance(runId);
    return this.runById(runId)!;
  }

  /** Recent runs of every flow, newest first, with the flow's name. */
  history(limit = 50): Array<FlowRun & { flowName: string; labels: Record<string, string> }> {
    const rows = this.db.prepare('SELECT r.id, r.definition, r.input FROM agent_flow_runs r ORDER BY r.started_at DESC LIMIT ?').all(limit) as Array<{ id: string; definition: string; input: string }>;
    return rows.flatMap((row) => {
      const run = this.runById(row.id);
      if (run === undefined) return [];
      const definition = parse<Definition>(row.definition, { name: 'Flow', nodes: [], edges: [] });
      const labels = Object.fromEntries(definition.nodes.map((node) => [
        node.id,
        node.kind === 'reply'
          ? 'Wait for your reply'
          : node.kind === 'review'
            ? 'Review: approve or send back'
            : node.kind === 'condition'
              ? 'Branch on output'
              : node.kind === 'delay'
                ? `Wait ${formatDelayLabel(node.waitMinutes ?? DEFAULT_DELAY_MINUTES)}`
                : node.kind === 'notify'
                  ? 'Send notification'
                  : node.kind === 'watch'
                    ? `Watch ${node.watchUrl ? node.watchUrl.replace(/^https?:\/\//i, '').slice(0, 42) : 'URL'}`
                    : node.kind === 'batch'
                      ? 'Batch loader'
                      : node.kind === 'batch_item'
                        ? `Batch ${node.batchIndex ?? '?'} of ${node.batchTotal ?? '?'}`
                        : node.kind === 'rewind'
                          ? 'Rewind with feedback'
                          : this.deps.agents.get(node.agentId)?.name ?? 'Agent',
      ]));
      const order = new Map(definition.nodes.map((node, index) => [node.id, index]));
      return [{ ...run, nodes: [...run.nodes].sort((a, b) => (order.get(a.nodeId) ?? 0) - (order.get(b.nodeId) ?? 0)), flowName: definition.name, labels }];
    });
  }

  // ---- runs -----------------------------------------------------------------

  /** Start a run. Resolves once the first steps are started. */
  async run(
    flowId: string,
    trigger: 'manual' | 'schedule' | 'watch',
    input?: string,
    watchTriggerOutput?: Record<string, string>,
  ): Promise<FlowRun> {
    const flow = this.get(flowId);
    if (flow === undefined) throw new Error('That flow no longer exists.');
    const problem = flowProblem(flow.nodes, flow.edges);
    if (problem !== undefined) throw new Error(problem);
    const runId = randomUUID();
    const now = this.now().toISOString();
    const definition: Definition = {
      name: flow.name,
      nodes: flow.nodes,
      edges: flow.edges,
      ...(trigger === 'watch' ? { triggeredBy: 'watch' as const } : {}),
      ...(watchTriggerOutput !== undefined ? { watchTriggerOutput } : {}),
    };
    const dbTrigger: 'manual' | 'schedule' = trigger === 'watch' ? 'schedule' : trigger;
    this.deps.store.transaction(({ db }) => {
      db.prepare("INSERT INTO agent_flow_runs (id, flow_id, trigger, status, input, definition, started_at) VALUES (?, ?, ?, 'running', ?, ?, ?)")
        .run(runId, flowId, dbTrigger, input ?? flow.input, JSON.stringify(definition), now);
      for (const node of flow.nodes) db.prepare("INSERT INTO agent_flow_run_nodes (run_id, node_id, status) VALUES (?, ?, 'waiting')").run(runId, node.id);
      db.prepare('UPDATE agent_flows SET last_run_at = ? WHERE id = ?').run(now, flowId);
    });
    await this.advance(runId);
    return this.runById(runId)!;
  }

  private runById(runId: string): FlowRun | undefined {
    const row = this.db.prepare('SELECT * FROM agent_flow_runs WHERE id = ?').get(runId) as RunRow | undefined;
    if (row === undefined) return undefined;
    const def = parse<Definition>(row.definition, { name: '', nodes: [], edges: [] });
    const steps = stepsOf(def.nodes);
    const defById = new Map(def.nodes.map((node) => [node.id, node]));
    const nodes = (this.db.prepare('SELECT * FROM agent_flow_run_nodes WHERE run_id = ?').all(runId) as NodeRow[])
      .map((node) => {
        const execNode = defById.get(node.node_id);
        return {
          nodeId: node.node_id, status: node.status, taskId: node.task_id, output: node.output, note: node.note,
          stepId: steps.get(node.node_id)?.stepId ?? node.node_id, attempt: steps.get(node.node_id)?.attempt ?? 1,
          ...(node.rounds > 0 ? { rounds: node.rounds } : {}), ...(node.branch !== null ? { branch: node.branch } : {}),
          ...(execNode?.batchIndex !== undefined ? { batchIndex: execNode.batchIndex } : {}),
          ...(execNode?.batchTotal !== undefined ? { batchTotal: execNode.batchTotal } : {}),
        };
      })
      // In the order the run added them, so a step's latest attempt comes last.
      .sort((a, b) => (steps.get(a.nodeId)?.order ?? 0) - (steps.get(b.nodeId)?.order ?? 0));
    const trigger: FlowRun['trigger'] = def.triggeredBy === 'watch' ? 'watch' : row.trigger;
    const status: FlowRun['status'] = row.status === 'running' && row.paused_at !== null ? 'paused' : row.status;
    return { id: row.id, flowId: row.flow_id, trigger, status, input: row.input, startedAt: row.started_at, pausedAt: row.paused_at, finishedAt: row.finished_at, nodes };
  }

  /** The most recent runs of a flow, newest first. */
  runs(flowId: string, limit = 10): FlowRun[] {
    const ids = this.db.prepare('SELECT id FROM agent_flow_runs WHERE flow_id = ? ORDER BY started_at DESC LIMIT ?').all(flowId, limit) as Array<{ id: string }>;
    return ids.map(({ id }) => this.runById(id)).filter((run): run is FlowRun => run !== undefined);
  }

  /** Start every step whose predecessors are done; skip those behind a failure; close the run when nothing is left. */
  private async withRunLock<T>(runId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.runLocks.get(runId) ?? Promise.resolve();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => gate);
    this.runLocks.set(runId, queued);
    await previous;
    try { return await action(); }
    finally {
      release();
      if (this.runLocks.get(runId) === queued) this.runLocks.delete(runId);
    }
  }

  private async advance(runId: string): Promise<void> {
    await this.withRunLock(runId, () => this.advanceUnlocked(runId));
  }

  private async advanceUnlocked(runId: string): Promise<void> {
    for (let guard = 0; guard < 100; guard += 1) {
      const run = this.db.prepare('SELECT * FROM agent_flow_runs WHERE id = ?').get(runId) as RunRow | undefined;
      if (run === undefined || run.status !== 'running' || run.paused_at !== null) return;
      const definition = parse<Definition>(run.definition, { name: '', nodes: [], edges: [] });
      const states = new Map((this.db.prepare('SELECT * FROM agent_flow_run_nodes WHERE run_id = ?').all(runId) as NodeRow[]).map((node) => [node.node_id, node]));
      let changed = false;
      for (const node of definition.nodes) {
        if (states.get(node.id)?.status !== 'waiting') continue;
        const incoming = definition.edges.filter((edge) => edge.to === node.id);
        // An arrow whose branch condition didn't fire is absent from the
        // readiness check: a step waits only on the branches that actually led
        // to it. An arrow from a step that has not settled yet still counts —
        // its branch is not known, so nothing may start behind it.
        const fired = incoming.filter((edge) => {
          const source = states.get(edge.from);
          if (source?.status === 'skipped' && source.note === 'No branch led here.') return false;
          return edge.when === undefined || source?.branch === edge.when.label;
        });
        const unfired = incoming.filter((edge) => !fired.includes(edge));
        const before = fired.map((edge) => states.get(edge.from)?.status);
        const unsettled = [...before, ...unfired.map((edge) => states.get(edge.from)?.status)]
          .some((status) => status === 'waiting' || status === 'running');
        const failed = before
          .some((status) => status === 'failed' || status === 'skipped');
        const continueBatchOnFailure = node.kind === 'batch_item' && node.onBatchError !== 'stop';
        if (failed && !continueBatchOnFailure) {
          this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'skipped', note = ? WHERE run_id = ? AND node_id = ?").run('A step before this one did not finish.', runId, node.id);
          changed = true;
        } else if (unsettled) {
          // Still waiting on something ahead; nothing to do this pass.
        } else if (
          incoming.length === 0
          || (before.length > 0 && (before.every((status) => status === 'done') || continueBatchOnFailure))
        ) {
          changed = true;
          if (node.kind === 'rewind') {
            this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = 'Feedback routed to a new revision.' WHERE run_id = ? AND node_id = ?").run(node.prompt, runId, node.id);
            continue;
          }
          if (node.kind === 'batch_item') {
            this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = ? WHERE run_id = ? AND node_id = ?")
              .run(node.prompt.slice(0, MAX_OUTPUT), `Batch ${node.batchIndex ?? '?'} of ${node.batchTotal ?? '?'} ready.`, runId, node.id);
            continue;
          }
          if (node.kind === 'watch') {
            const precomputed = definition.watchTriggerOutput?.[node.id];
            if (precomputed !== undefined) {
              this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = ? WHERE run_id = ? AND node_id = ?")
                .run(precomputed.slice(0, MAX_OUTPUT), `Triggered by change on ${node.watchUrl ?? 'URL'}.`, runId, node.id);
              continue;
            }
            const checked = await this.pollWatcherNode(run.flow_id, node, this.now());
            if (checked.status === 'error') {
              this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = ? WHERE run_id = ? AND node_id = ?")
                .run(`Watcher error: ${checked.summary}`, runId, node.id);
              continue;
            }
            const watchOutput = checked.status === 'changed'
              ? checked.summary
              : `Manual run — watched URL: ${node.watchUrl ?? ''}\n${checked.summary}`;
            const watchNote = checked.status === 'changed'
              ? 'New changes detected.'
              : checked.status === 'baseline'
                ? 'Baseline captured; passing watched URL forward.'
                : 'No new changes since last check; passing watched URL forward.';
            this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = ? WHERE run_id = ? AND node_id = ?")
              .run(watchOutput.slice(0, MAX_OUTPUT), watchNote, runId, node.id);
            continue;
          }
          if (node.kind === 'batch') {
            const rawInput = fired
              .map((edge) => states.get(edge.from)?.output ?? '')
              .filter((text) => text.trim() !== '')
              .join('\n\n') || run.input;
            const parsed = parseBatchItems(rawInput, node.batchMode ?? 'auto', node.batchDelimiter);
            const batchSize = node.batchSize ?? DEFAULT_BATCH_SIZE;
            const maxBatches = node.maxBatches ?? DEFAULT_MAX_BATCHES;
            const batches = chunkItems(parsed.items, batchSize, maxBatches);
            if (batches.length === 0) {
              const { downstreamIds } = downstreamSubgraph(definition.nodes, definition.edges, node.id);
              this.deps.store.transaction(({ db }) => {
                db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = '', note = 'No items found to batch.' WHERE run_id = ? AND node_id = ?").run(runId, node.id);
                for (const downstreamId of downstreamIds) {
                  db.prepare("UPDATE agent_flow_run_nodes SET status = 'skipped', note = 'No items to process in batch.' WHERE run_id = ? AND node_id = ? AND status = 'waiting'").run(runId, downstreamId);
                }
              });
              break;
            }
            const expanded = expandBatchGraph(
              definition.nodes,
              definition.edges,
              node.id,
              batches,
              parsed.items.length,
              parsed.header,
              () => randomUUID(),
            );
            const nextDef: Definition = { ...definition, nodes: expanded.nodes, edges: expanded.edges };
            const batchNote = `Loaded ${parsed.items.length} ${parsed.items.length === 1 ? 'item' : 'items'} into ${batches.length} ${batches.length === 1 ? 'batch' : 'batches'} (${parsed.detectedFormat}, size ${batchSize}).`;
            this.deps.store.transaction(({ db }) => {
              db.prepare('UPDATE agent_flow_runs SET definition = ? WHERE id = ?').run(JSON.stringify(nextDef), runId);
              db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = ? WHERE run_id = ? AND node_id = ?")
                .run(expanded.batch1Payload.slice(0, MAX_OUTPUT), batchNote, runId, node.id);
              for (const added of expanded.addedNodes) {
                db.prepare("INSERT INTO agent_flow_run_nodes (run_id, node_id, status) VALUES (?, ?, 'waiting')").run(runId, added.id);
              }
            });
            break;
          }
          if (node.kind === 'condition') {
            const prevOutput = fired
              .map((edge) => states.get(edge.from)?.output ?? '')
              .filter((text) => text.trim() !== '')
              .join('\n\n') || run.input;
            const edgeBranch = matchBranch(definition, node.id, prevOutput);
            let branch: string;
            if (edgeBranch !== null) {
              branch = edgeBranch;
            } else {
              const pattern = (node.condition ?? '').trim();
              let matched = prevOutput.trim() !== '';
              if (pattern !== '') {
                try { matched = new RegExp(pattern, 'i').test(prevOutput); } catch { matched = prevOutput.toLowerCase().includes(pattern.toLowerCase()); }
              }
              branch = matched ? 'match' : 'else';
            }
            this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, branch = ?, note = ? WHERE run_id = ? AND node_id = ?")
              .run(prevOutput.slice(0, MAX_OUTPUT), branch, `Matched branch "${branch}".`, runId, node.id);
            continue;
          }
          if (node.kind === 'delay') {
            const mins = node.waitMinutes ?? DEFAULT_DELAY_MINUTES;
            const prevOutput = fired
              .map((edge) => states.get(edge.from)?.output ?? '')
              .filter((text) => text.trim() !== '')
              .join('\n\n');
            this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'running', started_at = ?, output = ?, note = ? WHERE run_id = ? AND node_id = ?")
              .run(this.now().toISOString(), prevOutput.slice(0, MAX_OUTPUT), `Waiting ${formatDelayLabel(mins)} before continuing.`, runId, node.id);
            continue;
          }
          if (node.kind === 'notify') {
            const prevOutput = fired
              .map((edge) => states.get(edge.from)?.output ?? '')
              .filter((text) => text.trim() !== '')
              .join('\n\n');
            await this.runNotifyNode(runId, run, definition, node, prevOutput);
            continue;
          }
          if (isWaitKind(node.kind)) {
            // Right behind a reply or review step that already got the user's answer: act on
            // that answer instead of waiting for a second email that will never come.
            const answered = incoming.map((edge) => ({ source: definition.nodes.find((item) => item.id === edge.from), state: states.get(edge.from) }))
              .find(({ source, state }) => source !== undefined && isWaitKind(source.kind) && state?.status === 'done' && state.output.trim() !== '');
            if (answered?.state !== undefined) {
              const reply = answered.state.output;
              this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'running', started_at = ?, note = 'Waiting for your reply by email.' WHERE run_id = ? AND node_id = ?").run(this.now().toISOString(), runId, node.id);
              // Handled once this pass releases the run lock (handling it advances the run again).
              const target = { runId, nodeId: node.id };
              void Promise.resolve().then(() => this.replyReceived(target, reply.replace(/^Subject:[^\n]*\n/, ''), reply)).catch(() => undefined);
              continue;
            }
            // Waiting only makes sense if the step before really messaged the user on email or Slack.
            const sources = incoming.map((edge) => states.get(edge.from)?.task_id).filter((id): id is string => typeof id === 'string');
            const channel = node.channel ?? 'auto';
            const mail = this.deps.mail;
            const slack = this.deps.slack;
            const mailReady = channel !== 'slack' && mail !== undefined && mail.status().configured;
            const slackReady = channel !== 'email' && slack !== undefined && slack.status().configured;
            if (!mailReady && !slackReady) {
              const label = channel === 'slack' ? 'Slack is' : channel === 'email' ? 'Email is' : 'Neither Email nor Slack is';
              this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = ? WHERE run_id = ? AND node_id = ?").run(`${label} connected, so there is nothing to wait for.`, runId, node.id);
              continue;
            }
            const mailThreads = mailReady ? [...new Set([...(definition.thread?.mailThreadId ? [definition.thread.mailThreadId] : []), ...mail.threadsFor(sources)])] : [];
            const slackThreads = slackReady ? [...new Set([...(definition.thread?.slackThreadTs ? [definition.thread.slackThreadTs] : []), ...slack.threadsFor(sources)])] : [];
            if (mailThreads.length === 0 && slackThreads.length === 0) {
              const targetLabel = channel === 'slack' ? 'a Slack message' : channel === 'email' ? 'an email' : 'an email or Slack message';
              this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = ? WHERE run_id = ? AND node_id = ?").run(`The step before this one never sent you ${targetLabel}, so there is no reply to wait for.`, runId, node.id);
              continue;
            }
            if (mailThreads[0] !== undefined || slackThreads[0] !== undefined) {
              this.updateRunThread(runId, {
                ...(mailThreads[0] !== undefined ? { mailThreadId: mailThreads[0] } : {}),
                ...(slackThreads[0] !== undefined ? { slackThreadTs: slackThreads[0] } : {}),
              });
            }
          }
          this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'running', started_at = ? WHERE run_id = ? AND node_id = ?").run(this.now().toISOString(), runId, node.id);
          if (isWaitKind(node.kind)) {
            const channel = node.channel ?? 'auto';
            const waitNote = channel === 'slack'
              ? 'Waiting for your reply on Slack.'
              : channel === 'email'
                ? 'Waiting for your reply by email.'
                : this.deps.slack?.status().configured === true && this.deps.mail?.status().configured === true
                  ? 'Waiting for your reply by email or Slack.'
                  : this.deps.slack?.status().configured === true
                    ? 'Waiting for your reply on Slack.'
                    : 'Waiting for your reply by email.';
            this.db.prepare('UPDATE agent_flow_run_nodes SET note = ? WHERE run_id = ? AND node_id = ?').run(waitNote, runId, node.id);
          } else await this.startNode(run, definition, node, states);
        } else if (before.length === 0) {
          // Everything ahead settled and no branch led here.
          this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'skipped', note = ? WHERE run_id = ? AND node_id = ?").run('No branch led here.', runId, node.id);
          changed = true;
        }
      }
      if (changed) continue;
      const all = [...states.values()];
      if (all.some((node) => node.status === 'waiting' || node.status === 'running')) return;
      // A step skipped because no branch led to it is a normal outcome and
      // does not fail the run; only a step that actually failed does.
      const failedRun = all.some((node) => node.status === 'failed');
      this.db.prepare('UPDATE agent_flow_runs SET status = ?, finished_at = ? WHERE id = ?')
        .run(failedRun ? 'failed' : 'done', this.now().toISOString(), runId);
      return;
    }
  }

  private async startNode(run: RunRow, definition: Definition, node: FlowExecutionNode, states: Map<string, NodeRow>): Promise<void> {
    const fail = (note: string): void => { this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = ? WHERE run_id = ? AND node_id = ?").run(note, run.id, node.id); };
    const agent = this.deps.agents.get(node.agentId);
    if (agent === undefined) { fail('This agent no longer exists.'); return; }
    if (this.createTask === undefined) { fail('Conductor is still starting.'); return; }
    const incomingEdges = definition.edges.filter((edge) => edge.to === node.id && (edge.when === undefined || states.get(edge.from)?.branch === edge.when.label));
    let batchPayload = '';
    const built = incomingEdges.flatMap((edge) => {
      const source = definition.nodes.find((item) => item.id === edge.from);
      const done = states.get(edge.from);
      if (source === undefined || done === undefined) return [];
      const isBatchSource = source.kind === 'batch' || source.kind === 'batch_item';
      if (isBatchSource && done.output.trim() !== '') {
        batchPayload = done.output.slice(0, MAX_BATCH_HANDOFF);
      }
      const who = isWaitKind(source.kind)
        ? (source.channel === 'slack' || (!done.output.startsWith('Subject:') && definition.thread?.slackThreadTs !== undefined && definition.thread?.mailThreadId === undefined)
          ? 'The user replied on Slack'
          : 'The user replied by email')
        : source.kind === 'watch'
          ? `Watcher (${source.watchUrl ?? 'URL'})`
          : isBatchSource
            ? `Batch loader${source.batchIndex !== undefined && source.batchTotal !== undefined ? ` (batch ${source.batchIndex} of ${source.batchTotal})` : node.batchIndex !== undefined && node.batchTotal !== undefined ? ` (batch ${node.batchIndex} of ${node.batchTotal})` : ''}`
            : this.deps.agents.get(source.agentId)?.name ?? 'An earlier step';
      const limit = isBatchSource ? MAX_BATCH_HANDOFF : MAX_HANDOFF;
      return [`${who} finished and said:\n${done.output.trim() === '' ? '(no written answer; look at the files it saved)' : done.output.slice(0, limit)}`];
    });
    // A step a review sent back carries the reviewer's feedback into its next pass.
    const feedback = (states.get(node.id)?.pending_input ?? '').slice(0, MAX_OUTPUT);
    if (feedback !== '') this.db.prepare('UPDATE agent_flow_run_nodes SET pending_input = NULL WHERE run_id = ? AND node_id = ?').run(run.id, node.id);
    const task = node.prompt
      .replace(/\{\{\s*input\s*\}\}/g, run.input)
      .replace(/\{\{\s*batch\s*\}\}/g, batchPayload)
      .replace(/\{\{\s*batch_index\s*\}\}/g, node.batchIndex !== undefined ? String(node.batchIndex) : '')
      .replace(/\{\{\s*batch_total\s*\}\}/g, node.batchTotal !== undefined ? String(node.batchTotal) : '')
      .trim();
    const threadParts = [
      definition.thread?.slackThreadTs !== undefined ? `Slack thread_ts=${definition.thread.slackThreadTs}` : '',
      definition.thread?.mailThreadId !== undefined ? `Email threadId=${definition.thread.mailThreadId}` : '',
    ].filter(Boolean);
    const threadNote = threadParts.length > 0
      ? `Workflow run thread (${threadParts.join(', ')}): any email or Slack messages you send are automatically posted in this same thread so context is preserved across all agents in this run.`
      : '';
    const objective = [
      `[Workflow “${definition.name}” (run ${run.id}) — you are ${agent.name}. Do your step; the steps after yours build on what you leave. This is a new run: build everything fresh, and do not reuse files, links or results from earlier runs of this workflow unless your step says to.]`,
      threadNote,
      run.input.trim() !== '' && !/\{\{\s*input\s*\}\}/.test(node.prompt) ? `Workflow input:\n${run.input}` : '',
      built.length > 0 ? `Work you build on:\n${built.join('\n\n')}` : '',
      feedback !== '' ? `Reviewer feedback from the last round — address every point before continuing:\n${feedback}` : '',
      task !== '' ? `Your step:\n${task}` : 'Your step: continue the workflow with what you were given.',
    ].filter((part) => part !== '').join('\n\n');
    try {
      // A step may name any installed CLI; otherwise the agent's first available one runs it.
      const cli = this.deps.agents.startingCli(node.agentId, node.cli, true);
      await this.createTask({
        workspaceId: this.deps.workspaceId(),
        objective,
        agentId: cli,
        ...(node.model !== undefined || node.effort !== undefined ? { runOptions: { main: { ...(node.model !== undefined ? { model: node.model } : {}), ...(node.effort !== undefined ? { effort: node.effort } : {}) }, mainAgentId: cli } } : {}),
        onCreated: (created) => {
          // Not bound to the agent's chat: a flow's steps are shown in the flow's history instead.
          this.db.prepare('UPDATE agent_flow_run_nodes SET task_id = ? WHERE run_id = ? AND node_id = ?').run(created.id, run.id, node.id);
        },
      });
    } catch (error) {
      fail(`${agent.name}: ${error instanceof Error ? error.message : 'could not start'}`);
    }
  }

  /** A step's task ended: record what it said, then go on with the steps waiting on it. */
  async taskSettled(task: Pick<Task, 'id' | 'state'>): Promise<void> {
    if (!SETTLED.has(task.state)) return;
    const node = this.db.prepare("SELECT run_id, node_id FROM agent_flow_run_nodes WHERE task_id = ? AND status = 'running'").get(task.id) as { run_id: string; node_id: string } | undefined;
    if (node === undefined) return;
    const done = task.state === 'COMPLETED';
    const output = done ? (this.readReply?.(task.id) ?? '').slice(0, MAX_OUTPUT) : '';
    this.db.prepare('UPDATE agent_flow_run_nodes SET status = ?, output = ?, note = ? WHERE run_id = ? AND node_id = ?')
      .run(done ? 'done' : 'failed', output, done ? '' : `The run ended (${task.state.toLowerCase().replace(/_/g, ' ')}).`, node.run_id, node.node_id);
    await this.advance(node.run_id);
  }

  // ---- reply steps ----------------------------------------------------------

  /** Reply and review steps still waiting, with what is needed to match an answer to them. */
  private waitingReplies(): Array<{
    runId: string;
    nodeId: string;
    startedAt: string;
    upstreamTasks: string[];
    waitHours: number;
    onTimeout: ReviewVerdict | 'fail';
    channel: 'auto' | 'email' | 'slack';
    mailThreadId?: string;
    slackThreadTs?: string;
  }> {
    const rows = this.db.prepare(`SELECT n.run_id, n.node_id, n.started_at, r.definition FROM agent_flow_run_nodes n JOIN agent_flow_runs r ON r.id = n.run_id
      WHERE n.status = 'running' AND n.task_id IS NULL AND n.note LIKE 'Waiting for your reply%' AND r.status = 'running' AND r.paused_at IS NULL`).all() as Array<{ run_id: string; node_id: string; started_at: string | null; definition: string }>;
    const out: ReturnType<AgentFlowService['waitingReplies']> = [];
    for (const row of rows) {
      const definition = parse<Definition>(row.definition, { name: '', nodes: [], edges: [] });
      const node = definition.nodes.find((item) => item.id === row.node_id);
      if (node === undefined || !isWaitKind(node.kind)) continue;
      const before = definition.edges.filter((edge) => edge.to === node.id).map((edge) => edge.from);
      const tasks = (this.db.prepare('SELECT node_id, task_id FROM agent_flow_run_nodes WHERE run_id = ?').all(row.run_id) as Array<{ node_id: string; task_id: string | null }>)
        .filter((item) => before.includes(item.node_id) && item.task_id !== null).map((item) => item.task_id as string);
      out.push({
        runId: row.run_id,
        nodeId: row.node_id,
        startedAt: row.started_at ?? '',
        upstreamTasks: tasks,
        waitHours: node.waitHours ?? DEFAULT_REPLY_HOURS,
        onTimeout: node.onTimeout ?? 'fail',
        channel: node.channel ?? 'auto',
        ...(definition.thread?.mailThreadId !== undefined ? { mailThreadId: definition.thread.mailThreadId } : {}),
        ...(definition.thread?.slackThreadTs !== undefined ? { slackThreadTs: definition.thread.slackThreadTs } : {}),
      });
    }
    return out;
  }

  /** The user wrote to the inbox: it answers the waiting step whose email started that thread (or, if none is known, the oldest waiting). */
  async mailArrived(message: MailMessage): Promise<void> {
    const mail = this.deps.mail;
    if (mail === undefined || !mail.isOwner(message)) return;
    const waiting = this.waitingReplies().filter((item) => item.channel !== 'slack' && item.startedAt <= (message.at || '9999'));
    const sorted = waiting.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const byThread = sorted.find((item) => item.mailThreadId === message.threadId || mail.threadsFor(item.upstreamTasks).includes(message.threadId));
    const target = byThread ?? sorted.find((item) => item.mailThreadId === undefined && mail.threadsFor(item.upstreamTasks).length === 0);
    if (target === undefined) return;
    this.updateRunThread(target.runId, {
      mailThreadId: message.threadId,
      mailReplyMessageId: message.id,
      ...(message.subject !== '' ? { mailSubject: message.subject } : {}),
    });
    const reply = `Subject: ${message.subject}\n${message.text}`.slice(0, MAX_OUTPUT);
    await this.replyReceived(target, message.text, reply, `${message.threadId}:${message.id}`);
  }

  /** True when a running workflow owns or is waiting on this Slack thread. */
  handlesSlackThread(threadTs: string): boolean {
    if (threadTs === '') return false;
    const slack = this.deps.slack;
    return this.waitingReplies().some((item) =>
      item.channel !== 'email'
      && (item.slackThreadTs === threadTs || (slack?.threadsFor(item.upstreamTasks).includes(threadTs) ?? false)),
    );
  }

  /** The user replied in Slack: answers the waiting step whose workflow run owns that Slack thread. */
  async slackArrived(message: SlackMessage): Promise<void> {
    const slack = this.deps.slack;
    if (slack === undefined || !slack.isOwner(message)) return;
    const waiting = this.waitingReplies().filter((item) => item.channel !== 'email' && item.startedAt <= (message.at || '9999'));
    const sorted = waiting.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const byThread = sorted.find((item) => item.slackThreadTs === message.threadId || slack.threadsFor(item.upstreamTasks).includes(message.threadId));
    const target = byThread ?? sorted.find((item) => item.slackThreadTs === undefined && slack.threadsFor(item.upstreamTasks).length === 0);
    if (target === undefined) return;
    this.updateRunThread(target.runId, { slackThreadTs: message.threadId });
    const reply = message.text.slice(0, MAX_OUTPUT);
    await this.replyReceived(target, message.text, reply, `slack:${message.threadId}:${message.id}`);
  }

  /**
   * The user's answer reached a waiting reply or review step: from an email, or handed on by
   * the reply step just before it. `messageKey` marks an email so it is never routed twice.
   */
  private async replyReceived(target: { runId: string; nodeId: string }, text: string, reply: string, messageKey?: string): Promise<void> {
    const run = this.db.prepare('SELECT definition FROM agent_flow_runs WHERE id = ?').get(target.runId) as { definition: string } | undefined;
    const definition = parse<Definition>(run?.definition ?? '', { name: '', nodes: [], edges: [] });
    if (messageKey !== undefined && definition.feedbackMessages?.includes(messageKey)) return;
    const node = definition.nodes.find((item) => item.id === target.nodeId);
    if (node?.kind === 'review' && node.cli !== undefined) {
      let claimed = false;
      this.deps.store.transaction(({ db }) => {
        const result = db.prepare("UPDATE agent_flow_run_nodes SET pending_input = ?, output = ?, note = 'Analyzing reviewer feedback.' WHERE run_id = ? AND node_id = ? AND status = 'running' AND note LIKE 'Waiting for your reply%'").run(reply, reply, target.runId, target.nodeId);
        if (result.changes === 0) return;
        claimed = true;
        if (messageKey === undefined) return;
        definition.feedbackMessages = [...(definition.feedbackMessages ?? []), messageKey];
        db.prepare('UPDATE agent_flow_runs SET definition = ? WHERE id = ?').run(JSON.stringify(definition), target.runId);
      });
      if (!claimed) return;
      await this.routeFeedback(target.runId, target.nodeId);
      return;
    }
    if (node?.kind === 'review') { await this.reviewReplied(target.runId, target.nodeId, node, definition, text, reply); return; }
    // A plain reply step records which branch its text matched, so the arrows
    // out of it decide what continues without re-reading the email.
    const branch = matchBranch(definition, target.nodeId, text);
    this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = '', branch = ? WHERE run_id = ? AND node_id = ? AND status = 'running'")
      .run(reply, branch, target.runId, target.nodeId);
    await this.advance(target.runId);
  }

  /** Resume a persisted, read-only feedback decision, then execute the validated DAG. */
  private async routeFeedback(runId: string, nodeId: string): Promise<void> {
    const key = `${runId}:${nodeId}`;
    if (this.routing.has(key)) return;
    this.routing.add(key);
    try {
      const run = this.db.prepare('SELECT * FROM agent_flow_runs WHERE id = ?').get(runId) as RunRow;
      const definition = parse<Definition>(run.definition, { name: '', nodes: [], edges: [] });
      const node = definition.nodes.find((n) => n.id === nodeId);
      const state = this.db.prepare('SELECT * FROM agent_flow_run_nodes WHERE run_id = ? AND node_id = ?').get(runId, nodeId) as NodeRow;
      if (run.status !== 'running' || run.paused_at !== null || state.status !== 'running' || state.pending_input === null || node?.cli === undefined) return;
      if (this.feedbackRouter === undefined) throw new Error('Feedback routing agent is unavailable.');
      const states = this.db.prepare('SELECT * FROM agent_flow_run_nodes WHERE run_id = ?').all(runId) as NodeRow[];
      const routerArgs = { cli: node.cli, ...(node.model !== undefined ? { model: node.model } : {}), ...(node.effort !== undefined ? { effort: node.effort } : {}) };
      const firstResult = await this.feedbackRouter({ prompt: feedbackPrompt(definition, nodeId, state.pending_input, states), ...routerArgs });
      if (firstResult === undefined) throw new Error('The selected feedback CLI did not answer.');
      let decisionResult = safeParseFeedbackDecision(firstResult, definition, nodeId);
      if (!decisionResult.ok) {
        const retryResult = await this.feedbackRouter({
          prompt: feedbackRetryPrompt(definition, nodeId, state.pending_input, firstResult, decisionResult.error),
          ...routerArgs,
        });
        if (retryResult !== undefined) {
          decisionResult = safeParseFeedbackDecision(retryResult, definition, nodeId);
        }
      }
      if (!decisionResult.ok) throw new Error(decisionResult.error);
      let confirmation: string | undefined;
      await this.withRunLock(runId, async () => {
        // Re-read and apply under the same lock as advance(), so an old graph
        // snapshot cannot start a consumer while its edges are being replaced.
        const current = this.db.prepare('SELECT * FROM agent_flow_runs WHERE id = ?').get(runId) as RunRow;
        if (current.status !== 'running' || current.paused_at !== null) return;
        const currentDefinition = parse<Definition>(current.definition, definition);
        const currentNode = currentDefinition.nodes.find((n) => n.id === nodeId);
        const currentState = this.db.prepare('SELECT * FROM agent_flow_run_nodes WHERE run_id = ? AND node_id = ?').get(runId, nodeId) as NodeRow;
        if (currentNode?.kind !== 'review' || currentState.status !== 'running') return;
        const decision = decisionResult.decision;
        const changed = applyFeedbackDecision(currentDefinition, nodeId, decision, () => randomUUID());
        const rewinding = changed.added.length > 0;
        const maxRounds = currentNode.maxRounds ?? DEFAULT_MAX_ROUNDS;
        if (rewinding && currentState.rounds >= maxRounds) throw new Error('The maximum number of feedback revisions was reached.');
        const latest = new Map((this.db.prepare('SELECT * FROM agent_flow_run_nodes WHERE run_id = ?').all(runId) as NodeRow[]).map((n) => [n.node_id, n]));
        if (rewinding) {
          for (const id of changed.replaced) {
            if (id !== nodeId && latest.get(id)?.status !== 'done') throw new Error('Cannot rewind a path with unfinished steps.');
            for (const edge of currentDefinition.edges.filter((e) => e.from === id && !changed.replaced.includes(e.to))) {
              if (latest.get(edge.to)?.status !== 'waiting') throw new Error('Cannot rewind work already consumed by another branch.');
            }
          }
        }
        const rounds = currentState.rounds + (rewinding ? 1 : 0);
        const structured = JSON.stringify(decision.feedback);
        this.deps.store.transaction(({ db }) => {
          db.prepare('UPDATE agent_flow_runs SET definition = ? WHERE id = ?').run(JSON.stringify(changed.definition), runId);
          db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', pending_input = NULL, branch = ?, rounds = ?, note = ? WHERE run_id = ? AND node_id = ?")
            .run(rewinding ? 'revise' : 'approve', rounds, decision.feedback.summary, runId, nodeId);
          for (const added of changed.added) {
            db.prepare("INSERT INTO agent_flow_run_nodes (run_id, node_id, status, rounds, pending_input) VALUES (?, ?, 'waiting', ?, ?)")
              .run(runId, added.id, rounds, structured);
          }
          const selected = new Set(decision.route.next);
          if (!rewinding) for (const target of selected) {
            db.prepare("UPDATE agent_flow_run_nodes SET pending_input = CASE WHEN pending_input IS NULL OR pending_input = '' THEN ? ELSE pending_input || '\n\n' || ? END WHERE run_id = ? AND node_id = ? AND status = 'waiting'")
              .run(structured, structured, runId, target);
          }
          if (!rewinding) for (const edge of currentDefinition.edges.filter((e) => e.from === nodeId && !selected.has(e.to))) {
            const other = changed.definition.edges.some((e) => e.to === edge.to);
            if (!other) db.prepare("UPDATE agent_flow_run_nodes SET status = 'skipped', note = 'No branch led here.' WHERE run_id = ? AND node_id = ? AND status = 'waiting'").run(runId, edge.to);
          }
        });
        const labelFor = (id: string): string => {
          const targetNode = currentDefinition.nodes.find((n) => n.id === id);
          if (targetNode === undefined) return id;
          return this.deps.agents.get(targetNode.agentId)?.name ?? targetNode.id;
        };
        const targets = decision.route.next.map(labelFor).join(', ');
        const instructions = decision.feedback.instructions.map((line) => `- ${line}`).join('\n');
        confirmation = rewinding
          ? `Review feedback received — rewinding to ${targets} (round ${rounds} of ${maxRounds}).\nSummary: ${decision.feedback.summary}\nInstructions:\n${instructions}`
          : `Review feedback received — continuing to ${targets}.\nSummary: ${decision.feedback.summary}`;
      });
      if (confirmation !== undefined) {
        await this.sendReviewConfirmation(runId, definition, confirmation);
      }
    } catch (error) {
      await this.withRunLock(runId, async () => {
        this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', pending_input = NULL, note = ? WHERE run_id = ? AND node_id = ? AND status = 'running'")
          .run(`Feedback routing failed: ${error instanceof Error ? error.message : String(error)}`, runId, nodeId);
      });
    } finally { this.routing.delete(key); }
    await this.advance(runId);
  }

  /**
   * A review step got its verdict. "revise" sends the work back to the step
   * being reviewed (bounded by maxRounds; once those rounds are used the flow
   * proceeds anyway with a note); "approve" lets the arrows labelled approve
   * continue. The loop is a reset, not a graph cycle: the reviewed step goes
   * back to waiting, and this review re-arms when it finishes again.
   */
  private async reviewReplied(runId: string, nodeId: string, node: FlowExecutionNode, definition: Definition, text: string, reply: string): Promise<void> {
    const row = this.db.prepare('SELECT rounds FROM agent_flow_run_nodes WHERE run_id = ? AND node_id = ?').get(runId, nodeId) as { rounds: number } | undefined;
    const rounds = (row?.rounds ?? 0) + 1;
    const verdict = classifyReview(definition, node, text);
    const maxRounds = node.maxRounds ?? DEFAULT_MAX_ROUNDS;
    if (node.loopTo !== undefined && verdict === 'revise' && rounds < maxRounds) {
      this.db.prepare("UPDATE agent_flow_run_nodes SET rounds = ?, status = 'waiting', output = ?, note = ? WHERE run_id = ? AND node_id = ? AND status = 'running'")
        .run(rounds, reply, `Sent back for round ${rounds} of changes.`, runId, nodeId);
      this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'waiting', output = '', note = ?, pending_input = ? WHERE run_id = ? AND node_id = ?")
        .run(`Revision round ${rounds}: address the reviewer’s feedback.`, reply.slice(0, MAX_HANDOFF), runId, node.loopTo);
      const loopTarget = definition.nodes.find((n) => n.id === node.loopTo);
      const targetName = loopTarget !== undefined ? (this.deps.agents.get(loopTarget.agentId)?.name ?? loopTarget.id) : node.loopTo;
      await this.sendReviewConfirmation(runId, definition, `Review feedback received — sending back to ${targetName} for revision round ${rounds} of ${maxRounds}.`);
      await this.advance(runId);
      return;
    }
    // A looping review that runs out of rounds proceeds as approved, so the
    // main path continues; a review that only branches keeps its verdict.
    const approved = node.loopTo !== undefined && verdict === 'revise';
    const note = approved ? `${rounds} rounds of feedback came back; proceeding anyway.` : '';
    const finalBranch = approved ? 'approve' : verdict;
    this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = ?, branch = ?, rounds = ? WHERE run_id = ? AND node_id = ? AND status = 'running'")
      .run(reply, note, finalBranch, rounds, runId, nodeId);
    await this.sendReviewConfirmation(
      runId,
      definition,
      finalBranch === 'approve'
        ? (approved ? `Review received — max revision rounds (${maxRounds}) reached; continuing workflow.` : 'Review approved — continuing the workflow.')
        : 'Review feedback received — routing along the revise branch.',
    );
    await this.advance(runId);
  }

  /** Give up on replies that never came, and pick up replies that arrived while the app was closed or offline. */
  private async checkReplies(): Promise<void> {
    const waiting = this.waitingReplies();
    if (waiting.length === 0) return;
    const now = this.now().getTime();
    for (const item of waiting) {
      if (item.startedAt !== '' && now - new Date(item.startedAt).getTime() > item.waitHours * 3_600_000) {
        if (item.onTimeout === 'approve') {
          this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', branch = 'approve', note = ? WHERE run_id = ? AND node_id = ? AND status = 'running'")
            .run(`No review reply came within ${item.waitHours} hours; proceeding as approved.`, item.runId, item.nodeId);
        } else {
          this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = ? WHERE run_id = ? AND node_id = ? AND status = 'running'").run(`No reply came within ${item.waitHours} hours.`, item.runId, item.nodeId);
        }
        await this.advance(item.runId);
      }
    }
    const mail = this.deps.mail;
    if (mail !== undefined && mail.status().configured) {
      const since = waiting.filter((i) => i.channel !== 'slack').map((item) => item.startedAt).filter((value) => value !== '').sort()[0];
      if (since !== undefined) {
        for (const message of await mail.repliesSince(since).catch(() => [])) await this.mailArrived(message);
      }
    }
    const slack = this.deps.slack;
    if (slack !== undefined && slack.status().configured) {
      for (const item of waiting) {
        if (item.channel === 'email') continue;
        const threadIds = [...new Set([...(item.slackThreadTs !== undefined ? [item.slackThreadTs] : []), ...slack.threadsFor(item.upstreamTasks)])];
        for (const threadTs of threadIds) {
          const replies = await slack.repliesInThread(threadTs, item.startedAt || undefined).catch(() => []);
          for (const msg of replies) await this.slackArrived(msg);
        }
      }
    }
  }

  /** Send a direct email or Slack notification without spinning up a full agent turn. */
  private async runNotifyNode(runId: string, run: RunRow, definition: Definition, node: FlowExecutionNode, prevOutput: string): Promise<void> {
    const channel = node.channel ?? 'auto';
    const mail = this.deps.mail;
    const slack = this.deps.slack;
    const mailReady = channel !== 'slack' && mail !== undefined && mail.status().configured;
    const slackReady = channel !== 'email' && slack !== undefined && slack.status().configured;
    if (!mailReady && !slackReady) {
      const label = channel === 'slack' ? 'Slack is' : channel === 'email' ? 'Email is' : 'Neither Email nor Slack is';
      this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = ? WHERE run_id = ? AND node_id = ?")
        .run(`${label} connected, so the notification could not be sent.`, runId, node.id);
      return;
    }
    const interpolate = (template: string): string =>
      template
        .replace(/\{\{\s*input\s*\}\}/g, run.input)
        .replace(/\{\{\s*previous\s*\}\}/g, prevOutput);
    const body = (node.prompt.trim() !== '' ? interpolate(node.prompt) : prevOutput || run.input || `Update from "${definition.name}"`).trim();
    const subject = (node.subject?.trim() ? interpolate(node.subject.trim()) : `${definition.name || 'Workflow'} update`).trim();
    const sentVia: string[] = [];
    if (mailReady) {
      const sent = await mail.sendWithMeta(subject, body, undefined, definition.thread?.mailThreadId ? {
        threadId: definition.thread.mailThreadId,
        ...(definition.thread.mailReplyMessageId !== undefined ? { replyToMessageId: definition.thread.mailReplyMessageId } : {}),
      } : undefined).catch(() => undefined);
      if (sent !== undefined) {
        sentVia.push('email');
        this.updateRunThread(runId, {
          ...(sent.threadId ? { mailThreadId: sent.threadId } : {}),
          ...(sent.messageId ? { mailReplyMessageId: sent.messageId } : {}),
          mailSubject: subject,
        });
      }
    }
    if (slackReady) {
      const threadTs = definition.thread?.slackThreadTs;
      const posted = await slack.sendReply(body, undefined, threadTs ? { threadTs } : undefined).catch(() => undefined);
      if (posted !== undefined) {
        sentVia.push('Slack');
        if (posted.threadTs !== '') {
          this.updateRunThread(runId, { slackThreadTs: posted.threadTs });
        }
      }
    }
    if (sentVia.length === 0) {
      this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'failed', note = 'Failed to deliver notification.' WHERE run_id = ? AND node_id = ?").run(runId, node.id);
      return;
    }
    this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', output = ?, note = ? WHERE run_id = ? AND node_id = ?")
      .run(body.slice(0, MAX_OUTPUT), `Sent via ${sentVia.join(' and ')}.`, runId, node.id);
  }

  /** Resume delay steps whose pause duration has elapsed. */
  private async checkDelays(): Promise<void> {
    const rows = this.db.prepare(`SELECT n.run_id, n.node_id, n.started_at, r.definition
      FROM agent_flow_run_nodes n JOIN agent_flow_runs r ON r.id = n.run_id
      WHERE r.status = 'running' AND r.paused_at IS NULL AND n.status = 'running' AND n.task_id IS NULL AND n.note LIKE 'Waiting % before continuing.'`)
      .all() as Array<{ run_id: string; node_id: string; started_at: string | null; definition: string }>;
    if (rows.length === 0) return;
    const now = this.now().getTime();
    for (const row of rows) {
      const def = parse<Definition>(row.definition, { name: '', nodes: [], edges: [] });
      const node = def.nodes.find((item) => item.id === row.node_id);
      if (node?.kind !== 'delay' || row.started_at === null) continue;
      const waitMs = (node.waitMinutes ?? DEFAULT_DELAY_MINUTES) * 60_000;
      if (now - new Date(row.started_at).getTime() >= waitMs) {
        this.db.prepare("UPDATE agent_flow_run_nodes SET status = 'done', note = ? WHERE run_id = ? AND node_id = ? AND status = 'running'")
          .run(`Waited ${formatDelayLabel(node.waitMinutes ?? DEFAULT_DELAY_MINUTES)}.`, row.run_id, row.node_id);
        await this.advance(row.run_id);
      }
    }
  }

  /** After a restart: settle steps whose task ended meanwhile, fail ones that never got a task. */
  async reconcile(): Promise<void> {
    this.db.prepare(`UPDATE agent_flow_run_nodes SET status = 'failed', note = 'The app closed before this step started.'
      WHERE status = 'running' AND task_id IS NULL AND note NOT LIKE 'Waiting for your reply%' AND note NOT LIKE 'Waiting % before continuing.' AND note <> 'Analyzing reviewer feedback.' AND run_id IN (SELECT id FROM agent_flow_runs WHERE status = 'running' AND paused_at IS NULL)`).run();
    await this.checkDelays();
    const pending = this.db.prepare("SELECT n.run_id, n.node_id FROM agent_flow_run_nodes n JOIN agent_flow_runs r ON r.id = n.run_id WHERE r.status = 'running' AND r.paused_at IS NULL AND n.status = 'running' AND n.note = 'Analyzing reviewer feedback.' AND n.pending_input IS NOT NULL").all() as Array<{ run_id: string; node_id: string }>;
    for (const item of pending) await this.routeFeedback(item.run_id, item.node_id);
    const rows = this.db.prepare(`SELECT n.task_id AS id, t.state FROM agent_flow_run_nodes n JOIN tasks t ON t.id = n.task_id WHERE n.status = 'running'`).all() as Array<{ id: string; state: string }>;
    for (const row of rows) await this.taskSettled({ id: row.id, state: row.state as Task['state'] });
    const open = this.db.prepare("SELECT id FROM agent_flow_runs WHERE status = 'running' AND paused_at IS NULL").all() as Array<{ id: string }>;
    for (const { id } of open) await this.advance(id);
  }
}
