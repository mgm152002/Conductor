import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentQuestion, AgentQuestionAnswers, AgentQuestionRequest, Task } from '@shared/domain';
import { EFFORT_ORDER, type AgentModelCatalog, type AgentModelOption, type RunOptions } from '@shared/agent-models';
import { MAX_ATTACHMENTS_PER_MESSAGE, type AttachmentIngestResult } from '@shared/attachments';
import type { SlackBot, SlackMessage } from './slack-bot';
import { translateTablesForSlack, type SlackUpload } from './slack-reply';
import type { TaskCreator } from './sandbox-agents';

// SlackAgentBridge lets the user interact with ANY Conductor agent directly
// from the configured Slack channel. Each Slack thread stays bound to its
// Conductor conversation thread so follow-ups keep full context, and
// "@AgentName <prompt>" or "AgentName: <prompt>" can target (or switch to)
// any sandbox agent or CLI agent.
//
// Per-thread controls inside Slack:
// - Default queue: messages sent while a thread's task is running queue FIFO
//   and dispatch automatically when the active turn settles.
// - `/steer <message>`: interrupts the active task in the thread and runs the
//   new instruction next (ahead of queued messages).
// - `/queue` / `/queue clear`: inspect or clear pending messages in the thread.
// - `/delegate [host|off]`: delegate a Slack thread to a Cloud Conductor host
//   (or switch back to local execution) while staying in the same Slack thread.
// - `/model [model [effort]|auto]`: inspect or choose the model & reasoning
//   effort for each agent thread.

const SETTLED = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'RECOVERABLE_INTERRUPTION']);
const EFFORT_SET = new Set<string>(EFFORT_ORDER);
const MODEL_SLUG = /^[\w./:@-]{1,100}$/;
const POLL_MS = 15_000;
const KEEP_THREADS = 200;
const DEFAULT_STREAM_THROTTLE_MS = 1_200;
const DEFAULT_LOADING_HEARTBEAT_MS = 3_500;
const STREAM_PREVIEW_LIMIT = 3_800;
const LOADING_REACTION = 'hourglass_flowing_sand';
const LOADING_FRAMES = ['⏳', '🔄', '⚙️'] as const;

export interface SlackThreadBinding {
  slackThreadTs: string;
  lastTaskId?: string;
  agentKind: 'sandbox' | 'cli';
  agentId: string;
  agentName: string;
  /** Optional per-thread Cloud host delegation (from `/delegate`). */
  cloudHostId?: string;
  cloudHostName?: string;
  /** Optional per-thread CLI / model / reasoning effort selection (from `/model`). */
  cliId?: string;
  model?: string;
  effort?: string;
  updatedAt: string;
}

interface PersistedBridgeState {
  /** Highest Slack message ts already processed so restarts never replay old channel messages. */
  lastSeenTs: string;
  threads: Record<string, SlackThreadBinding>;
}

interface PendingSlackTask {
  slackThreadTs: string;
  agentName: string;
  cloudHostName?: string;
  statusMessageTs?: string;
  triggerMessageTs?: string;
  modelBadge: string;
  cloudBadge: string;
  startedAt: number;
  lastPushedText: string;
  lastPushedAt: number;
  lastActivity?: string;
  spinnerStep: number;
  flushing: boolean;
  /** When true, the Cloud host owns Slack streaming & final reply via send-only Slack credentials. */
  delegatedSlack?: boolean;
  flushTimer?: ReturnType<typeof setTimeout>;
  heartbeatTimer?: ReturnType<typeof setInterval>;
}

interface ActiveThreadRun {
  taskId: string;
  agentName: string;
  steering: boolean;
}

interface QueuedSlackItem {
  mode: 'queue' | 'steer';
  target: ParsedAgentTarget;
  attachmentIds: string[];
  triggerMessageTs?: string;
  createdAt: string;
}

interface PendingSlackQuestion {
  request: AgentQuestionRequest;
  agentName: string;
}

export interface SlackNotificationTarget {
  taskId: string;
  agentKind: 'sandbox' | 'cli';
  agentId: string;
  agentName: string;
}

export interface SlackCloudHost {
  id: string;
  name: string;
  url?: string;
}

export interface SlackWorkflowEntry {
  id: string;
  name: string;
  kind: 'flow' | 'workflow';
  description?: string;
}

export interface SlackAgentBridgeDeps {
  file: string;
  slack: SlackBot;
  agents: {
    list(): Array<{ id: string; name: string; description: string }>;
    startingCli(agentId: string, preferred?: string, anyCli?: boolean): string;
    bindThread(threadId: string, agentId: string): void;
  };
  /** Available built-in CLI adapters (fallback when addressing @claude / @codex / etc. directly). */
  listClis?: () => Array<{ id: string; name: string; available: boolean }>;
  workspaceId: () => string;
  /** Returns true when a running workflow owns this Slack thread (so the bridge does not steal workflow replies). */
  isWorkflowThread?: (threadTs: string) => boolean;
  /** Cancels a running task (local or Cloud-delegated) when `/steer` interrupts an active Slack thread. */
  cancelTask?: (taskId: string) => Promise<void>;
  /** Optional Cloud Conductor delegation for `/delegate` in Slack threads. */
  cloud?: {
    listHosts(): SlackCloudHost[];
    /** Returns true when the Cloud host has send-only Slack configured to stream & finalize replies directly. */
    hasSlackHandoff?(hostId: string): Promise<boolean>;
    createDelegatedTask(hostId: string, input: {
      workspaceId: string;
      objective: string;
      parentTaskId?: string;
      agentId?: string;
      sandboxAgentId?: string;
      runOptions?: RunOptions;
      attachmentIds?: string[];
      slackReply?: {
        threadTs: string;
        statusMessageTs?: string;
        triggerMessageTs?: string;
        agentName: string;
      };
    }): Promise<Task>;
    onThreadDelegated?: (threadId: string, hostId: string | null) => void;
  };
  /** Optional model catalog lookup for `/model` selection per agent thread. */
  models?: {
    getCatalog(cliId: string): Promise<AgentModelCatalog>;
    listClisForAgent?(agentId: string): string[];
  };
  /** Optional fallback lookup for Slack threads started by an agent's `slack_send` notification. */
  resolveNotificationThread?: (threadTs: string) => SlackNotificationTarget | undefined;
  /** Optional mid-run agent questions (`AgentQuestionBroker`) so users can answer directly in Slack. */
  questions?: {
    answer(questionId: string, answers: AgentQuestionAnswers): boolean;
    resolveAgent?(taskId: string, fallbackAgent: string): { kind: 'sandbox' | 'cli'; id: string; name: string } | undefined;
  };
  /** Optional flows & DAG workflows that can be listed and triggered directly from Slack. */
  workflows?: {
    list(): SlackWorkflowEntry[];
    trigger(entry: SlackWorkflowEntry, input?: string): Promise<{ runId: string; status: string; host?: string }>;
  };
  attachments?: {
    ingest(file: { name: string; bytes: Uint8Array<ArrayBuffer> }): Promise<{ attachments: readonly { id: string }[]; rejected: AttachmentIngestResult['rejected'] }>;
    discard(id: string): void;
  };
  /** Minimum interval between live Slack `chat.update` stream edits (defaults to 1200ms). */
  streamThrottleMs?: number;
  /** Interval for refreshing the loading indicator while waiting for output (defaults to 3500ms). */
  loadingHeartbeatMs?: number;
}

export type ParsedWorkflowCommand =
  | { action: 'list' }
  | { action: 'run'; name: string; input?: string; preferredKind?: 'flow' | 'workflow' };

export type ParsedDelegateCommand =
  | { action: 'status' }
  | { action: 'off' }
  | { action: 'set'; host: string; prompt?: string };

export type ParsedSteerCommand = {
  prompt: string;
};

export type ParsedQueueCommand =
  | { action: 'list' }
  | { action: 'clear' }
  | { action: 'enqueue'; prompt: string };

export type ParsedModelCommand =
  | { action: 'list' }
  | { action: 'reset' }
  | { action: 'set'; query: string; cliHint?: string; effort?: string; prompt?: string };

const stripLeadingMentions = (rawText: string): string =>
  rawText.replace(/^(?:<@[A-Z0-9]+>\s*)+/i, '').trim();

/**
 * Parse Slack workflow trigger commands:
 * - `flows` / `workflows` -> list all flows & workflows
 * - `run <name>` / `run <name>: <input>`
 * - `flow <name>` / `flow <name>: <input>`
 * - `workflow <name>` / `workflow <name>: <input>`
 */
export function parseSlackWorkflowCommand(rawText: string): ParsedWorkflowCommand | null {
  const cleaned = stripLeadingMentions(rawText);
  if (cleaned === '') return null;
  if (/^\/?(?:list\s+)?(?:flows|workflows)$/i.test(cleaned)) return { action: 'list' };
  const match = /^\/?(run|flow|workflow)\s+([\s\S]+)$/i.exec(cleaned);
  if (match === null) return null;
  const verb = match[1]!.toLowerCase();
  const rest = match[2]!.trim();
  if (rest === '') return { action: 'list' };
  const preferredKind = verb === 'flow' ? 'flow' : verb === 'workflow' ? 'workflow' : undefined;
  const colonIdx = rest.indexOf(':');
  if (colonIdx > 0) {
    const name = rest.slice(0, colonIdx).trim();
    const input = rest.slice(colonIdx + 1).trim();
    return {
      action: 'run',
      name,
      ...(input !== '' ? { input } : {}),
      ...(preferredKind !== undefined ? { preferredKind } : {}),
    };
  }
  return {
    action: 'run',
    name: rest,
    ...(preferredKind !== undefined ? { preferredKind } : {}),
  };
}

/**
 * Parse `/delegate` commands for Cloud delegation inside a Slack thread:
 * - `/delegate`, `/delegate status`, `/delegate list`
 * - `/delegate off`, `/delegate local`, `/delegate none`, `/delegate stop`
 * - `/delegate <host>` or `/delegate <host>: <prompt>`
 */
export function parseSlackDelegateCommand(rawText: string): ParsedDelegateCommand | null {
  const cleaned = stripLeadingMentions(rawText);
  const match = /^\/delegate(?:\s+([\s\S]*))?$/i.exec(cleaned);
  if (match === null) return null;
  const rest = (match[1] ?? '').trim();
  if (rest === '' || /^(?:status|list)$/i.test(rest)) return { action: 'status' };
  if (/^(?:off|local|none|stop|clear)$/i.test(rest)) return { action: 'off' };
  const colonMatch = /^([^:]+):\s+([\s\S]+)$/.exec(rest);
  if (colonMatch !== null) {
    return { action: 'set', host: colonMatch[1]!.trim(), prompt: colonMatch[2]!.trim() };
  }
  return { action: 'set', host: rest };
}

/**
 * Parse `/steer` commands to interrupt an active run in the same Slack thread:
 * - `/steer <prompt>`
 */
export function parseSlackSteerCommand(rawText: string): ParsedSteerCommand | null {
  const cleaned = stripLeadingMentions(rawText);
  const match = /^\/steer(?:\s+([\s\S]*))?$/i.exec(cleaned);
  if (match === null) return null;
  return { prompt: (match[1] ?? '').trim() };
}

/**
 * Parse `/queue` commands to inspect, clear, or explicitly enqueue in a Slack thread:
 * - `/queue`, `/queue list`, `/queue status`
 * - `/queue clear`, `/queue cancel`
 * - `/queue <prompt>`
 */
export function parseSlackQueueCommand(rawText: string): ParsedQueueCommand | null {
  const cleaned = stripLeadingMentions(rawText);
  const match = /^\/queue(?:\s+([\s\S]*))?$/i.exec(cleaned);
  if (match === null) return null;
  const rest = (match[1] ?? '').trim();
  if (rest === '' || /^(?:list|status)$/i.test(rest)) return { action: 'list' };
  if (/^(?:clear|cancel|empty)$/i.test(rest)) return { action: 'clear' };
  return { action: 'enqueue', prompt: rest };
}

/**
 * Parse `/model` commands for per-thread model & effort selection:
 * - `/model`, `/models`, `/model list`, `/model status`
 * - `/model auto`, `/model default`, `/model reset`, `/model clear`
 * - `/model <model> [effort]` or `/model <cli>/<model> [effort]`
 * - Optional `: <prompt>` suffix to set the model and send a message in one go.
 */
export function parseSlackModelCommand(rawText: string): ParsedModelCommand | null {
  const cleaned = stripLeadingMentions(rawText);
  const match = /^\/models?(?:\s+([\s\S]*))?$/i.exec(cleaned);
  if (match === null) return null;
  const rest = (match[1] ?? '').trim();
  if (rest === '' || /^(?:list|status)$/i.test(rest)) return { action: 'list' };
  if (/^(?:auto|default|reset|clear)$/i.test(rest)) return { action: 'reset' };

  let spec = rest;
  let prompt: string | undefined;
  const colonMatch = /^(.+?):\s+([\s\S]+)$/.exec(rest);
  if (colonMatch !== null) {
    spec = colonMatch[1]!.trim();
    prompt = colonMatch[2]!.trim();
  }

  const tokens = spec.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { action: 'list' };
  let effort: string | undefined;
  if (tokens.length >= 2 && EFFORT_SET.has(tokens[tokens.length - 1]!.toLowerCase())) {
    effort = tokens.pop()!.toLowerCase();
  }
  const rawQuery = tokens.join(' ').trim();
  let query = rawQuery;
  let cliHint: string | undefined;
  const slashIdx = rawQuery.indexOf('/');
  if (slashIdx > 0 && slashIdx < rawQuery.length - 1) {
    const left = rawQuery.slice(0, slashIdx).trim();
    const right = rawQuery.slice(slashIdx + 1).trim();
    if (/^[a-z0-9._-]+$/i.test(left) && right !== '') {
      cliHint = left;
      query = right;
    }
  }
  return {
    action: 'set',
    query,
    ...(cliHint !== undefined ? { cliHint } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(prompt !== undefined && prompt !== '' ? { prompt } : {}),
  };
}

export interface ParsedAgentTarget {
  kind: 'sandbox' | 'cli';
  id: string;
  name: string;
  prompt: string;
  explicit: boolean;
}

const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

const escapeMarkdown = (value: string): string => value.replace(/[\\`*_{}[\]()<>]/g, '\\$&');
type SlackReplyReader = (taskId: string) => { text: string; files?: SlackUpload[] };

/**
 * Strip Slack `<@U...>` bot mentions from the start of a message and match
 * `@AgentName <prompt>` or `AgentName: <prompt>` against configured agents.
 */
export function resolveSlackAgentTarget(
  rawText: string,
  sandboxAgents: ReadonlyArray<{ id: string; name: string }>,
  clis: ReadonlyArray<{ id: string; name: string; available: boolean }>,
  fallback?: { kind: 'sandbox' | 'cli'; id: string; name: string },
): ParsedAgentTarget | null {
  const cleaned = stripLeadingMentions(rawText);
  if (cleaned === '') return null;

  const matchByName = (token: string): { kind: 'sandbox' | 'cli'; id: string; name: string } | undefined => {
    const key = normalize(token);
    if (key === '') return undefined;
    const exactSandbox = sandboxAgents.find((a) => normalize(a.name) === key || a.id === token);
    if (exactSandbox !== undefined) return { kind: 'sandbox', id: exactSandbox.id, name: exactSandbox.name };
    const prefixSandbox = sandboxAgents.find((a) => normalize(a.name).startsWith(key) && key.length >= 2);
    if (prefixSandbox !== undefined) return { kind: 'sandbox', id: prefixSandbox.id, name: prefixSandbox.name };
    const availableClis = clis.filter((c) => c.available);
    const exactCli = availableClis.find((c) => normalize(c.id) === key || normalize(c.name) === key);
    if (exactCli !== undefined) return { kind: 'cli', id: exactCli.id, name: exactCli.name };
    return undefined;
  };

  // Match "@AgentName prompt" or "AgentName: prompt"
  const atMatch = /^@([a-zA-Z0-9._-]+)\s+([\s\S]+)$/.exec(cleaned);
  if (atMatch !== null) {
    const hit = matchByName(atMatch[1]!);
    if (hit !== undefined) return { ...hit, prompt: atMatch[2]!.trim(), explicit: true };
  }
  const colonMatch = /^([a-zA-Z0-9 ._-]{2,40}):\s*([\s\S]+)$/.exec(cleaned);
  if (colonMatch !== null) {
    const hit = matchByName(colonMatch[1]!);
    if (hit !== undefined) return { ...hit, prompt: colonMatch[2]!.trim(), explicit: true };
  }

  if (fallback !== undefined) return { ...fallback, prompt: cleaned, explicit: false };
  if (sandboxAgents[0] !== undefined) {
    return { kind: 'sandbox', id: sandboxAgents[0].id, name: sandboxAgents[0].name, prompt: cleaned, explicit: false };
  }
  const firstCli = clis.find((c) => c.available);
  if (firstCli !== undefined) {
    return { kind: 'cli', id: firstCli.id, name: firstCli.name, prompt: cleaned, explicit: false };
  }
  return null;
}

function matchModelOption(query: string, models: readonly AgentModelOption[]): AgentModelOption | undefined {
  const lower = query.toLowerCase();
  const key = normalize(query);
  return models.find((m) => m.id.toLowerCase() === lower)
    ?? models.find((m) => normalize(m.id) === key || normalize(m.label) === key)
    ?? models.find((m) => (m.id.toLowerCase().startsWith(lower) || normalize(m.label).startsWith(key)) && key.length >= 2)
    ?? models.find((m) => (m.id.toLowerCase().includes(lower) || normalize(m.label).includes(key)) && key.length >= 3);
}

function matchCloudHost(query: string, hosts: readonly SlackCloudHost[]): SlackCloudHost | undefined {
  const key = normalize(query);
  if (key === '') return undefined;
  return hosts.find((h) => h.id === query || normalize(h.name) === key)
    ?? hosts.find((h) => normalize(h.name).startsWith(key) && key.length >= 2)
    ?? hosts.find((h) => normalize(h.name).includes(key) && key.length >= 3);
}

function resolveOptionAnswer(raw: string, question: AgentQuestion): string[] {
  const trimmed = raw.trim();
  if (trimmed === '') return [];
  const options = question.options ?? [];
  if (options.length === 0) return [trimmed];

  const matchOne = (token: string): string => {
    const clean = token.trim();
    if (/^\d+$/.test(clean)) {
      const idx = Number.parseInt(clean, 10) - 1;
      if (idx >= 0 && idx < options.length) return options[idx]!.id;
    }
    const lower = clean.toLowerCase();
    const key = normalize(clean);
    const hit = options.find((o) => o.id.toLowerCase() === lower || o.label.toLowerCase() === lower)
      ?? options.find((o) => normalize(o.id) === key || normalize(o.label) === key)
      ?? (key.length >= 2 ? options.find((o) => normalize(o.label).startsWith(key)) : undefined);
    return hit !== undefined ? hit.id : clean;
  };

  if (question.multiSelect === true) {
    const parts = trimmed.split(/\s*(?:,|;|\band\b)\s*/i).map((p) => p.trim()).filter(Boolean);
    return [...new Set(parts.map(matchOne))];
  }
  return [matchOne(trimmed)];
}

/**
 * Parse a human Slack reply into `AgentQuestionAnswers` (`questionId -> string[]`).
 * Supports option numbers (`1`, `2`), option labels/ids, free text, multi-select
 * comma lists (`1, 3`), and multi-question line-by-line or numbered (`1: ...`) replies.
 */
export function parseSlackQuestionAnswer(
  replyText: string,
  questions: readonly AgentQuestion[],
): AgentQuestionAnswers {
  const cleaned = stripLeadingMentions(replyText);
  const answers: AgentQuestionAnswers = {};
  if (questions.length === 0) return answers;
  if (questions.length === 1) {
    answers[questions[0]!.id] = resolveOptionAnswer(cleaned, questions[0]!);
    return answers;
  }

  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const numbered = new Map<number, string>();
  let anyNumbered = false;
  for (const line of lines) {
    const m = /^(?:q\s*)?(\d+)\s*[:.)-]\s*([\s\S]+)$/i.exec(line);
    if (m !== null) {
      const idx = Number.parseInt(m[1]!, 10) - 1;
      if (idx >= 0 && idx < questions.length) {
        numbered.set(idx, m[2]!.trim());
        anyNumbered = true;
      }
    }
  }

  questions.forEach((q, idx) => {
    const value = anyNumbered ? numbered.get(idx) : lines[idx];
    if (value !== undefined && value !== '') {
      answers[q.id] = resolveOptionAnswer(value, q);
    } else if (idx === 0 && lines.length === 1 && !anyNumbered) {
      answers[q.id] = resolveOptionAnswer(cleaned, q);
    } else {
      answers[q.id] = [];
    }
  });
  return answers;
}

export function formatSlackQuestionPrompt(agentName: string, request: AgentQuestionRequest): string {
  const lines: string[] = [
    `*${escapeMarkdown(agentName)}* has a question:`,
  ];
  request.questions.forEach((q, idx) => {
    const prefix = request.questions.length > 1 ? `Q${idx + 1}: ` : '';
    const header = q.header !== undefined && q.header.trim() !== '' ? `*${escapeMarkdown(q.header.trim())}* — ` : '';
    lines.push('', `${prefix}${header}${q.question}`);
    if (q.options !== undefined && q.options.length > 0) {
      q.options.forEach((opt, oIdx) => {
        const desc = opt.description !== undefined && opt.description.trim() !== '' ? ` — ${opt.description.trim()}` : '';
        lines.push(`${oIdx + 1}. *${escapeMarkdown(opt.label)}*${desc}`);
      });
    }
  });
  const hasOptions = request.questions.some((q) => (q.options?.length ?? 0) > 0);
  const hint = request.questions.length > 1
    ? 'Reply in this thread with one answer per line (or `1: ...`, `2: ...`).'
    : hasOptions
      ? 'Reply in this thread with the option number (e.g. `1`), label, or your own answer.'
      : 'Reply in this thread with your answer.';
  lines.push('', hint);
  return lines.join('\n');
}

export class SlackAgentBridge {
  private createTask: TaskCreator | undefined;
  private readReply: SlackReplyReader | undefined;
  private state: PersistedBridgeState = { lastSeenTs: '', threads: {} };
  private readonly pending = new Map<string, PendingSlackTask>();
  private readonly activeByThread = new Map<string, ActiveThreadRun>();
  private readonly queues = new Map<string, QueuedSlackItem[]>();
  private readonly pendingQuestionsByThread = new Map<string, PendingSlackQuestion>();
  private readonly questionThreadsById = new Map<string, string>();
  private readonly dispatchingThreads = new Set<string>();
  private readonly seen = new Set<string>();
  private stopListener: (() => void) | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly deps: SlackAgentBridgeDeps) {
    try {
      const parsed = JSON.parse(readFileSync(deps.file, 'utf8')) as Partial<PersistedBridgeState>;
      this.state = {
        lastSeenTs: typeof parsed.lastSeenTs === 'string' ? parsed.lastSeenTs : '',
        threads: parsed.threads !== undefined && typeof parsed.threads === 'object' ? parsed.threads : {},
      };
    } catch { /* fresh state */ }
  }

  setTaskCreator(create: TaskCreator): void { this.createTask = create; }
  setReplyReader(read: SlackReplyReader): void { this.readReply = read; }

  /** Read-only view of a thread's persisted binding (for diagnostics and tests). */
  getThreadBinding(threadTs: string): SlackThreadBinding | undefined {
    const binding = this.state.threads[threadTs];
    return binding !== undefined ? { ...binding } : undefined;
  }

  /** Number of pending queued messages waiting in a Slack thread. */
  queuedCount(threadTs: string): number {
    return this.queues.get(threadTs)?.length ?? 0;
  }

  /**
   * Bind a Slack thread created by an agent's `slack_send` notification so
   * human replies inside that thread automatically continue the same agent
   * and task conversation.
   */
  registerNotificationThread(info: {
    threadTs: string;
    taskId: string;
    agentKind: 'sandbox' | 'cli';
    agentId: string;
    agentName: string;
  }): void {
    if (info.threadTs === '') return;
    const prev = this.state.threads[info.threadTs];
    this.state.threads[info.threadTs] = {
      ...(prev !== undefined ? prev : {}),
      slackThreadTs: info.threadTs,
      lastTaskId: info.taskId,
      agentKind: info.agentKind,
      agentId: info.agentId,
      agentName: info.agentName,
      updatedAt: new Date().toISOString(),
    };
    this.persist();
  }

  /**
   * Forward a mid-run agent question (`AgentQuestionRequest`) into Slack so the
   * user can answer it directly by replying in that thread.
   */
  async questionRequested(request: AgentQuestionRequest): Promise<void> {
    if (request.status !== 'pending') {
      const existingTs = this.questionThreadsById.get(request.id);
      if (existingTs !== undefined) {
        this.questionThreadsById.delete(request.id);
        if (this.pendingQuestionsByThread.get(existingTs)?.request.id === request.id) {
          this.pendingQuestionsByThread.delete(existingTs);
        }
      }
      return;
    }
    if (this.questionThreadsById.has(request.id)) return;
    if (!this.deps.slack.status().configured) return;

    const pendingTask = this.pending.get(request.taskId);
    const existingBinding = pendingTask !== undefined
      ? this.state.threads[pendingTask.slackThreadTs]
      : Object.values(this.state.threads).find((b) => b.lastTaskId === request.taskId);
    const targetThreadTs = pendingTask?.slackThreadTs ?? existingBinding?.slackThreadTs;
    const resolvedAgent = this.deps.questions?.resolveAgent?.(request.taskId, request.agent);
    const agentName = pendingTask?.agentName ?? existingBinding?.agentName ?? resolvedAgent?.name ?? request.agent;

    const promptText = formatSlackQuestionPrompt(agentName, request);
    const sent = await this.deps.slack.send(
      promptText,
      request.taskId,
      targetThreadTs !== undefined ? { threadTs: targetThreadTs } : undefined,
    ).catch(() => undefined);
    const threadTs = sent?.threadTs || targetThreadTs || '';
    if (threadTs === '') return;

    this.pendingQuestionsByThread.set(threadTs, { request, agentName });
    this.questionThreadsById.set(request.id, threadTs);

    if (this.state.threads[threadTs] === undefined) {
      this.state.threads[threadTs] = {
        slackThreadTs: threadTs,
        lastTaskId: request.taskId,
        agentKind: resolvedAgent?.kind ?? 'cli',
        agentId: resolvedAgent?.id ?? request.agent,
        agentName,
        updatedAt: new Date().toISOString(),
      };
      this.persist();
    }
  }

  private persist(): void {
    const entries = Object.entries(this.state.threads);
    if (entries.length > KEEP_THREADS) {
      entries.sort((a, b) => a[1].updatedAt.localeCompare(b[1].updatedAt));
      for (const [key] of entries.slice(0, entries.length - KEEP_THREADS)) delete this.state.threads[key];
    }
    mkdirSync(dirname(this.deps.file), { recursive: true });
    writeFileSync(this.deps.file, JSON.stringify(this.state), { mode: 0o600 });
    try { chmodSync(this.deps.file, 0o600); } catch { /* best effort */ }
  }

  start(): void {
    if (this.pollTimer !== undefined) return;
    this.stopListener = this.deps.slack.onMessage((msg) => {
      void this.handleMessage(msg).catch((err: unknown) => {
        console.error('[slack-bridge] handleMessage failed:', err);
      });
    });
    this.pollTimer = setInterval(() => {
      void this.poll().catch((err: unknown) => {
        console.error('[slack-bridge] poll failed:', err);
      });
    }, POLL_MS);
    this.pollTimer.unref();
  }

  stop(): void {
    if (this.pollTimer !== undefined) { clearInterval(this.pollTimer); this.pollTimer = undefined; }
    this.stopListener?.();
    this.stopListener = undefined;
    for (const item of this.pending.values()) this.clearTaskTimers(item);
  }

  private clearTaskTimers(item: PendingSlackTask): void {
    if (item.flushTimer !== undefined) {
      clearTimeout(item.flushTimer);
      delete item.flushTimer;
    }
    if (item.heartbeatTimer !== undefined) {
      clearInterval(item.heartbeatTimer);
      delete item.heartbeatTimer;
    }
  }

  private formatLoadingLine(item: PendingSlackTask): string {
    const frame = LOADING_FRAMES[item.spinnerStep % LOADING_FRAMES.length]!;
    const elapsedSec = Math.max(0, Math.floor((Date.now() - item.startedAt) / 1_000));
    const activity = item.lastActivity !== undefined && item.lastActivity !== '' ? ` · ${item.lastActivity}` : '';
    const elapsed = elapsedSec >= 2 ? ` (${elapsedSec}s)` : '';
    return `${frame} Working on it as *${item.agentName}*${item.modelBadge}${item.cloudBadge}${activity}…${elapsed}`;
  }

  private startLoadingHeartbeat(taskId: string, item: PendingSlackTask): void {
    if (item.statusMessageTs === undefined || typeof this.deps.slack.update !== 'function') return;
    const intervalMs = this.deps.loadingHeartbeatMs ?? DEFAULT_LOADING_HEARTBEAT_MS;
    if (intervalMs <= 0) return;
    item.heartbeatTimer = setInterval(() => {
      const current = this.pending.get(taskId);
      if (current === undefined || current.statusMessageTs === undefined) {
        this.clearTaskTimers(item);
        return;
      }
      // Once assistant text is actively streaming, let stream updates own the message.
      if (current.lastPushedText !== '') return;
      current.spinnerStep += 1;
      void this.deps.slack.update(current.statusMessageTs, this.formatLoadingLine(current)).catch(() => undefined);
    }, intervalMs);
    item.heartbeatTimer.unref?.();
  }

  /**
   * Attach a Slack reply target handed off from a local Conductor laptop to this
   * Cloud host (which has send-only Slack credentials), so this host streams
   * progress and posts the final reply directly even if the laptop sleeps.
   */
  attachRemoteSlackReply(taskId: string, target: {
    threadTs: string;
    statusMessageTs?: string | undefined;
    triggerMessageTs?: string | undefined;
    agentName: string;
  }): void {
    const status = this.deps.slack.status();
    if (!status.configured) return;
    const item: PendingSlackTask = {
      slackThreadTs: target.threadTs,
      agentName: target.agentName,
      ...(target.statusMessageTs !== undefined && target.statusMessageTs !== '' ? { statusMessageTs: target.statusMessageTs } : {}),
      ...(target.triggerMessageTs !== undefined && target.triggerMessageTs !== '' ? { triggerMessageTs: target.triggerMessageTs } : {}),
      modelBadge: '',
      cloudBadge: '',
      startedAt: Date.now(),
      lastPushedText: '',
      lastPushedAt: 0,
      spinnerStep: 0,
      flushing: false,
    };
    this.pending.set(taskId, item);
    this.startLoadingHeartbeat(taskId, item);
  }

  /**
   * Called when a running task emits stream events (or Cloud-mirrored updates) so
   * Slack updates the in-thread loading message with live response text or activity.
   */
  taskProgress(taskId: string, kind?: string): void {
    const item = this.pending.get(taskId);
    if (item === undefined || item.delegatedSlack === true || item.statusMessageTs === undefined) return;
    if (typeof this.deps.slack.update !== 'function') return;

    if (kind === 'tool_call') item.lastActivity = 'running tools';
    else if (kind === 'thinking') item.lastActivity = 'thinking';
    else if (kind === 'progress' && item.lastActivity === undefined) item.lastActivity = 'working';

    const throttleMs = this.deps.streamThrottleMs ?? DEFAULT_STREAM_THROTTLE_MS;
    const elapsed = Date.now() - item.lastPushedAt;
    if (elapsed >= throttleMs && !item.flushing) {
      void this.flushStream(taskId);
      return;
    }
    if (item.flushTimer === undefined) {
      const waitMs = Math.max(25, throttleMs - elapsed);
      item.flushTimer = setTimeout(() => {
        delete item.flushTimer;
        void this.flushStream(taskId);
      }, waitMs);
      item.flushTimer.unref?.();
    }
  }

  private async flushStream(taskId: string): Promise<void> {
    const item = this.pending.get(taskId);
    if (item === undefined || item.statusMessageTs === undefined || item.flushing) return;
    if (typeof this.deps.slack.update !== 'function') return;

    const latest = this.readReply?.(taskId)?.text.trim() ?? '';
    if (latest === '') {
      // No text yet — refresh the loading line if activity changed.
      if (item.lastActivity !== undefined) {
        item.flushing = true;
        item.lastPushedAt = Date.now();
        try {
          await this.deps.slack.update(item.statusMessageTs, this.formatLoadingLine(item));
        } catch { /* best effort */ } finally {
          item.flushing = false;
        }
      }
      return;
    }
    if (latest === item.lastPushedText) return;

    const translated = translateTablesForSlack(latest);
    const preview = translated.length > STREAM_PREVIEW_LIMIT
      ? `…${translated.slice(translated.length - STREAM_PREVIEW_LIMIT)}`
      : translated;
    const streamBody = `**${escapeMarkdown(item.agentName)}:**\n\n${preview} ▍`;
    item.flushing = true;
    item.lastPushedAt = Date.now();
    try {
      await this.deps.slack.update(item.statusMessageTs, streamBody, { markdown: true });
      item.lastPushedText = latest;
    } catch { /* best effort */ } finally {
      item.flushing = false;
    }
  }

  /** Poll channel & active threads when Socket Mode is not connected. */
  async poll(): Promise<void> {
    const status = this.deps.slack.status();
    if (!status.configured || status.sendOnly === true) return;
    // Seed lastSeenTs on first run so we never replay historical channel messages.
    const recent = await this.deps.slack.recent(15).catch(() => []);
    if (this.state.lastSeenTs === '') {
      const newest = recent.map((m) => m.id).sort().at(-1);
      if (newest !== undefined) { this.state.lastSeenTs = newest; this.persist(); }
      return;
    }
    const freshTop = recent
      .filter((m) => m.id > this.state.lastSeenTs && this.deps.slack.isOwner(m))
      .sort((a, b) => a.id.localeCompare(b.id));
    for (const msg of freshTop) await this.handleMessage(msg);

    // Check active bound Slack threads for new human follow-ups.
    for (const binding of Object.values(this.state.threads)) {
      const replies = await this.deps.slack.repliesInThread(binding.slackThreadTs).catch(() => []);
      const freshReplies = replies
        .filter((m) => m.id > this.state.lastSeenTs)
        .sort((a, b) => a.id.localeCompare(b.id));
      for (const msg of freshReplies) await this.handleMessage(msg);
    }
  }

  private ensureThreadBinding(
    threadTs: string,
    sandboxAgents: ReadonlyArray<{ id: string; name: string }>,
    clis: ReadonlyArray<{ id: string; name: string; available: boolean }>,
  ): SlackThreadBinding | null {
    const existing = this.state.threads[threadTs];
    if (existing !== undefined) return existing;
    if (sandboxAgents[0] !== undefined) {
      const created: SlackThreadBinding = {
        slackThreadTs: threadTs,
        agentKind: 'sandbox',
        agentId: sandboxAgents[0].id,
        agentName: sandboxAgents[0].name,
        updatedAt: new Date().toISOString(),
      };
      this.state.threads[threadTs] = created;
      return created;
    }
    const firstCli = clis.find((c) => c.available);
    if (firstCli !== undefined) {
      const created: SlackThreadBinding = {
        slackThreadTs: threadTs,
        agentKind: 'cli',
        agentId: firstCli.id,
        agentName: firstCli.name,
        updatedAt: new Date().toISOString(),
      };
      this.state.threads[threadTs] = created;
      return created;
    }
    return null;
  }

  private candidateClisForBinding(
    binding: Pick<SlackThreadBinding, 'agentKind' | 'agentId' | 'cliId'>,
    clis: ReadonlyArray<{ id: string; name: string; available: boolean }>,
  ): string[] {
    const seenIds = new Set<string>();
    const out: string[] = [];
    const add = (id: string | undefined): void => {
      if (id !== undefined && id !== '' && !seenIds.has(id)) {
        seenIds.add(id);
        out.push(id);
      }
    };
    add(binding.cliId);
    if (binding.agentKind === 'cli') {
      add(binding.agentId);
      return out;
    }
    try { add(this.deps.agents.startingCli(binding.agentId, undefined, true)); } catch { /* no default cli */ }
    for (const id of this.deps.models?.listClisForAgent?.(binding.agentId) ?? []) add(id);
    for (const c of clis) if (c.available) add(c.id);
    return out;
  }

  private async handleDelegateCommand(
    cmd: ParsedDelegateCommand,
    threadTs: string,
    sandboxAgents: ReadonlyArray<{ id: string; name: string }>,
    clis: ReadonlyArray<{ id: string; name: string; available: boolean }>,
  ): Promise<string | undefined> {
    if (this.deps.cloud === undefined) {
      await this.deps.slack.send('Cloud delegation is not available in this Conductor instance.', undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }
    const hosts = this.deps.cloud.listHosts();
    const existing = this.state.threads[threadTs];

    if (cmd.action === 'status') {
      const current = existing?.cloudHostId !== undefined
        ? `*Cloud · ${existing.cloudHostName ?? existing.cloudHostId}*`
        : '*Local*';
      const hostLines = hosts.length > 0
        ? hosts.map((h) => `• *${h.name}*${h.url ? ` (${h.url})` : ''}`)
        : ['• (No Cloud hosts connected yet — add one in Conductor → Settings → Remote / Cloud)'];
      const body = [
        `This thread is currently running on: ${current}`,
        '',
        'Available Cloud hosts:',
        ...hostLines,
        '',
        'Commands: `/delegate <host>`, `/delegate <host>: <message>`, or `/delegate off` to switch back to local.',
      ].join('\n');
      await this.deps.slack.send(body, undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }

    if (cmd.action === 'off') {
      if (existing !== undefined) {
        delete existing.cloudHostId;
        delete existing.cloudHostName;
        existing.updatedAt = new Date().toISOString();
        this.persist();
      }
      await this.deps.slack.send('Switched this thread back to *Local* execution.', undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }

    if (hosts.length === 0) {
      await this.deps.slack.send('No Cloud hosts are configured yet. Connect a Cloud host in Conductor first.', undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }

    let matched: SlackCloudHost | undefined;
    if (/^(?:on|cloud)$/i.test(cmd.host)) {
      if (hosts.length === 1) {
        matched = hosts[0];
      } else {
        const list = hosts.map((h) => `• *${h.name}*`).join('\n');
        await this.deps.slack.send(`Multiple Cloud hosts are available. Specify one with \`/delegate <host>\`:\n${list}`, undefined, { threadTs }).catch(() => undefined);
        return undefined;
      }
    } else {
      matched = matchCloudHost(cmd.host, hosts);
    }

    if (matched === undefined) {
      const list = hosts.map((h) => `• *${h.name}*`).join('\n');
      await this.deps.slack.send(`No Cloud host matched *${cmd.host}*.\nAvailable Cloud hosts:\n${list}`, undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }

    const binding = this.ensureThreadBinding(threadTs, sandboxAgents, clis);
    if (binding === null) {
      await this.deps.slack.send('No agents are available yet. Create an agent or sign in to a CLI in Conductor first.', undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }
    binding.cloudHostId = matched.id;
    binding.cloudHostName = matched.name;
    binding.updatedAt = new Date().toISOString();
    this.persist();

    if (cmd.prompt !== undefined && cmd.prompt !== '') {
      await this.deps.slack.send(`Delegated this thread to *Cloud · ${matched.name}*.`, undefined, { threadTs }).catch(() => undefined);
      return cmd.prompt;
    }
    await this.deps.slack.send(
      `Delegated this thread to *Cloud · ${matched.name}* (agent: *${binding.agentName}*). Follow-ups in this thread will run on Cloud; use \`/delegate off\` to return to local.`,
      undefined,
      { threadTs },
    ).catch(() => undefined);
    return undefined;
  }

  private async handleModelCommand(
    cmd: ParsedModelCommand,
    threadTs: string,
    sandboxAgents: ReadonlyArray<{ id: string; name: string }>,
    clis: ReadonlyArray<{ id: string; name: string; available: boolean }>,
  ): Promise<string | undefined> {
    const binding = this.ensureThreadBinding(threadTs, sandboxAgents, clis);
    if (binding === null) {
      await this.deps.slack.send('No agents are available yet. Create an agent or sign in to a CLI in Conductor first.', undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }

    if (cmd.action === 'reset') {
      delete binding.model;
      delete binding.effort;
      delete binding.cliId;
      binding.updatedAt = new Date().toISOString();
      this.persist();
      await this.deps.slack.send(`Reset model for *${binding.agentName}* in this thread to *auto / default*.`, undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }

    const candidateClis = this.candidateClisForBinding(binding, clis);
    const primaryCli = candidateClis[0];

    if (cmd.action === 'list') {
      const currentDesc = binding.model !== undefined
        ? `\`${binding.model}\`${binding.effort !== undefined ? ` (effort: \`${binding.effort}\`)` : ''}${binding.cliId !== undefined ? ` on *${binding.cliId}*` : ''}`
        : `*auto / default*${primaryCli !== undefined ? ` (CLI: *${primaryCli}*)` : ''}`;
      const sections: string[] = [
        `Model for *${binding.agentName}* in this thread: ${currentDesc}`,
      ];
      if (this.deps.models !== undefined && candidateClis.length > 0) {
        const catalogs = await Promise.all(candidateClis.map((id) => this.deps.models!.getCatalog(id).catch(() => undefined)));
        for (const catalog of catalogs) {
          if (catalog === undefined) continue;
          if (catalog.models.length > 0) {
            const lines = catalog.models.map((m) => {
              const eff = m.efforts !== undefined && m.efforts.length > 0 ? ` [${m.efforts.join('/')}]` : '';
              const def = m.isDefault === true ? ' _(default)_' : '';
              return `• \`${m.id}\` — ${m.label}${def}${eff}`;
            });
            sections.push('', `*${catalog.agentId}* models:`, ...lines);
          } else if (catalog.error !== undefined) {
            sections.push('', `*${catalog.agentId}*: ${catalog.error}`);
          }
        }
      }
      sections.push('', 'Set with `/model <model> [effort]` (e.g. `/model opus high`), `/model <cli>/<model>`, or `/model auto`.');
      await this.deps.slack.send(sections.join('\n'), undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }

    // `cmd.action === 'set'`
    let targetClis = candidateClis;
    if (cmd.cliHint !== undefined) {
      const hintKey = normalize(cmd.cliHint);
      const matchedCli = candidateClis.find((id) => normalize(id) === hintKey)
        ?? clis.find((c) => c.available && (normalize(c.id) === hintKey || normalize(c.name) === hintKey))?.id;
      if (matchedCli === undefined) {
        await this.deps.slack.send(`CLI *${cmd.cliHint}* is not available for *${binding.agentName}*.`, undefined, { threadTs }).catch(() => undefined);
        return undefined;
      }
      targetClis = [matchedCli];
    }

    let chosenCli: string | undefined = targetClis[0];
    let chosenModel: string | undefined;
    let chosenLabel: string | undefined;
    let supportedEfforts: string[] | undefined;
    let catalogsChecked = 0;
    const allAvailable: Array<{ cli: string; models: AgentModelOption[] }> = [];

    if (this.deps.models !== undefined && targetClis.length > 0) {
      for (const cliId of targetClis) {
        const catalog = await this.deps.models.getCatalog(cliId).catch(() => undefined);
        if (catalog === undefined || catalog.models.length === 0) continue;
        catalogsChecked += 1;
        allAvailable.push({ cli: cliId, models: catalog.models });
        const hit = matchModelOption(cmd.query, catalog.models);
        if (hit !== undefined) {
          chosenCli = cliId;
          chosenModel = hit.id;
          chosenLabel = hit.label;
          supportedEfforts = hit.efforts !== undefined && hit.efforts.length > 0 ? hit.efforts : catalog.efforts;
          break;
        }
      }
    }

    if (chosenModel === undefined) {
      if (catalogsChecked > 0) {
        const list = allAvailable
          .flatMap((entry) => entry.models.map((m) => `• \`${m.id}\` (${entry.cli} — ${m.label})`))
          .slice(0, 20)
          .join('\n');
        await this.deps.slack.send(
          `No model matched *${cmd.query}* for *${binding.agentName}*.\nAvailable models:\n${list}`,
          undefined,
          { threadTs },
        ).catch(() => undefined);
        return undefined;
      }
      if (!MODEL_SLUG.test(cmd.query)) {
        await this.deps.slack.send(`Invalid model name *${cmd.query}*. Use \`/model\` to list available models.`, undefined, { threadTs }).catch(() => undefined);
        return undefined;
      }
      chosenModel = cmd.query;
    }

    let chosenEffort = cmd.effort;
    if (chosenEffort !== undefined && supportedEfforts !== undefined && supportedEfforts.length > 0 && !supportedEfforts.includes(chosenEffort)) {
      await this.deps.slack.send(
        `Model \`${chosenModel}\` does not support effort \`${chosenEffort}\`. Supported efforts: ${supportedEfforts.map((e) => `\`${e}\``).join(', ')}.`,
        undefined,
        { threadTs },
      ).catch(() => undefined);
      return undefined;
    }
    if (chosenEffort === undefined && cmd.effort === undefined) {
      // Clear any previous effort that might not apply to the newly selected model.
      chosenEffort = undefined;
    }

    if (chosenCli !== undefined) binding.cliId = chosenCli;
    binding.model = chosenModel;
    if (chosenEffort !== undefined) binding.effort = chosenEffort;
    else delete binding.effort;
    binding.updatedAt = new Date().toISOString();
    this.persist();

    const labelPart = chosenLabel !== undefined && chosenLabel.toLowerCase() !== chosenModel.toLowerCase() ? ` (${chosenLabel})` : '';
    const effortPart = chosenEffort !== undefined ? ` · effort \`${chosenEffort}\`` : '';
    const cliPart = chosenCli !== undefined ? ` on *${chosenCli}*` : '';
    await this.deps.slack.send(
      `Set model for *${binding.agentName}* in this thread to \`${chosenModel}\`${labelPart}${effortPart}${cliPart}.`,
      undefined,
      { threadTs },
    ).catch(() => undefined);
    return cmd.prompt;
  }

  private async handleQueueCommand(cmd: ParsedQueueCommand, threadTs: string): Promise<string | undefined> {
    if (cmd.action === 'enqueue') return cmd.prompt;
    const queue = this.queues.get(threadTs) ?? [];
    if (cmd.action === 'clear') {
      if (queue.length === 0) {
        await this.deps.slack.send('No queued messages in this thread.', undefined, { threadTs }).catch(() => undefined);
        return undefined;
      }
      const removed = queue.length;
      for (const item of queue) {
        for (const id of item.attachmentIds) this.deps.attachments?.discard(id);
      }
      this.queues.delete(threadTs);
      await this.deps.slack.send(`Cleared ${removed} queued message${removed === 1 ? '' : 's'} from this thread.`, undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }
    const active = this.activeByThread.get(threadTs);
    if (active === undefined && queue.length === 0) {
      await this.deps.slack.send('Nothing is running or queued in this thread.', undefined, { threadTs }).catch(() => undefined);
      return undefined;
    }
    const lines: string[] = [];
    if (active !== undefined) lines.push(`Active: *${active.agentName}* (task \`${active.taskId.slice(0, 8)}\`)`);
    if (queue.length > 0) {
      lines.push(`Queued (${queue.length}):`);
      queue.forEach((item, idx) => {
        const tag = item.mode === 'steer' ? '[steer] ' : '';
        const preview = item.target.prompt.length > 100 ? `${item.target.prompt.slice(0, 100)}…` : item.target.prompt;
        lines.push(`${idx + 1}. ${tag}*${item.target.name}*: ${preview}`);
      });
    } else {
      lines.push('No messages queued behind the active run.');
    }
    await this.deps.slack.send(lines.join('\n'), undefined, { threadTs }).catch(() => undefined);
    return undefined;
  }

  private enqueueItem(threadTs: string, item: QueuedSlackItem): number {
    let queue = this.queues.get(threadTs);
    if (queue === undefined) {
      queue = [];
      this.queues.set(threadTs, queue);
    }
    if (item.mode === 'steer') {
      // Insert ahead of normal queued messages, preserving FIFO among steers.
      let idx = 0;
      while (idx < queue.length && queue[idx]!.mode === 'steer') idx += 1;
      queue.splice(idx, 0, item);
      return idx + 1;
    }
    queue.push(item);
    return queue.length;
  }

  private async ingestSlackAttachments(message: SlackMessage, threadTs: string): Promise<{ attachmentIds: string[]; hadError: boolean }> {
    const files = message.files ?? [];
    const attachmentIds: string[] = [];
    if (files.length === 0) return { attachmentIds, hadError: false };
    const failed: string[] = [];
    const attachments = this.deps.attachments;
    for (const file of files.slice(0, MAX_ATTACHMENTS_PER_MESSAGE)) {
      try {
        if (attachments === undefined) throw new Error('Attachments are unavailable.');
        const result = await attachments.ingest(await this.deps.slack.downloadFile(file));
        attachmentIds.push(...result.attachments.map((item) => item.id));
        failed.push(...result.rejected.map((item) => `${item.fileName} (${item.message})`));
      } catch (error) {
        failed.push(`${file.name} (${error instanceof Error ? error.message : 'download failed'})`);
      }
    }
    if (files.length > MAX_ATTACHMENTS_PER_MESSAGE) failed.push(`Only the first ${MAX_ATTACHMENTS_PER_MESSAGE} attachments can be added to one message.`);
    if (failed.length > 0) {
      await this.deps.slack.send(`Could not add these Slack attachments:\n${failed.map((name) => `• ${name}`).join('\n')}`, undefined, { threadTs }).catch(() => undefined);
      return { attachmentIds, hadError: true };
    }
    return { attachmentIds, hadError: false };
  }

  private async startThreadTask(
    threadTs: string,
    target: ParsedAgentTarget,
    attachmentIds: string[],
    triggerMessageTs?: string,
  ): Promise<void> {
    const existing = this.state.threads[threadTs];
    const switchingAgent = existing !== undefined && (existing.agentId !== target.id || existing.agentKind !== target.kind);
    const parentTaskId = existing !== undefined && !switchingAgent ? existing.lastTaskId : undefined;
    const preservedCloudId = existing?.cloudHostId;
    const preservedCloudName = existing?.cloudHostName;
    const activeCliOverride = !switchingAgent ? existing?.cliId : undefined;
    const activeModel = !switchingAgent ? existing?.model : undefined;
    const activeEffort = !switchingAgent ? existing?.effort : undefined;

    const cliId = activeCliOverride
      ?? (target.kind === 'sandbox' ? this.deps.agents.startingCli(target.id, undefined, true) : target.id);
    const runOptions: RunOptions | undefined = (activeModel !== undefined || activeEffort !== undefined)
      ? {
        main: {
          ...(activeModel !== undefined ? { model: activeModel } : {}),
          ...(activeEffort !== undefined ? { effort: activeEffort } : {}),
        },
        mainAgentId: cliId,
      }
      : undefined;

    const useCloudHost = preservedCloudId !== undefined && this.deps.cloud !== undefined
      ? this.deps.cloud.listHosts().find((h) => h.id === preservedCloudId)
      : undefined;
    const modelBadge = activeModel !== undefined
      ? ` (\`${activeModel}\`${activeEffort !== undefined ? ` · ${activeEffort}` : ''})`
      : '';
    const cloudBadge = useCloudHost !== undefined ? ` on *Cloud · ${useCloudHost.name}*` : '';

    if (triggerMessageTs !== undefined) {
      void this.deps.slack.addReaction?.(triggerMessageTs, LOADING_REACTION).catch(() => undefined);
    }
    const statusSent = await this.deps.slack.send(
      `⏳ Working on it as *${target.name}*${modelBadge}${cloudBadge}…`,
      undefined,
      { threadTs },
    ).catch(() => undefined);
    const statusMessageTs = statusSent?.ts !== undefined && statusSent.ts !== '' ? statusSent.ts : undefined;

    const makePending = (cloudHostName?: string): PendingSlackTask => ({
      slackThreadTs: threadTs,
      agentName: target.name,
      ...(cloudHostName !== undefined ? { cloudHostName } : {}),
      ...(statusMessageTs !== undefined ? { statusMessageTs } : {}),
      ...(triggerMessageTs !== undefined ? { triggerMessageTs } : {}),
      modelBadge,
      cloudBadge,
      startedAt: Date.now(),
      lastPushedText: '',
      lastPushedAt: 0,
      spinnerStep: 0,
      flushing: false,
    });

    let createdTaskId: string | undefined;
    try {
      let created: Task;
      if (useCloudHost !== undefined && this.deps.cloud !== undefined) {
        const cloudHandlesSlack = await this.deps.cloud.hasSlackHandoff?.(useCloudHost.id).catch(() => false) ?? false;
        created = await this.deps.cloud.createDelegatedTask(useCloudHost.id, {
          workspaceId: this.deps.workspaceId(),
          objective: target.prompt,
          ...(parentTaskId !== undefined ? { parentTaskId } : {}),
          agentId: cliId,
          ...(target.kind === 'sandbox' ? { sandboxAgentId: target.id } : {}),
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          ...(runOptions !== undefined ? { runOptions } : {}),
          ...(cloudHandlesSlack ? {
            slackReply: {
              threadTs,
              ...(statusMessageTs !== undefined ? { statusMessageTs } : {}),
              ...(triggerMessageTs !== undefined ? { triggerMessageTs } : {}),
              agentName: target.name,
            },
          } : {}),
        });
        createdTaskId = created.id;
        if (target.kind === 'sandbox' && parentTaskId === undefined) {
          this.deps.agents.bindThread(created.threadId ?? created.id, target.id);
        }
        this.deps.cloud.onThreadDelegated?.(created.threadId ?? created.id, useCloudHost.id);
        const pendingItem = makePending(useCloudHost.name);
        if (cloudHandlesSlack) pendingItem.delegatedSlack = true;
        this.pending.set(created.id, pendingItem);
        this.activeByThread.set(threadTs, { taskId: created.id, agentName: target.name, steering: false });
        if (!cloudHandlesSlack) this.startLoadingHeartbeat(created.id, pendingItem);
      } else {
        if (this.createTask === undefined) return;
        created = await this.createTask({
          workspaceId: this.deps.workspaceId(),
          objective: target.prompt,
          ...(parentTaskId !== undefined ? { parentTaskId } : {}),
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          ...(runOptions !== undefined ? { runOptions } : {}),
          agentId: cliId,
          onCreated: (task) => {
            createdTaskId = task.id;
            if (target.kind === 'sandbox' && parentTaskId === undefined) {
              this.deps.agents.bindThread(task.threadId ?? task.id, target.id);
            }
            const pendingItem = makePending();
            this.pending.set(task.id, pendingItem);
            this.activeByThread.set(threadTs, { taskId: task.id, agentName: target.name, steering: false });
            this.startLoadingHeartbeat(task.id, pendingItem);
          },
        });
        if (!this.pending.has(created.id)) {
          createdTaskId = created.id;
          const pendingItem = makePending();
          this.pending.set(created.id, pendingItem);
          this.activeByThread.set(threadTs, { taskId: created.id, agentName: target.name, steering: false });
          this.startLoadingHeartbeat(created.id, pendingItem);
        }
      }

      const nextBinding: SlackThreadBinding = {
        slackThreadTs: threadTs,
        lastTaskId: created.id,
        agentKind: target.kind,
        agentId: target.id,
        agentName: target.name,
        ...(preservedCloudId !== undefined ? { cloudHostId: preservedCloudId } : {}),
        ...(preservedCloudName !== undefined ? { cloudHostName: preservedCloudName } : {}),
        ...(activeCliOverride !== undefined ? { cliId: activeCliOverride } : {}),
        ...(activeModel !== undefined ? { model: activeModel } : {}),
        ...(activeEffort !== undefined ? { effort: activeEffort } : {}),
        updatedAt: new Date().toISOString(),
      };
      this.state.threads[threadTs] = nextBinding;
      this.persist();
    } catch (error) {
      if (triggerMessageTs !== undefined) {
        void this.deps.slack.removeReaction?.(triggerMessageTs, LOADING_REACTION).catch(() => undefined);
      }
      if (createdTaskId !== undefined) {
        const failedItem = this.pending.get(createdTaskId);
        if (failedItem !== undefined) this.clearTaskTimers(failedItem);
        this.pending.delete(createdTaskId);
        if (this.activeByThread.get(threadTs)?.taskId === createdTaskId) this.activeByThread.delete(threadTs);
      }
      for (const id of attachmentIds) this.deps.attachments?.discard(id);
      const reason = error instanceof Error ? error.message : String(error);
      const errText = `Could not start *${target.name}*: ${reason}`;
      if (statusMessageTs !== undefined && typeof this.deps.slack.update === 'function') {
        await this.deps.slack.update(statusMessageTs, errText).catch(() => undefined);
      } else {
        await this.deps.slack.send(errText, undefined, { threadTs }).catch(() => undefined);
      }
    }
  }

  private async dispatchNext(threadTs: string, allowNormalQueue: boolean): Promise<void> {
    if (this.dispatchingThreads.has(threadTs)) return;
    if (this.activeByThread.has(threadTs)) return;
    const queue = this.queues.get(threadTs);
    if (queue === undefined || queue.length === 0) return;
    const peek = queue[0]!;
    if (!allowNormalQueue && peek.mode !== 'steer') return;

    this.dispatchingThreads.add(threadTs);
    try {
      while (!this.activeByThread.has(threadTs)) {
        const currentQueue = this.queues.get(threadTs);
        if (currentQueue === undefined || currentQueue.length === 0) {
          this.queues.delete(threadTs);
          return;
        }
        const next = currentQueue[0]!;
        if (!allowNormalQueue && next.mode !== 'steer') return;
        currentQueue.shift();
        if (currentQueue.length === 0) this.queues.delete(threadTs);
        await this.startThreadTask(threadTs, next.target, next.attachmentIds, next.triggerMessageTs);
        // If startThreadTask succeeded, activeByThread now holds the new task and we stop.
        // If it failed, loop continues to next queued item (if allowed).
      }
    } finally {
      this.dispatchingThreads.delete(threadTs);
    }
  }

  async handleMessage(message: SlackMessage): Promise<void> {
    const slackStatus = this.deps.slack.status();
    if (!slackStatus.configured || slackStatus.sendOnly === true || !this.deps.slack.isOwner(message)) return;
    if (message.id === '' || this.seen.has(message.id)) return;
    // Never steal replies belonging to a running workflow thread.
    if (this.deps.isWorkflowThread?.(message.threadId) === true) return;

    this.seen.add(message.id);
    if (this.seen.size > 500) {
      const first = this.seen.values().next().value;
      if (first !== undefined) this.seen.delete(first);
    }
    if (message.id > this.state.lastSeenTs) {
      this.state.lastSeenTs = message.id;
      this.persist();
    }

    const threadTs = message.threadId;
    let cleaned = stripLeadingMentions(message.text);
    const files = message.files ?? [];
    if (cleaned === '' && files.length === 0) return;

    const sandboxAgents = this.deps.agents.list();
    const clis = this.deps.listClis?.() ?? [];

    if (files.length === 0 && /^\/?(?:(?:list\s+)?agents|help|commands|\?)$/i.test(cleaned)) {
      const agentLines = sandboxAgents.map((a) => `• *@${a.name}*${a.description !== '' ? ` — ${a.description}` : ''}`);
      const cliLines = clis.filter((c) => c.available).map((c) => `• *@${c.id}* (${c.name})`);
      const cloudHosts = this.deps.cloud?.listHosts() ?? [];
      const cloudLines = cloudHosts.map((h) => `• *${h.name}*${h.url ? ` (${h.url})` : ''}`);
      const wfEntries = this.deps.workflows?.list() ?? [];
      const wfLines = wfEntries.map((w) => `• *${w.name}* (${w.kind})`);
      const sampleAgent = sandboxAgents[0]?.name ?? 'Sandbox Tester';
      const sampleHost = cloudHosts[0]?.name ?? 'GCP1';
      const sampleFlow = wfEntries[0]?.name ?? 'Daily Release';
      const body = [
        'Available Conductor agents (address with `@AgentName your message` or `AgentName: your message`):',
        ...(agentLines.length > 0 ? agentLines : ['• (No custom agents created yet)']),
        ...(cliLines.length > 0 ? ['', 'Direct CLIs:', ...cliLines] : []),
        ...(cloudLines.length > 0 ? ['', 'Cloud hosts:', ...cloudLines] : []),
        ...(wfLines.length > 0 ? ['', 'Flows & workflows:', ...wfLines] : []),
        '',
        '*Commands* (prefix `/` commands with `@Conductor` in Slack so Slack does not intercept them):',
        '• `/help` — show all agents, commands, and examples',
        '• `/delegate [host|off]` — run this Slack thread on a Cloud host (or switch back to local)',
        '• `/model [model [effort]|auto]` — inspect or choose the model & reasoning effort for this thread',
        '• `/steer <message>` — interrupt the active run in this thread and run this next',
        '• `/queue [clear]` — view or clear messages queued behind the active run (messages sent while busy queue automatically)',
        '• `workflows` / `run <name>[: <input>]` — list or trigger flows & workflows',
        '',
        '*Examples:*',
        `• Start an agent thread: \`${sampleAgent}: check the latest build\``,
        `• Delegate a thread to Cloud: \`@Conductor /delegate ${sampleHost}: ${sampleAgent}: run smoke tests\``,
        '• Return a thread to local: `@Conductor /delegate off`',
        '• Inspect / set thread model: `@Conductor /model` or `@Conductor /model opus high`',
        '• Redirect an active run: `@Conductor /steer focus on the auth tests instead`',
        '• Check / clear thread queue: `@Conductor /queue` or `@Conductor /queue clear`',
        '• Trigger a flow/workflow: `run ' + sampleFlow + ': include changelog`',
        '• Reply to an agent notification or question: just reply inside its Slack thread (for multiple-choice questions, reply with the option number like `1` or your own text)',
        '',
        'Reply inside the same Slack thread to continue the conversation with full context.',
      ].join('\n');
      await this.deps.slack.send(body, undefined, { threadTs }).catch(() => undefined);
      return;
    }

    let mode: 'queue' | 'steer' = 'queue';

    // 1. `/delegate` — per-thread Cloud delegation
    if (cleaned !== '') {
      const delegateCmd = parseSlackDelegateCommand(cleaned);
      if (delegateCmd !== null) {
        const inlinePrompt = await this.handleDelegateCommand(delegateCmd, threadTs, sandboxAgents, clis);
        if (inlinePrompt === undefined) return;
        cleaned = inlinePrompt;
      }
    }

    // 2. `/model` — per-thread model & effort selection
    if (cleaned !== '') {
      const modelCmd = parseSlackModelCommand(cleaned);
      if (modelCmd !== null) {
        const inlinePrompt = await this.handleModelCommand(modelCmd, threadTs, sandboxAgents, clis);
        if (inlinePrompt === undefined) return;
        cleaned = inlinePrompt;
      }
    }

    // 3. `/queue` — inspect, clear, or explicitly enqueue
    if (cleaned !== '') {
      const queueCmd = parseSlackQueueCommand(cleaned);
      if (queueCmd !== null) {
        const inlinePrompt = await this.handleQueueCommand(queueCmd, threadTs);
        if (inlinePrompt === undefined) return;
        cleaned = inlinePrompt;
      }
    }

    // 4. `/steer` — interrupt active run and run next
    if (cleaned !== '') {
      const steerCmd = parseSlackSteerCommand(cleaned);
      if (steerCmd !== null) {
        if (steerCmd.prompt === '' && files.length === 0) {
          await this.deps.slack.send('Usage: `/steer <your new instruction>` — interrupts the active run in this thread and runs your message next.', undefined, { threadTs }).catch(() => undefined);
          return;
        }
        mode = 'steer';
        cleaned = steerCmd.prompt;
      }
    }

    // 4.5. If an agent is waiting for an answer to a question in this thread, deliver this reply as the answer.
    const pendingQuestion = this.pendingQuestionsByThread.get(threadTs);
    if (mode !== 'steer' && pendingQuestion !== undefined && cleaned !== '') {
      const answers = parseSlackQuestionAnswer(cleaned, pendingQuestion.request.questions);
      this.pendingQuestionsByThread.delete(threadTs);
      this.questionThreadsById.delete(pendingQuestion.request.id);
      const answered = this.deps.questions?.answer(pendingQuestion.request.id, answers) ?? false;
      if (answered) {
        const chosen = pendingQuestion.request.questions.map((q) => {
          const vals = answers[q.id] ?? [];
          const labels = vals.map((v) => q.options?.find((o) => o.id === v)?.label ?? v);
          return labels.join(', ');
        }).filter(Boolean).join(' · ');
        const suffix = chosen !== '' ? ` (${chosen})` : '';
        await this.deps.slack.send(`Answered *${pendingQuestion.agentName}*${suffix} — resuming…`, undefined, { threadTs }).catch(() => undefined);
        return;
      }
    }

    // 5. Slack workflow / flow trigger commands (`workflows`, `flows`, `run <name>`, `flow <name>: <input>`, `workflow <name>`)
    if (mode !== 'steer' && this.deps.workflows !== undefined && cleaned !== '') {
      const wfCmd = parseSlackWorkflowCommand(cleaned);
      if (wfCmd !== null) {
        const entries = this.deps.workflows.list();
        if (wfCmd.action === 'list') {
          const lines = entries.map((w) => `• *${w.name}* (${w.kind})${w.description ? ` — ${w.description}` : ''}`);
          const body = lines.length > 0
            ? `Available flows & workflows (trigger with \`run <name>\` or \`run <name>: <input>\`):\n${lines.join('\n')}`
            : 'No flows or workflows are configured yet. Create one in Conductor under Agents → Flows or Workflows.';
          await this.deps.slack.send(body, undefined, { threadTs }).catch(() => undefined);
          return;
        }
        const queryKey = normalize(wfCmd.name);
        const pool = wfCmd.preferredKind !== undefined
          ? entries.filter((e) => e.kind === wfCmd.preferredKind)
          : entries;
        const candidates = pool.length > 0 ? pool : entries;
        const matched = candidates.find((e) => normalize(e.name) === queryKey || e.id === wfCmd.name)
          ?? candidates.find((e) => normalize(e.name).startsWith(queryKey) && queryKey.length >= 2)
          ?? candidates.find((e) => normalize(e.name).includes(queryKey) && queryKey.length >= 3);
        if (matched === undefined) {
          const available = entries.map((w) => `• *${w.name}* (${w.kind})`).join('\n');
          const msg = available !== ''
            ? `No flow or workflow matched *${wfCmd.name}*.\nAvailable:\n${available}`
            : `No flow or workflow matched *${wfCmd.name}* (none are configured yet).`;
          await this.deps.slack.send(msg, undefined, { threadTs }).catch(() => undefined);
          return;
        }
        try {
          const started = await this.deps.workflows.trigger(matched, wfCmd.input);
          const where = started.host !== undefined ? ` on *Cloud · ${started.host}*` : '';
          await this.deps.slack.send(
            `Started ${matched.kind} *${matched.name}*${where} (run \`${started.runId.slice(0, 8)}\` · ${started.status}).`,
            undefined,
            { threadTs },
          ).catch(() => undefined);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          await this.deps.slack.send(`Could not start ${matched.kind} *${matched.name}*: ${reason}`, undefined, { threadTs }).catch(() => undefined);
        }
        return;
      }
    }

    let existing = this.state.threads[threadTs];
    if (existing === undefined && this.deps.resolveNotificationThread !== undefined) {
      const notif = this.deps.resolveNotificationThread(threadTs);
      if (notif !== undefined) {
        this.registerNotificationThread({ threadTs, ...notif });
        existing = this.state.threads[threadTs];
      }
    }
    const target = resolveSlackAgentTarget(
      cleaned || 'Review the attached files.',
      sandboxAgents,
      clis,
      existing !== undefined ? { kind: existing.agentKind, id: existing.agentId, name: existing.agentName } : undefined,
    );
    if (target === null) {
      await this.deps.slack.send('No agents are available yet. Create an agent or sign in to a CLI in Conductor first.', undefined, { threadTs }).catch(() => undefined);
      return;
    }
    const useCloud = existing?.cloudHostId !== undefined && this.deps.cloud !== undefined;
    if (!useCloud && this.createTask === undefined) return;

    const { attachmentIds, hadError } = await this.ingestSlackAttachments(message, threadTs);
    if (hadError && cleaned === '' && attachmentIds.length === 0) return;

    // If a task is already active in this Slack thread, queue by default or interrupt on `/steer`.
    const active = this.activeByThread.get(threadTs);
    if (active !== undefined) {
      const pos = this.enqueueItem(threadTs, {
        mode,
        target,
        attachmentIds,
        triggerMessageTs: message.id,
        createdAt: new Date().toISOString(),
      });
      if (mode === 'queue') {
        await this.deps.slack.send(
          `Queued for *${target.name}* (#${pos} in queue). Send \`/steer <message>\` to interrupt the current run.`,
          undefined,
          { threadTs },
        ).catch(() => undefined);
        return;
      }
      // `/steer`: interrupt the active run and dispatch this message next.
      active.steering = true;
      await this.deps.slack.send(
        `Steering *${target.name}* — interrupting current run and starting this next…`,
        undefined,
        { threadTs },
      ).catch(() => undefined);
      const interruptedTaskId = active.taskId;
      try {
        await this.deps.cancelTask?.(interruptedTaskId);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await this.deps.slack.send(`Could not interrupt active run cleanly (${reason}); queued next.`, undefined, { threadTs }).catch(() => undefined);
      }
      // If `cancelTask` did not synchronously trigger `taskSettled`, release the slot and dispatch now.
      if (this.activeByThread.get(threadTs)?.taskId === interruptedTaskId) {
        const old = this.pending.get(interruptedTaskId);
        if (old !== undefined) {
          this.clearTaskTimers(old);
          if (old.triggerMessageTs !== undefined) {
            void this.deps.slack.removeReaction?.(old.triggerMessageTs, LOADING_REACTION).catch(() => undefined);
          }
        }
        this.pending.delete(interruptedTaskId);
        this.activeByThread.delete(threadTs);
        await this.dispatchNext(threadTs, true);
      }
      return;
    }

    await this.startThreadTask(threadTs, target, attachmentIds, message.id);
  }

  /** When a Slack-initiated task finishes, post (or finalize in-place) the agent's reply in the same Slack thread and dispatch any queued follow-up. */
  async taskSettled(task: Pick<Task, 'id' | 'state'>): Promise<void> {
    if (!SETTLED.has(task.state)) return;
    const item = this.pending.get(task.id);
    if (item === undefined) return;
    this.clearTaskTimers(item);
    this.pending.delete(task.id);
    if (item.triggerMessageTs !== undefined) {
      void this.deps.slack.removeReaction?.(item.triggerMessageTs, LOADING_REACTION).catch(() => undefined);
    }

    const active = this.activeByThread.get(item.slackThreadTs);
    const wasSteering = active?.taskId === task.id && active.steering;
    if (active?.taskId === task.id) {
      this.activeByThread.delete(item.slackThreadTs);
    }

    if (task.state === 'CANCELLED' && wasSteering) {
      // Replace the loading message so it does not stay stuck spinning, then dispatch the steered turn.
      if (!item.delegatedSlack && item.statusMessageTs !== undefined && typeof this.deps.slack.update === 'function') {
        await this.deps.slack.update(item.statusMessageTs, `↪️ Interrupted *${item.agentName}* — steering to new instruction.`).catch(() => undefined);
      }
      await this.dispatchNext(item.slackThreadTs, true);
      return;
    }

    if (item.delegatedSlack === true) {
      // Cloud host already streamed and finalized this task's Slack reply directly.
      if (task.state === 'COMPLETED' || (task.state !== 'BLOCKED' && task.state !== 'RECOVERABLE_INTERRUPTION')) {
        await this.dispatchNext(item.slackThreadTs, task.state !== 'CANCELLED');
      }
      return;
    }

    if (task.state !== 'COMPLETED') {
      const statusText = `*${item.agentName}* ended with status: ${task.state.toLowerCase().replace(/_/g, ' ')}.`;
      if (item.statusMessageTs !== undefined && typeof this.deps.slack.update === 'function') {
        await this.deps.slack.update(item.statusMessageTs, statusText).catch(() => undefined);
      } else {
        await this.deps.slack.send(statusText, undefined, { threadTs: item.slackThreadTs }).catch(() => undefined);
      }
      if (task.state !== 'BLOCKED' && task.state !== 'RECOVERABLE_INTERRUPTION') {
        await this.dispatchNext(item.slackThreadTs, task.state !== 'CANCELLED');
      }
      return;
    }

    const { text, files = [] } = this.readReply?.(task.id) ?? { text: '' };
    const body = `**${escapeMarkdown(item.agentName)}:**\n\n${text || (files.length > 0 ? 'Files from this reply:' : '(No written response.)')}`;
    if (item.statusMessageTs !== undefined && typeof this.deps.slack.updateReply === 'function') {
      try {
        await this.deps.slack.updateReply(item.statusMessageTs, body, { threadTs: item.slackThreadTs, files });
      } catch {
        await this.deps.slack.sendReply(body, undefined, { threadTs: item.slackThreadTs, files });
      }
    } else {
      await this.deps.slack.sendReply(body, undefined, { threadTs: item.slackThreadTs, files });
    }
    await this.dispatchNext(item.slackThreadTs, true);
  }
}
