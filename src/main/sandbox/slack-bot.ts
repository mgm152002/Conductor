import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// SlackBot connects a user-created Slack bot (Bot Token xoxb-... + Channel ID,
// plus optional App-Level Token xapp-... for live Socket Mode) so workflow
// agents and review/reply steps can message the user and receive replies inside
// one Slack thread per workflow run.

const SLACK_API = 'https://slack.com/api';
const MAX_BODY = 8_000;
const KEEP_THREADS = 300;

export interface SlackMessage {
  id: string;
  /** The Slack thread timestamp (`thread_ts`, or `ts` for a root message). */
  threadId: string;
  channelId: string;
  userId: string;
  botId: string;
  text: string;
  at: string;
}

interface Saved {
  botToken: string;
  channelId: string;
  appToken?: string;
  ownerUserId?: string;
  botUserId: string;
  team?: string;
  /** task id -> Slack thread_ts values it posted in */
  threads: Record<string, string[]>;
}

export interface SlackStatus {
  configured: boolean;
  channelId?: string;
  team?: string;
  botUserId?: string;
  ownerUserId?: string;
  socketMode: boolean;
  listening: boolean;
}

export interface SlackConnectInput {
  botToken: string;
  channelId: string;
  appToken?: string | undefined;
  ownerUserId?: string | undefined;
}

export interface SlackSendResult {
  summary: string;
  threadTs: string;
  ts: string;
}

type Json = Record<string, unknown>;
type Listener = (message: SlackMessage) => void;
interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function slackTsToIso(ts: string): string {
  const seconds = Number(ts.split('.')[0]);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date().toISOString();
}

export class SlackBot {
  private saved: Saved | undefined;
  private socket: SocketLike | undefined;
  private listening = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<Listener>();
  private readonly seen = new Set<string>();

  constructor(private readonly options: {
    file: string;
    fetch?: typeof fetch;
    socket?: (url: string) => SocketLike;
  }) {
    try {
      const value = JSON.parse(readFileSync(options.file, 'utf8')) as Partial<Saved>;
      if (typeof value.botToken === 'string' && typeof value.channelId === 'string' && value.botToken !== '' && value.channelId !== '') {
        this.saved = {
          botToken: value.botToken,
          channelId: value.channelId,
          ...(typeof value.appToken === 'string' && value.appToken !== '' ? { appToken: value.appToken } : {}),
          ...(typeof value.ownerUserId === 'string' && value.ownerUserId !== '' ? { ownerUserId: value.ownerUserId } : {}),
          botUserId: str(value.botUserId),
          ...(typeof value.team === 'string' && value.team !== '' ? { team: value.team } : {}),
          threads: value.threads ?? {},
        };
      }
    } catch { /* not connected yet */ }
  }

  private get fetcher(): typeof fetch { return this.options.fetch ?? globalThis.fetch; }

  status(): SlackStatus {
    if (this.saved === undefined) return { configured: false, socketMode: false, listening: false };
    return {
      configured: true,
      channelId: this.saved.channelId,
      ...(this.saved.team !== undefined ? { team: this.saved.team } : {}),
      ...(this.saved.botUserId !== '' ? { botUserId: this.saved.botUserId } : {}),
      ...(this.saved.ownerUserId !== undefined ? { ownerUserId: this.saved.ownerUserId } : {}),
      socketMode: this.saved.appToken !== undefined,
      listening: this.listening,
    };
  }

  private persist(): void {
    if (this.saved === undefined) return;
    mkdirSync(dirname(this.options.file), { recursive: true });
    writeFileSync(this.options.file, JSON.stringify(this.saved), { mode: 0o600 });
    try { chmodSync(this.options.file, 0o600); } catch { /* best effort */ }
  }

  private async api(method: string, token: string, body?: Json): Promise<Json> {
    const response = await this.fetcher(`${SLACK_API}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({})) as Json;
    if (!response.ok || payload['ok'] !== true) {
      const err = str(payload['error']);
      if (err === 'invalid_auth' || err === 'not_authed' || err === 'token_revoked' || response.status === 401) {
        throw new Error('Slack did not accept that token.');
      }
      throw new Error(`Slack (${method}): ${err || `error ${response.status}`}`);
    }
    return payload;
  }

  private async apiGet(method: string, token: string, params: Record<string, string>): Promise<Json> {
    const qs = new URLSearchParams(params).toString();
    const response = await this.fetcher(`${SLACK_API}/${method}?${qs}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({})) as Json;
    if (!response.ok || payload['ok'] !== true) {
      throw new Error(`Slack (${method}): ${str(payload['error']) || `error ${response.status}`}`);
    }
    return payload;
  }

  /** Verify the bot token via auth.test, save credentials, and start Socket Mode if an app token was supplied. */
  async connect(input: SlackConnectInput): Promise<SlackStatus> {
    const botToken = input.botToken.trim();
    const channelId = input.channelId.trim();
    const appToken = input.appToken?.trim() || undefined;
    const ownerUserId = input.ownerUserId?.trim() || undefined;

    if (!/^xoxb-[A-Za-z0-9-]+$/.test(botToken)) {
      throw new Error('That does not look like a Slack Bot Token (it starts with xoxb-).');
    }
    if (!/^[CDG][A-Z0-9]{6,}$/i.test(channelId)) {
      throw new Error('Enter a valid Slack Channel ID (for example C0123456789).');
    }
    if (appToken !== undefined && !/^xapp-[A-Za-z0-9-]+$/.test(appToken)) {
      throw new Error('That does not look like a Slack App-Level Token (it starts with xapp-).');
    }

    const auth = await this.api('auth.test', botToken);
    const botUserId = str(auth['user_id']);
    const team = str(auth['team']) || undefined;

    this.saved = {
      botToken,
      channelId,
      ...(appToken !== undefined ? { appToken } : {}),
      ...(ownerUserId !== undefined ? { ownerUserId } : {}),
      botUserId,
      ...(team !== undefined ? { team } : {}),
      threads: this.saved?.threads ?? {},
    };
    this.persist();
    this.listen();
    return this.status();
  }

  disconnect(): void {
    this.stop();
    this.saved = undefined;
    try { writeFileSync(this.options.file, '{}', { mode: 0o600 }); } catch { /* nothing saved */ }
  }

  private need(): Saved {
    if (this.saved === undefined) throw new Error('Slack is not connected yet.');
    return this.saved;
  }

  /** Post a message to the configured channel, or reply inside `threadTs` when provided. */
  async send(body: string, taskId?: string, options?: { threadTs?: string }): Promise<SlackSendResult> {
    const saved = this.need();
    const threadTs = options?.threadTs?.trim() || undefined;
    const sent = await this.api('chat.postMessage', saved.botToken, {
      channel: saved.channelId,
      text: body.slice(0, 35_000),
      ...(threadTs !== undefined ? { thread_ts: threadTs } : {}),
    });
    const ts = str(sent['ts']);
    const resolvedThread = threadTs ?? ts;
    if (taskId !== undefined && resolvedThread !== '') {
      saved.threads[taskId] = [...new Set([...(saved.threads[taskId] ?? []), resolvedThread])];
      for (const old of Object.keys(saved.threads).slice(0, Math.max(0, Object.keys(saved.threads).length - KEEP_THREADS))) {
        delete saved.threads[old];
      }
      this.persist();
    }
    return {
      summary: threadTs !== undefined ? `Posted in Slack thread ${resolvedThread}.` : `Posted to Slack channel ${saved.channelId} (thread ${resolvedThread}).`,
      threadTs: resolvedThread,
      ts,
    };
  }

  threadsFor(taskIds: readonly string[]): string[] {
    return taskIds.flatMap((id) => this.saved?.threads[id] ?? []);
  }

  private toMessage(item: Json, channelId: string): SlackMessage {
    const ts = str(item['ts']);
    return {
      id: ts,
      threadId: str(item['thread_ts']) || ts,
      channelId,
      userId: str(item['user']),
      botId: str(item['bot_id']),
      text: str(item['text']).slice(0, MAX_BODY),
      at: slackTsToIso(ts),
    };
  }

  isOwner(message: SlackMessage): boolean {
    if (this.saved === undefined) return false;
    if (message.botId !== '' || message.userId === '' || message.userId === this.saved.botUserId) return false;
    if (this.saved.ownerUserId !== undefined && this.saved.ownerUserId !== '') {
      return message.userId === this.saved.ownerUserId;
    }
    return true;
  }

  /** Read all messages in a workflow's Slack thread. */
  async readThread(threadTs: string, limit = 30): Promise<SlackMessage[]> {
    const saved = this.need();
    const listed = await this.apiGet('conversations.replies', saved.botToken, {
      channel: saved.channelId,
      ts: threadTs,
      limit: String(Math.min(Math.max(limit, 1), 50)),
    });
    const items = Array.isArray(listed['messages']) ? listed['messages'] as Json[] : [];
    return items.map((item) => this.toMessage(item, saved.channelId));
  }

  /** Human replies in a specific workflow thread after a given ISO timestamp. */
  async repliesInThread(threadTs: string, sinceIso?: string): Promise<SlackMessage[]> {
    const messages = await this.readThread(threadTs, 40);
    return messages.filter((m) => m.id !== threadTs && this.isOwner(m) && (sinceIso === undefined || m.at >= sinceIso));
  }

  async recent(limit = 10): Promise<SlackMessage[]> {
    const saved = this.need();
    const listed = await this.apiGet('conversations.history', saved.botToken, {
      channel: saved.channelId,
      limit: String(Math.min(Math.max(limit, 1), 30)),
    });
    const items = Array.isArray(listed['messages']) ? listed['messages'] as Json[] : [];
    return items.map((item) => this.toMessage(item, saved.channelId));
  }

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Start live Socket Mode listener when an App-Level Token (`xapp-`) is configured. */
  listen(): void {
    this.stop();
    const saved = this.saved;
    if (saved?.appToken === undefined) return;
    void this.openSocket(saved.appToken);
  }

  private async openSocket(appToken: string): Promise<void> {
    try {
      const opened = await this.api('apps.connections.open', appToken);
      const url = str(opened['url']);
      if (url === '' || this.saved?.appToken !== appToken) return;
      const ws = this.options.socket !== undefined
        ? this.options.socket(url)
        : new WebSocket(url) as unknown as SocketLike;
      this.socket = ws;
      ws.onopen = () => { this.listening = true; this.retry = 0; };
      ws.onmessage = (event) => { this.handleSocketFrame(ws, event.data); };
      ws.onerror = () => { /* close fires next */ };
      ws.onclose = () => {
        if (this.socket === ws) { this.socket = undefined; this.listening = false; }
        if (this.saved?.appToken === appToken) {
          this.retry = Math.min(this.retry + 1, 6);
          this.retryTimer = setTimeout(() => { void this.openSocket(appToken); }, 2_000 * this.retry);
        }
      };
    } catch {
      this.listening = false;
      if (this.saved?.appToken === appToken) {
        this.retry = Math.min(this.retry + 1, 6);
        this.retryTimer = setTimeout(() => { void this.openSocket(appToken); }, 5_000 * this.retry);
      }
    }
  }

  private handleSocketFrame(ws: SocketLike, raw: unknown): void {
    if (typeof raw !== 'string') return;
    let envelope: Json;
    try { envelope = JSON.parse(raw) as Json; } catch { return; }
    const envelopeId = str(envelope['envelope_id']);
    if (envelopeId !== '') {
      try { ws.send(JSON.stringify({ envelope_id: envelopeId })); } catch { /* ignore */ }
    }
    if (str(envelope['type']) !== 'events_api') return;
    const payload = envelope['payload'] as Json | undefined;
    const event = payload?.['event'] as Json | undefined;
    if (event === undefined || str(event['type']) !== 'message') return;
    if (str(event['subtype']) !== '') return;
    const channel = str(event['channel']);
    if (this.saved === undefined || channel !== this.saved.channelId) return;
    const message = this.toMessage(event, channel);
    if (message.id === '' || this.seen.has(message.id) || !this.isOwner(message)) return;
    this.seen.add(message.id);
    if (this.seen.size > 500) {
      const first = this.seen.values().next().value;
      if (first !== undefined) this.seen.delete(first);
    }
    for (const listener of this.listeners) {
      try { listener(message); } catch { /* isolate listeners */ }
    }
  }

  stop(): void {
    if (this.retryTimer !== undefined) { clearTimeout(this.retryTimer); this.retryTimer = undefined; }
    const ws = this.socket;
    this.socket = undefined;
    this.listening = false;
    if (ws !== undefined) {
      ws.onclose = null;
      try { ws.close(); } catch { /* ignore */ }
    }
  }
}
