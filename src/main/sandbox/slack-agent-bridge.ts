import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Task } from '@shared/domain';
import { MAX_ATTACHMENTS_PER_MESSAGE, type AttachmentIngestResult } from '@shared/attachments';
import type { SlackBot, SlackMessage } from './slack-bot';
import type { SlackUpload } from './slack-reply';
import type { TaskCreator } from './sandbox-agents';

// SlackAgentBridge lets the user interact with ANY Conductor agent directly
// from the configured Slack channel. Each Slack thread stays bound to its
// Conductor conversation thread so follow-ups keep full context, and
// "@AgentName <prompt>" or "AgentName: <prompt>" can target (or switch to)
// any sandbox agent or CLI agent.

const SETTLED = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'RECOVERABLE_INTERRUPTION']);
const POLL_MS = 15_000;
const KEEP_THREADS = 200;

export interface SlackThreadBinding {
  slackThreadTs: string;
  lastTaskId: string;
  agentKind: 'sandbox' | 'cli';
  agentId: string;
  agentName: string;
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
  attachments?: {
    ingest(file: { name: string; bytes: Uint8Array<ArrayBuffer> }): Promise<{ attachments: readonly { id: string }[]; rejected: AttachmentIngestResult['rejected'] }>;
    discard(id: string): void;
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
  // Remove leading Slack user mention like "<@U0CPTBET73N> "
  const cleaned = rawText.replace(/^(?:<@[A-Z0-9]+>\s*)+/i, '').trim();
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

export class SlackAgentBridge {
  private createTask: TaskCreator | undefined;
  private readReply: SlackReplyReader | undefined;
  private state: PersistedBridgeState = { lastSeenTs: '', threads: {} };
  private readonly pending = new Map<string, PendingSlackTask>();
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
    this.stopListener = this.deps.slack.onMessage((msg) => { void this.handleMessage(msg).catch(() => undefined); });
    this.pollTimer = setInterval(() => { void this.poll().catch(() => undefined); }, POLL_MS);
    this.pollTimer.unref();
  }

  stop(): void {
    if (this.pollTimer !== undefined) { clearInterval(this.pollTimer); this.pollTimer = undefined; }
    this.stopListener?.();
    this.stopListener = undefined;
  }

  /** Poll channel & active threads when Socket Mode is not connected. */
  async poll(): Promise<void> {
    const status = this.deps.slack.status();
    if (!status.configured) return;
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

  async handleMessage(message: SlackMessage): Promise<void> {
    if (!this.deps.slack.status().configured || !this.deps.slack.isOwner(message)) return;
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
    const cleaned = message.text.replace(/^(?:<@[A-Z0-9]+>\s*)+/i, '').trim();
    const files = message.files ?? [];
    if (cleaned === '' && files.length === 0) return;

    const sandboxAgents = this.deps.agents.list();
    const clis = this.deps.listClis?.() ?? [];

    if (files.length === 0 && /^(?:agents|help|\?)$/i.test(cleaned)) {
      const agentLines = sandboxAgents.map((a) => `• *@${a.name}*${a.description !== '' ? ` — ${a.description}` : ''}`);
      const cliLines = clis.filter((c) => c.available).map((c) => `• *@${c.id}* (${c.name})`);
      const body = [
        'Available Conductor agents (address with `@AgentName your message` or `AgentName: your message`):',
        ...(agentLines.length > 0 ? agentLines : ['• (No custom agents created yet)']),
        ...(cliLines.length > 0 ? ['', 'Direct CLIs:', ...cliLines] : []),
        '',
        'Reply inside the same Slack thread to continue the conversation with full context.',
      ].join('\n');
      await this.deps.slack.send(body, undefined, { threadTs }).catch(() => undefined);
      return;
    }

    const existing = this.state.threads[threadTs];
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
    if (this.createTask === undefined) return;

    const switchingAgent = existing !== undefined && (existing.agentId !== target.id || existing.agentKind !== target.kind);
    const parentTaskId = existing !== undefined && !switchingAgent ? existing.lastTaskId : undefined;

    await this.deps.slack.send(`Working on it as *${target.name}*…`, undefined, { threadTs }).catch(() => undefined);

    const attachmentIds: string[] = [];
    try {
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
        if (cleaned === '' && attachmentIds.length === 0) return;
      }
      const cliId = target.kind === 'sandbox'
        ? this.deps.agents.startingCli(target.id, undefined, true)
        : target.id;
      const created = await this.createTask({
        workspaceId: this.deps.workspaceId(),
        objective: target.prompt,
        ...(parentTaskId !== undefined ? { parentTaskId } : {}),
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        agentId: cliId,
        onCreated: (task) => {
          if (target.kind === 'sandbox' && parentTaskId === undefined) {
            this.deps.agents.bindThread(task.threadId ?? task.id, target.id);
          }
          this.pending.set(task.id, { slackThreadTs: threadTs, agentName: target.name });
        },
      });
      this.state.threads[threadTs] = {
        slackThreadTs: threadTs,
        lastTaskId: created.id,
        agentKind: target.kind,
        agentId: target.id,
        agentName: target.name,
        updatedAt: new Date().toISOString(),
      };
      this.persist();
    } catch (error) {
      for (const id of attachmentIds) this.deps.attachments?.discard(id);
      const reason = error instanceof Error ? error.message : String(error);
      await this.deps.slack.send(`Could not start *${target.name}*: ${reason}`, undefined, { threadTs }).catch(() => undefined);
    }
  }

  /** When a Slack-initiated task finishes, post the agent's reply back into the same Slack thread. */
  async taskSettled(task: Pick<Task, 'id' | 'state'>): Promise<void> {
    if (!SETTLED.has(task.state)) return;
    const item = this.pending.get(task.id);
    if (item === undefined) return;
    this.pending.delete(task.id);
    if (task.state !== 'COMPLETED') {
      await this.deps.slack.send(`*${item.agentName}* ended with status: ${task.state.toLowerCase().replace(/_/g, ' ')}.`, undefined, { threadTs: item.slackThreadTs }).catch(() => undefined);
      return;
    }
    const { text, files = [] } = this.readReply?.(task.id) ?? { text: '' };
    const body = `**${escapeMarkdown(item.agentName)}:**\n\n${text || (files.length > 0 ? 'Files from this reply:' : '(No written response.)')}`;
    await this.deps.slack.sendReply(body, undefined, { threadTs: item.slackThreadTs, files });
  }
}
