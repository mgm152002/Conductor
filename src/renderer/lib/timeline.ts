import type { Task, TaskEvent } from '@shared/domain';
import type { TaskDetails } from '@shared/task-view';
import type { AttachmentRef } from '@shared/attachments';
import type { ChatActivity, ChatMessage } from '@shared/chat-contract';
import { normalizeAgentTasks, type AgentTaskItem } from '@shared/agent-tasks';

// Turns a task's persisted events into a chat timeline:
// the user's message, collapsible groups of agent work (commands, file edits,
// reasoning, lifecycle), the agent's prose replies, and errors.
//
// Agent stdout arrives one line per stream event. Codex emits JSONL
// (`codex exec --json`): agent_message items become replies and
// command/file/reasoning items become work entries. Any other line (e.g.
// Claude Code's text output) is treated as reply prose.

export type WorkTone = 'neutral' | 'success' | 'error' | 'running';

import {screenshotRefs} from '@shared/screenshots';
export interface WorkEntry {
  screenshots?:string[];
  imagePath?:string;
  id: string;
  icon: 'terminal' | 'file' | 'thinking' | 'tool' | 'search' | 'read' | 'plan' | 'state' | 'artifact' | 'approval';
  label: string;
  detail?: string;
  tone: WorkTone;
  at: string;
  /** Stable id used to merge a start event with its later completion. */
  key?: string;
  /** Agent or step that produced this activity. */
  source?: string;
  /** Diagnostic notices (config warnings) never summarize a work group. */
  notice?: boolean;
}

export type TimelineItem =
  | { kind: 'user'; id: string; text: string; criteria: string[]; attachments: readonly AttachmentRef[]; at: string }
  | { kind: 'work'; id: string; entries: WorkEntry[] }
  | { kind: 'assistant'; id: string; text: string; at: string }
  | { kind: 'notice'; id: string; text: string; at: string }
  | { kind: 'error'; id: string; text: string; at: string; stale?: boolean }
  | { kind: 'diagnostics'; id: string; text: string; at: string }
  | { kind: 'handoff'; id: string; fromAgent?: string; fromModel?: string; toAgentId: string; toAgent: string; toModel?: string; reason?: string; at: string }
  | { kind: 'delegation'; id: string; delegationId: string; childTaskId: string; childThreadKey: string; title: string; role: string; agentId?: string; agentName?: string; model?: string; isolation: string; mode: string; at: string }
  | { kind: 'tasks'; id: string; key: string; source?: string; tasks: AgentTaskItem[]; at: string };

type Json = Record<string, unknown>;

function obj(value: unknown): Json | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** A log event that announces Conductor switching this step to another agent. */
export function isAgentFallbackEvent(event: TaskEvent): boolean {
  return event.kind === 'log' && obj(event.payload)?.['agentFallback'] === true;
}

/** A log event that announces a retry on the same agent with its fallback model. */
export function isModelFallbackEvent(event: TaskEvent): boolean {
  return event.kind === 'log' && obj(event.payload)?.['modelFallback'] === true;
}

/** One agent or model switch Conductor made while running a plan step. */
export interface StepFallback {
  id: string;
  /** `agent`: another CLI took over; `model`: same CLI retried on its fallback model. */
  kind: 'agent' | 'model';
  fromAgentId?: string;
  fromAgent?: string;
  fromModel?: string;
  toAgentId: string;
  toAgent: string;
  toModel?: string;
  reason?: string;
  at: string;
}

/** Every fallback recorded for one step, oldest first. */
export function stepFallbacks(events: readonly TaskEvent[], stepId: string): StepFallback[] {
  const out: StepFallback[] = [];
  for (const event of events) {
    if (event.stepId !== stepId || !(isAgentFallbackEvent(event) || isModelFallbackEvent(event))) continue;
    const handoff = obj(obj(event.payload)?.['handoff']);
    const toAgentId = str(handoff?.['toAgentId']);
    const toAgent = str(handoff?.['toAgent']);
    if (handoff === null || toAgentId === undefined || toAgent === undefined) continue;
    const pick = (key: string): Record<string, string> => {
      const value = str(handoff[key]);
      return value !== undefined ? { [key]: value } : {};
    };
    out.push({
      id: event.id, kind: isAgentFallbackEvent(event) ? 'agent' : 'model', toAgentId, toAgent, at: event.createdAt,
      ...pick('fromAgentId'), ...pick('fromAgent'), ...pick('fromModel'), ...pick('toModel'), ...pick('reason'),
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** The CLI/model one Work turn ran with (single-step turns only), for between-turn handoffs. */
export interface TurnRun { agentId: string; model?: string }

export function turnRun(details: TaskDetails | null): TurnRun | undefined {
  if (details === null || details.steps.length !== 1) return undefined;
  const step = details.steps[0]!;
  if (step.assignedAdapterId === undefined) return undefined;
  return {
    agentId: step.assignedAdapterId,
    ...(step.run?.model !== undefined ? { model: step.run.model } : {}),
  };
}

/**
 * The handoff divider between two Work turns when the replying CLI or model
 * changed — the same derivation chat threads use between replies. Returns
 * null when nothing changed, or when this turn already shows an inline
 * handoff for a switch that happened while it ran.
 */
export function betweenTurnHandoff(
  id: string,
  previous: TurnRun | undefined,
  current: TurnRun | undefined,
  agentName: (agentId: string) => string,
  currentItems: readonly TimelineItem[],
  at: string,
): TimelineItem | null {
  if (previous === undefined || current === undefined) return null;
  const changed = previous.agentId !== current.agentId
    || (previous.model !== undefined && current.model !== undefined && previous.model !== current.model);
  if (!changed) return null;
  if (currentItems.some((item) => item.kind === 'handoff')) return null;
  return {
    kind: 'handoff', id, toAgentId: current.agentId, toAgent: agentName(current.agentId), at,
    fromAgent: agentName(previous.agentId),
    ...(previous.model !== undefined ? { fromModel: previous.model } : {}),
    ...(current.model !== undefined ? { toModel: current.model } : {}),
    reason: 'You switched CLI or model',
  };
}

export interface FormattedWorkLabel {
  /** Leading action verb rendered in muted text (and shimmered while running), e.g. "Running". */
  verb?: string;
  /** Primary target/subject rendered in brighter bold text, e.g. "find" or "ChatView.tsx". */
  subject: string;
}

const WORK_VERBS: ReadonlyArray<{ match: RegExp; running: string; done: string }> = [
  { match: /^(?:run|ran|running)\s+(.+)$/i, running: 'Running', done: 'Ran' },
  { match: /^(?:read|reading)\s+(.+)$/i, running: 'Reading', done: 'Read' },
  { match: /^(?:search|searched|searching)\s+(.+)$/i, running: 'Searching', done: 'Searched' },
  { match: /^(?:edit|edited|editing)\s+(.+)$/i, running: 'Editing', done: 'Edited' },
  { match: /^(?:write|wrote|writing)\s+(.+)$/i, running: 'Writing', done: 'Wrote' },
  { match: /^(?:view|viewed|viewing)\s+(.+)$/i, running: 'Viewing', done: 'Viewed' },
  { match: /^(?:fetch|fetched|fetching)\s+(.+)$/i, running: 'Fetching', done: 'Fetched' },
  { match: /^(?:call|called|calling)\s+(.+)$/i, running: 'Calling', done: 'Called' },
  { match: /^(?:delete|deleted|deleting)\s+(.+)$/i, running: 'Deleting', done: 'Deleted' },
  { match: /^(?:move|moved|moving)\s+(.+)$/i, running: 'Moving', done: 'Moved' },
  { match: /^(?:create|created|creating)\s+(.+)$/i, running: 'Creating', done: 'Created' },
  { match: /^(?:update|updated|updating)\s+(.+)$/i, running: 'Updating', done: 'Updated' },
  { match: /^(?:list|listed|listing)\s+(.+)$/i, running: 'Listing', done: 'Listed' },
  { match: /^(?:open|opened|opening)\s+(.+)$/i, running: 'Opening', done: 'Opened' },
  { match: /^(?:check|checked|checking)\s+(.+)$/i, running: 'Checking', done: 'Checked' },
  { match: /^(?:find|found|finding)\s+(.+)$/i, running: 'Finding', done: 'Found' },
  { match: /^(?:install|installed|installing)\s+(.+)$/i, running: 'Installing', done: 'Installed' },
  { match: /^(?:start|started|starting)\s+(.+)$/i, running: 'Starting', done: 'Started' },
  { match: /^(?:build|built|building)\s+(.+)$/i, running: 'Building', done: 'Built' },
  { match: /^(?:test|tested|testing)\s+(.+)$/i, running: 'Testing', done: 'Tested' },
  { match: /^(?:wait|waited|waiting)\s+(.+)$/i, running: 'Waiting', done: 'Waited' },
];

/**
 * Splits a tool-call label into a muted action verb and a bold subject
 * (e.g. "Run find" while running -> verb "Running", subject "find").
 * Thinking/reasoning entries stay whole muted prose.
 */
export function formatWorkLabel(entry: Pick<WorkEntry, 'icon' | 'label' | 'tone'>): FormattedWorkLabel {
  const label = entry.label.trim();
  if (entry.icon === 'thinking' || label === '') return { subject: label };
  const running = entry.tone === 'running';
  for (const rule of WORK_VERBS) {
    const m = rule.match.exec(label);
    if (m !== null && m[1] !== undefined && m[1].trim() !== '') {
      return { verb: running ? rule.running : rule.done, subject: m[1].trim() };
    }
  }
  if (entry.icon === 'terminal') {
    return { verb: running ? 'Running' : 'Ran', subject: label };
  }
  if (running && entry.icon === 'tool') {
    return { verb: 'Running', subject: label };
  }
  return { subject: label };
}

/** A compact one-line label for reasoning and other free-form activity. */
function firstLine(text: string, limit = 120): string {
  const line = text.trim().split('\n').find((entry) => entry.trim() !== '') ?? '';
  const clean = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/** Map adapter activity kinds to the lucide-style icon shown in the work log. */
function iconForLogKind(kind: string | undefined): WorkEntry['icon'] {
  switch (kind) {
    case 'execute': case 'command': case 'run': case 'bash': case 'shell': return 'terminal';
    case 'edit': case 'write': case 'file_change': case 'delete': case 'move': return 'file';
    case 'search': case 'grep': case 'glob': case 'find': case 'fetch': return 'search';
    case 'read': case 'open': return 'read';
    case 'reasoning': case 'thought': case 'thinking': case 'think': return 'thinking';
    case 'plan': case 'todo': return 'plan';
    case 'approval': return 'approval';
    default: return 'tool';
  }
}

function toneForStatus(status: string | undefined): WorkTone {
  if (status === 'failed' || status === 'error') return 'error';
  if (status === 'running' || status === 'in_progress' || status === 'pending') return 'running';
  if (status === 'completed' || status === 'success' || status === 'succeeded') return 'success';
  return 'neutral';
}

/** Builds timeline items from task details. Pure; safe to unit test. */
export function buildTimeline(task: Task, details: TaskDetails | null): TimelineItem[] {
  const items: TimelineItem[] = [{
    kind: 'user',
    id: `user:${task.id}`,
    text: task.objective,
    criteria: task.acceptanceCriteria,
    attachments: details?.attachments ?? [],
    at: task.createdAt,
  }];
  if (details === null) return items;

  let work: WorkEntry[] = [];
  let workIndex = 0;
  let prose: { lines: string[]; at: string; id: string } | null = null;
  // Live reply snapshots (ACP/Codex deltas) update one assistant item in
  // place; the final full reply dedupes against it instead of repeating.
  // Agents speak in segments — prose, then tools, then more prose — so each
  // segment gets its own item at its chronological position. A segment is
  // sealed when work intervenes; the next snapshot then opens a new item
  // instead of rewriting (and relocating) the earlier segment's text.
  type ReplySnapshot = { kind: 'assistant'; id: string; text: string; at: string };
  const replySnapshots: ReplySnapshot[] = [];
  const segmentsByKey = new Map<string, number>();
  let liveReply: { key: string; snapshot: ReplySnapshot } | null = null;
  // The assistant item a completed reply just sealed. Codex sends one last
  // snapshot of the same message after its completed item; that snapshot
  // folds into this item instead of opening a duplicate.
  let sealedReply: { kind: 'assistant'; text: string } | null = null;
  // Work entries (reasoning/tool rows) whose segment ended when other work
  // intervened. ACP reuses one key across segments, so a sealed entry must
  // not absorb the next segment's text.
  const sealedEntries = new Set<WorkEntry>();
  const diagnostics = new Map<string, { lines: string[]; at: string }>();
  // Codex reports an item twice (started, completed); later reports update the same entry.
  const byItemId = new Map<string, WorkEntry>();
  // ACP/Claude activities carry a tool-call key, so start/completion stay one row.
  const byKey = new Map<string, WorkEntry>();
  // Agent-created checklists (update_steps, TodoWrite, TaskCreate/Update, ACP plan, Codex todo_list)
  // update one card in place per key so progress reads live without repeating the list.
  const tasksByKey = new Map<string, Extract<TimelineItem, { kind: 'tasks' }>>();

  const upsertTasks = (key: string, tasks: AgentTaskItem[], at: string, source?: string): void => {
    if (tasks.length === 0) return;
    const existing = tasksByKey.get(key);
    if (existing !== undefined) {
      existing.tasks = tasks;
      existing.at = at;
      if (source !== undefined) existing.source = source;
      return;
    }
    flushProse();
    flushWork();
    liveReply = null;
    sealedReply = null;
    const item: Extract<TimelineItem, { kind: 'tasks' }> = {
      kind: 'tasks',
      id: `tasks:${task.id}:${key}`,
      key,
      ...(source !== undefined ? { source } : {}),
      tasks,
      at,
    };
    tasksByKey.set(key, item);
    items.push(item);
  };

  const flushWork = (): void => {
    if (work.length === 0) return;
    items.push({ kind: 'work', id: `work:${workIndex++}:${work[0]!.id}`, entries: work });
    work = [];
  };
  /** Fold a completed reply into a streamed snapshot when they overlap. */
  const overlaps = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);
  const absorbReply = (text: string): ReplySnapshot | undefined => {
    if (text === '') return undefined;
    for (const snapshot of replySnapshots) {
      if (overlaps(text, snapshot.text)) {
        if (text.length > snapshot.text.length) snapshot.text = text;
        return snapshot;
      }
    }
    return undefined;
  };
  const flushProse = (): void => {
    if (prose === null) return;
    const text = prose.lines.join('\n').trim();
    if (text !== '' && absorbReply(text) === undefined) items.push({ kind: 'assistant', id: prose.id, text, at: prose.at });
    prose = null;
  };
  const addWork = (entry: WorkEntry): void => {
    flushProse();
    // Work intervening ends the current prose/reasoning segment: later text
    // opens a fresh item below this work instead of rewriting an item above.
    liveReply = null;
    sealedReply = null;
    for (const prior of byKey.values()) if (prior !== entry) sealedEntries.add(prior);
    for (const prior of byItemId.values()) if (prior !== entry) sealedEntries.add(prior);
    work.push(entry);
  };
  const addNotice = (id: string, text: string, at: string): void => {
    flushProse();
    flushWork();
    items.push({ kind: 'notice', id, text, at });
  };
  const addHandoff = (id: string, handoff: Json, at: string): void => {
    const toAgentId = str(handoff['toAgentId']);
    const toAgent = str(handoff['toAgent']);
    if (toAgentId === undefined || toAgent === undefined) return;
    flushProse();
    flushWork();
    const fromAgent = str(handoff['fromAgent']);
    const fromModel = str(handoff['fromModel']);
    const toModel = str(handoff['toModel']);
    const reason = str(handoff['reason']);
    items.push({
      kind: 'handoff', id, toAgentId, toAgent, at,
      ...(fromAgent !== undefined ? { fromAgent } : {}),
      ...(fromModel !== undefined ? { fromModel } : {}),
      ...(toModel !== undefined ? { toModel } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
  };
  const addReply = (id: string, text: string, at: string): void => {
    flushProse();
    flushWork();
    liveReply = null; // a completed reply seals its streamed segment
    const trimmed = text.trim();
    if (trimmed === '') return;
    const absorbed = absorbReply(trimmed);
    if (absorbed !== undefined) { sealedReply = absorbed; return; }
    const item = { kind: 'assistant' as const, id, text: trimmed, at };
    items.push(item);
    sealedReply = item;
  };
  const addError = (id: string, text: string, at: string): void => {
    flushProse();
    flushWork();
    items.push({ kind: 'error', id, text, at });
  };

  /**
   * One log-shaped payload: tool calls, reasoning, plan and reply snapshots.
   * Direct `log` task events carry these fields at the top level; adapters
   * also emit them as `stream` events with the same fields under `data`, so
   * both shapes funnel through here — otherwise Work mode drops every tool
   * call the CLI reports and the thread only ever shows "Working".
   */
  const handleLogPayload = (event: TaskEvent, logPayload: Json): void => {
    if (logPayload['steer'] === true) {
      // A message the user steered into the running turn: a user bubble at
      // its point in the conversation; the agent's next words follow it.
      const said = str(logPayload['text']);
      if (said === undefined || said.trim() === '') return;
      flushProse();
      flushWork();
      liveReply = null;
      sealedReply = null;
      for (const prior of byKey.values()) sealedEntries.add(prior);
      for (const prior of byItemId.values()) sealedEntries.add(prior);
      items.push({ kind: 'user', id: `steer:${event.id}`, text: said, criteria: [], attachments: [], at: event.createdAt });
      return;
    }
    const text = str(logPayload['message']) ?? str(logPayload['text']);
    if (isAgentFallbackEvent(event) || isModelFallbackEvent(event)) {
      // A CLI/model switch is shown as a handoff divider in the answer space,
      // like chat threads — not buried in the work log. Older events without
      // the structured switch keep the plain notice.
      const handoff = obj(logPayload['handoff']);
      if (handoff !== null) addHandoff(event.id, handoff, event.createdAt);
      else if (text !== undefined) addNotice(event.id, text, event.createdAt);
      return;
    }
    const detail = str(logPayload['detail']);
    const kind = str(logPayload['kind']);
    if (kind === 'plan' || kind === 'todo') {
      const tasks = normalizeAgentTasks(logPayload['tasks']);
      if (tasks.length > 0) {
        const key = str(logPayload['key']) ?? str(logPayload['toolCallId']) ?? 'tasks';
        upsertTasks(key, tasks, event.createdAt, str(logPayload['source']));
        return;
      }
    }
    if (kind === 'delegation') {
      const delegationId = str(logPayload['delegationId']);
      const childTaskId = str(logPayload['childTaskId']);
      const childThreadKey = str(logPayload['childThreadKey']);
      const title = str(logPayload['title']) ?? text ?? 'Subagent';
      if (delegationId !== undefined && childTaskId !== undefined && childThreadKey !== undefined) {
        flushProse();
        flushWork();
        const agentId = str(logPayload['agentId']);
        const agentName = str(logPayload['agentName']) ?? agentId;
        const model = str(logPayload['model']);
        items.push({
          kind: 'delegation',
          id: `delegation:${delegationId}`,
          delegationId,
          childTaskId,
          childThreadKey,
          title,
          role: str(logPayload['role']) ?? 'general',
          ...(agentId !== undefined ? { agentId } : {}),
          ...(agentName !== undefined ? { agentName } : {}),
          ...(model !== undefined ? { model } : {}),
          isolation: str(logPayload['isolation']) ?? 'shared',
          mode: str(logPayload['mode']) ?? 'async',
          at: event.createdAt,
        });
        return;
      }
    }
    if (kind === 'reply' && text !== undefined && text.trim() !== '') {
      // Streamed reply snapshot: update the current segment's assistant
      // item in place. A snapshot that does not continue the live segment
      // (new item key, work intervened, or the agent restarted its text)
      // opens a new segment at the current position.
      flushWork();
      const trimmed = text.trim();
      const key = str(logPayload['key']) ?? str(logPayload['toolCallId']) ?? 'reply';
      const continues = liveReply !== null && liveReply.key === key
        && (trimmed.startsWith(liveReply.snapshot.text) || liveReply.snapshot.text.startsWith(trimmed));
      if (liveReply !== null && continues) {
        liveReply.snapshot.text = trimmed;
      } else if (sealedReply !== null && overlaps(trimmed, sealedReply.text)) {
        // A late snapshot of a reply that already completed.
        if (trimmed.length > sealedReply.text.length) sealedReply.text = trimmed;
      } else {
        sealedReply = null;
        // The rolling event window drops old snapshots as the reply grows.
        // Keying by the first retained event would remount the message and
        // restart its text reveal on every update. ACP can reuse a key after
        // a tool call, so distinguish separate segments of the same stream.
        const segment = segmentsByKey.get(key) ?? 0;
        segmentsByKey.set(key, segment + 1);
        const snapshot: ReplySnapshot = { kind: 'assistant', id: `reply-live:${task.id}:${key}:${segment}`, text: trimmed, at: event.createdAt };
        items.push(snapshot);
        replySnapshots.push(snapshot);
        liveReply = { key, snapshot };
      }
      return;
    }
    const key = str(logPayload['key']) ?? str(logPayload['toolCallId']);
    const status = str(logPayload['status']);
    const source = str(logPayload['source']);
    const tone = toneForStatus(status);
    let existing = key !== undefined ? byKey.get(key) : undefined;
    const settlesWork = existing?.tone === 'running' && existing.icon !== 'thinking'
      && (tone === 'success' || tone === 'error');
    // ACP reuses its reasoning key after resetting the buffer. Split fresh
    // text into a new segment, but let a tool's outcome settle its original row.
    if (existing !== undefined && text !== undefined && sealedEntries.has(existing) && !settlesWork) {
      const prior = existing.detail ?? existing.label;
      const trimmed = text.trim();
      if (!trimmed.startsWith(prior) && !prior.startsWith(trimmed)) {
        sealedEntries.delete(existing);
        byKey.delete(key!);
        existing = undefined;
      }
    }
    // Apply updates to the matching row even if it lives in an earlier group.
    if (existing !== undefined) {
      if (text !== undefined) existing.label = kind === 'reasoning' ? firstLine(text) : text.trim();
      Object.assign(existing,screenshotRefs(logPayload));
      if (detail !== undefined) existing.detail = detail;
      if (kind !== undefined) existing.icon = iconForLogKind(kind);
      if (source !== undefined) existing.source = source;
      if (status !== undefined) existing.tone = tone;
      return;
    }
    if (text === undefined && detail === undefined) return;
    const label = kind === 'reasoning' ? firstLine(text ?? detail ?? 'Thinking') : (text ?? detail ?? 'Activity').trim();
    if (label === '') return;
    const entry: WorkEntry = {
      id: key !== undefined ? `log:${key}:${event.id}` : event.id,
      ...screenshotRefs(logPayload),
      icon: iconForLogKind(kind),
      label,
      ...(detail !== undefined ? { detail } : kind === 'reasoning' && text !== undefined ? { detail: text } : {}),
      tone,
      at: event.createdAt,
      ...(key !== undefined ? { key } : {}),
      ...(source !== undefined ? { source } : {}),
    };
    if (key !== undefined) byKey.set(key, entry);
    addWork(entry);
  };

  for (const event of details.events) {
    const payload = obj(event.payload);
    if (event.kind === 'stream' && payload !== null) {
      const streamKind = str(payload['kind']);
      const data = str(payload['data']) ?? '';
      if (streamKind === 'heartbeat') continue;
      if (streamKind === 'stderr') {
        const key = event.stepId ?? 'task';
        const block = diagnostics.get(key) ?? { lines: [], at: event.createdAt };
        block.lines.push(data);
        diagnostics.set(key, block);
        continue;
      }
      if (streamKind === 'artifact') continue; // surfaced via the artifact event
      if (streamKind === 'log') {
        // Tool calls, reasoning and reply snapshots from the CLI. Usage and
        // quota log objects carry no message/detail/key and are ignored by
        // the handler, matching the standalone Chat activity feed.
        const dataObj = obj(payload['data']);
        if (dataObj !== null) handleLogPayload(event, dataObj);
        else if (data !== '') handleLogPayload(event, { message: data });
        continue;
      }
      if (streamKind !== 'stdout') continue;
      handleStdoutLine(event, data);
      continue;
    }
    switch (event.kind) {
      case 'transition': {
        // Lifecycle phases (Loading context, Planning, Running, Verifying)
        // are not conversation content: the live status line already says
        // what the agent is doing, so they never become timeline rows.
        if (str(payload?.['reason']) === 'retry') {
          // Errors from earlier attempts are history, not the current problem.
          flushProse();
          flushWork();
          for (const item of items) if (item.kind === 'error') item.stale = true;
        }
        break;
      }
      case 'artifact':
        // Artifacts are handed back in the chat as document cards (Turn in
        // ChatView), not as work-log rows.
        break;
      case 'approval': {
        const summary = str(payload?.['summary']) ?? 'Approval requested';
        addWork({ id: event.id, icon: 'approval', label: summary, tone: 'neutral', at: event.createdAt });
        break;
      }
      case 'error': {
        const text = str(payload?.['error']) ?? str(payload?.['message']) ?? (typeof event.payload === 'string' ? event.payload : JSON.stringify(event.payload));
        addError(event.id, text, event.createdAt);
        break;
      }
      case 'log': {
        if (payload !== null) handleLogPayload(event, payload);
        else if (typeof event.payload === 'string') handleLogPayload(event, { message: event.payload });
        break;
      }
      default:
        break;
    }
  }
  flushProse();
  flushWork();
  // A finished task with no reply: the agent's stderr is the explanation, so
  // show it as the error instead of hiding it in diagnostics.
  const terminal = task.state === 'COMPLETED' || task.state === 'FAILED' || task.state === 'CANCELLED';
  const noReply = !items.some((item) => item.kind === 'assistant');
  for (const [key, block] of diagnostics) {
    const text = block.lines.join('\n').trim();
    if (text === '') continue;
    if (terminal && noReply) items.push({ kind: 'error', id: `diag-error:${key}`, text: `The agent finished without a reply. It reported:\n${text}`, at: block.at });
    else items.push({ kind: 'diagnostics', id: `diag:${key}`, text, at: block.at });
  }
  return items;

  function handleStdoutLine(event: TaskEvent, line: string): void {
    const trimmed = line.trim();
    let parsed: Json | null = null;
    if (trimmed.startsWith('{')) {
      try { parsed = obj(JSON.parse(trimmed)); } catch { parsed = null; }
    }
    if (parsed === null || str(parsed['type']) === undefined) {
      if (prose === null) {
        flushWork();
        prose = { lines: [], at: event.createdAt, id: `reply:${event.id}` };
      }
      prose.lines.push(line);
      return;
    }
    const type = str(parsed['type'])!;
    if (type === 'error' || type === 'turn.failed') {
      const error = obj(parsed['error']);
      addError(event.id, str(error?.['message']) ?? str(parsed['message']) ?? 'The agent reported an error', event.createdAt);
      return;
    }
    if (type === 'turn.completed') return; // token totals live in the turn's stats line
    if (!type.startsWith('item.')) return; // thread.started, turn.started, …
    const item = obj(parsed['item']);
    if (item === null) return;
    const itemType = str(item['type']);
    const itemId = str(item['id']) ?? event.id;
    const completed = type === 'item.completed';
    if (itemType === 'agent_message') {
      if (completed) addReply(`reply:${itemId}:${event.id}`, str(item['text']) ?? '', event.createdAt);
      return;
    }
    if (itemType === 'todo_list') {
      const tasks = normalizeAgentTasks(item['items']);
      if (tasks.length > 0) {
        upsertTasks(itemId, tasks, event.createdAt);
        return;
      }
    }
    const entry = workEntryFor(itemType, item, completed, event, itemId);
    if (entry === null) return;
    const existing = byItemId.get(itemId);
    if (existing !== undefined) {
      Object.assign(existing, entry, { id: existing.id });
      return;
    }
    byItemId.set(itemId, entry);
    addWork(entry);
  }
}

/** The latest thing an agent did (ignoring diagnostic notices). */
export function latestActivity(items: TimelineItem[]): WorkEntry | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.kind !== 'work') continue;
    const entries = item.entries.filter((entry) => entry.notice !== true);
    const latest = entries[entries.length - 1];
    if (latest !== undefined) return latest;
  }
  return undefined;
}

/** Whether the tail of the timeline already shows an actively running tool/thinking row. */
export function hasRunningWork(items: readonly TimelineItem[]): boolean {
  const last = items[items.length - 1];
  if (last === undefined || last.kind !== 'work') return false;
  for (let index = last.entries.length - 1; index >= 0; index -= 1) {
    const entry = last.entries[index]!;
    if (entry.notice === true) continue;
    return entry.tone === 'running';
  }
  return false;
}

/**
 * The most recent streamed activities in order, oldest first. Unlike
 * {@link latestActivity}, this keeps a short tail so the live feed can show
 * several CLI steps instead of collapsing the stream to one line.
 */
export function recentActivities(items: TimelineItem[], limit = 5): WorkEntry[] {
  if (limit <= 0) return [];
  const entries: WorkEntry[] = [];
  for (const item of items) {
    if (item.kind !== 'work') continue;
    for (const entry of item.entries) if (entry.notice !== true) entries.push(entry);
  }
  return entries.slice(-limit);
}

/**
 * Whether this reply already contains an inline handoff ending at the CLI and
 * model recorded on the reply itself. Older replies recorded a between-reply
 * switch both ways, so callers that also derive a divider from reply metadata
 * use this to avoid showing the same handoff twice.
 */
export function messageShowsCurrentHandoff(message: ChatMessage): boolean {
  if (message.agentId === undefined) return false;
  return (message.activity ?? []).some((entry) => {
    if (entry.kind !== 'handoff' || entry.handoff === undefined) return false;
    const { toAgentId, toModel } = entry.handoff;
    return toAgentId === message.agentId
      && (toModel === undefined || message.model === undefined || toModel === message.model);
  });
}

/**
 * Activity offsets are recorded as the reply streams, so they can fall in the
 * middle of a word, a link or a code fence. Splitting there cuts the markdown
 * in two ("[docs](https://git" … "hub.com)") and neither half renders. Snap
 * the split back to the start of the line it falls in (or, within one long
 * line, the previous whitespace), and out of any open code fence.
 */
export function safeSplitOffset(content: string, cursor: number, offset: number): number {
  if (offset >= content.length || offset <= cursor) return offset;
  // Between two tokens already (whitespace on either side of the split).
  const atBoundary = /\s/.test(content[offset - 1] ?? '') || /\s/.test(content[offset] ?? '');
  let split = offset;
  if (!atBoundary) {
    const head = content.slice(cursor, offset);
    const lineStart = head.lastIndexOf('\n');
    if (lineStart !== -1) split = cursor + lineStart + 1;
    else {
      const space = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\t'));
      // A single unbroken run of text cannot be split safely; keep it whole.
      split = space === -1 ? cursor : cursor + space + 1;
    }
  }
  // Do not leave a markdown link or inline code span open at the split.
  const before = content.slice(cursor, split);
  const openLink = before.lastIndexOf('[') > before.lastIndexOf(']') || before.lastIndexOf('](') > before.lastIndexOf(')');
  const ticks = (before.replace(/`{3,}/g, '').match(/`/g) ?? []).length;
  if (openLink || ticks % 2 === 1) {
    const paragraph = before.lastIndexOf('\n\n');
    split = paragraph === -1 ? cursor : cursor + paragraph + 2;
  }
  const fences = (content.slice(0, split).match(/^ {0,3}(```|~~~)/gm) ?? []).length;
  if (fences % 2 === 1) {
    const open = content.slice(0, split).search(/^ {0,3}(```|~~~)(?![\s\S]*^ {0,3}(```|~~~))/m);
    split = open === -1 ? cursor : Math.max(cursor, open);
  }
  return split;
}

/** Builds the same work-log presentation for a standalone Chat assistant reply. */
export function buildChatMessageTimeline(message: ChatMessage): TimelineItem[] {
  const items: TimelineItem[] = [];
  const activity = message.activity ?? [];
  const toEntry = (entry: ChatActivity): WorkEntry => ({
    id: entry.id,
    ...screenshotRefs(entry),
    ...(entry.imagePath?{imagePath:entry.imagePath}:{}),
    icon: iconForLogKind(entry.kind),
    label: entry.label,
    ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    tone: entry.status === 'completed' ? 'success' : entry.status === 'failed' ? 'error' : entry.status === 'running' ? 'running' : 'neutral',
    at: entry.createdAt,
    ...(entry.key !== undefined ? { key: entry.key } : {}),
    ...(entry.source !== undefined ? { source: entry.source } : {}),
  });
  const content = message.content;
  const toHandoff = (entry: ChatActivity): TimelineItem | null => entry.kind === 'handoff' && entry.handoff !== undefined
    ? {
      kind: 'handoff', id: entry.id, toAgentId: entry.handoff.toAgentId, toAgent: entry.handoff.toAgent, at: entry.createdAt,
      ...(entry.handoff.fromAgent !== undefined ? { fromAgent: entry.handoff.fromAgent } : {}),
      ...(entry.handoff.fromModel !== undefined ? { fromModel: entry.handoff.fromModel } : {}),
      ...(entry.handoff.toModel !== undefined ? { toModel: entry.handoff.toModel } : {}),
      ...(entry.handoff.reason !== undefined ? { reason: entry.handoff.reason } : {}),
    }
    : null;
  const toTasks = (entry: ChatActivity): TimelineItem | null => (entry.kind === 'plan' || entry.kind === 'todo') && entry.tasks !== undefined && entry.tasks.length > 0
    ? {
      kind: 'tasks',
      id: entry.id,
      key: entry.key ?? entry.id,
      ...(entry.source !== undefined ? { source: entry.source } : {}),
      tasks: entry.tasks,
      at: entry.createdAt,
    }
    : null;
  if (activity.some((entry) => entry.contentOffset !== undefined) && content.trim() !== '') {
    // Interleave: prose up to each activity's offset, then that work, in
    // the order the agent actually produced them. Consecutive activities
    // (no prose between) stay in one work group.
    let cursor = 0;
    let work: WorkEntry[] = [];
    let group = 0;
    const flushWork = (): void => {
      if (work.length === 0) return;
      items.push({ kind: 'work', id: `chat-work:${message.id}:${group++}`, entries: work });
      work = [];
    };
    for (const entry of activity) {
      const handoff = toHandoff(entry);
      if (handoff !== null) { flushWork(); items.push(handoff); continue; }
      const offset = safeSplitOffset(content, cursor, Math.min(Math.max(entry.contentOffset ?? cursor, cursor), content.length));
      const prose = content.slice(cursor, offset).trim();
      if (prose !== '') {
        flushWork();
        items.push({ kind: 'assistant', id: `${message.id}:seg:${items.length}`, text: prose, at: entry.createdAt });
        cursor = offset;
      }
      const tasksItem = toTasks(entry);
      if (tasksItem !== null) { flushWork(); items.push(tasksItem); continue; }
      work.push(toEntry(entry));
    }
    flushWork();
    const tail = content.slice(cursor).trim();
    if (tail !== '') items.push({ kind: 'assistant', id: message.id, text: tail, at: message.createdAt });
  } else {
    let work: WorkEntry[] = [];
    let group = 0;
    const flushWork = (): void => {
      if (work.length === 0) return;
      items.push({ kind: 'work', id: `chat-work:${message.id}:${group++}`, entries: work });
      work = [];
    };
    for (const entry of activity) {
      const handoff = toHandoff(entry);
      if (handoff !== null) { flushWork(); items.push(handoff); continue; }
      const tasksItem = toTasks(entry);
      if (tasksItem !== null) { flushWork(); items.push(tasksItem); continue; }
      work.push(toEntry(entry));
    }
    flushWork();
    if (content.trim() !== '') items.push({ kind: 'assistant', id: message.id, text: content, at: message.createdAt });
  }
  if (message.error !== undefined && message.error.trim() !== '') items.push({ kind: 'error', id: `chat-error:${message.id}`, text: message.error, at: message.createdAt });
  return items;
}

function workEntryFor(itemType: string | undefined, item: Json, completed: boolean, event: TaskEvent, itemId: string): WorkEntry | null {
  const base = { ...screenshotRefs(item),id: `${itemId}:${event.id}`, at: event.createdAt };
  switch (itemType) {
    case 'reasoning': {
      const text = str(item['text']);
      if (!completed || text === undefined || text.trim() === '') return null;
      return { ...base, icon: 'thinking', label: firstLine(text), detail: text.trim(), tone: 'neutral' };
    }
    case 'command_execution': {
      const command = str(item['command']) ?? 'command';
      const exit = typeof item['exit_code'] === 'number' ? item['exit_code'] : undefined;
      const output = str(item['aggregated_output']);
      const status = str(item['status']);
      const tone: WorkTone = !completed || status === 'in_progress' ? 'running' : exit !== undefined && exit !== 0 ? 'error' : 'success';
      return { ...base, icon: 'terminal', label: command.replace(/^(?:\/bin\/)?(?:bash|zsh|sh) -lc ['"]?|['"]$/g, ''), ...(output !== undefined && output.trim() !== '' ? { detail: output.trimEnd() } : {}), tone };
    }
    case 'file_change': {
      const changes = Array.isArray(item['changes']) ? item['changes'].map(obj).filter((c): c is Json => c !== null) : [];
      const paths = changes.map((c) => `${str(c['kind']) ?? 'update'} ${str(c['path']) ?? ''}`.trim());
      const fileName = (path: string): string => path.split('/').filter(Boolean).pop() ?? path;
      const label = changes.length === 1 ? `Edited ${fileName(str(changes[0]!['path']) ?? 'a file')}` : `Edited ${changes.length} files`;
      const diffs = changes.map((c) => str(c['diff'])).filter((d): d is string => d !== undefined && d !== '');
      const detail = [...(paths.length > 0 ? [paths.join('\n')] : []), ...diffs].join('\n\n');
      return { ...base, icon: 'file', label, ...(detail !== '' ? { detail } : {}), tone: str(item['status']) === 'failed' ? 'error' : 'success' };
    }
    case 'mcp_tool_call': {
      const name = [str(item['server']), str(item['tool'])].filter(Boolean).join('.');
      const output = str(item['output']);
      return { ...base, icon: 'tool', label: /^chrome_browser_/.test(str(item['tool']) ?? '') ? `Chrome: ${(str(item['tool']) ?? '').replace(/^chrome_browser_/, '').replace(/_/g, ' ')}` : `Called ${name || 'tool'}`, ...(output !== undefined && output !== '' ? { detail: output } : {}), tone: completed ? (str(item['status']) === 'failed' ? 'error' : 'success') : 'running' };
    }
    case 'image_view': {
      const path = str(item['path']) ?? '';
      const name = path.split('/').filter(Boolean).pop() ?? 'image';
      return { ...base, icon: 'read', imagePath:path, label: `Viewed ${name}`, ...(path !== '' ? { detail: path } : {}), tone: 'neutral' };
    }
    case 'web_search':
      return { ...base, icon: 'search', label: `Searched “${str(item['query']) ?? ''}”`, tone: 'neutral' };
    case 'todo_list': {
      const todos = Array.isArray(item['items']) ? item['items'].map(obj).filter((t): t is Json => t !== null) : [];
      const done = todos.filter((t) => t['completed'] === true).length;
      return { ...base, icon: 'plan', label: `Plan · ${done}/${todos.length} done`, detail: todos.map((t) => `${t['completed'] === true ? '✓' : '○'} ${str(t['text']) ?? ''}`).join('\n'), tone: 'neutral' };
    }
    case 'error':
      // Item-level errors are non-fatal notices (config warnings, fallbacks);
      // fatal failures arrive as top-level `error` / `turn.failed` events.
      return { ...base, icon: 'state', label: `Notice: ${str(item['message']) ?? 'agent warning'}`, ...(str(item['message']) ? { detail: str(item['message'])! } : {}), tone: 'neutral', notice: true };
    default:
      return null;
  }
}
