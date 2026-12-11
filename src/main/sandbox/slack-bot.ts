import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MAX_ATTACHMENT_BYTES } from '@shared/attachments';
import { markdownToSlackMrkdwn, prepareSlackReply, slackMarkdownChunks, type SlackUpload } from './slack-reply';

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
  files?: SlackFile[];
}

export interface SlackFile { id: string; name: string; size?: number; url: string; remote: boolean }

interface Saved {
  botToken: string;
  channelId: string;
  appToken?: string;
  ownerUserId?: string;
  sendOnly?: boolean;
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
  sendOnly?: boolean;
  socketMode: boolean;
  listening: boolean;
}

export interface SlackConnectInput {
  botToken: string;
  channelId: string;
  appToken?: string | undefined;
  ownerUserId?: string | undefined;
  /** When true, only sends/updates messages via HTTPS API — never opens Socket Mode or listens for incoming messages. */
  sendOnly?: boolean | undefined;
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

function slackFile(value: unknown): SlackFile | null {
  if (value === null || typeof value !== 'object') return null;
  const file = value as Json;
  const id = str(file['id']);
  const name = str(file['name']) || str(file['title']) || 'Attachment';
  const url = str(file['url_private_download']) || str(file['url_private']);
  const size = file['size'];
  const remote = file['is_external'] === true || file['mode'] === 'external' || file['filetype'] === 'remote';
  return { id, name, url, remote, ...(typeof size === 'number' ? { size } : {}) };
}

function hostedFileUrl(value: string): URL {
  const url = new URL(value);
  if (url.origin !== 'https://files.slack.com' || url.username || url.password) throw new Error('Slack file URL is not hosted by Slack.');
  return url;
}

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
          ...(typeof value.appToken === 'string' && value.appToken !== '' && value.sendOnly !== true ? { appToken: value.appToken } : {}),
          ...(typeof value.ownerUserId === 'string' && value.ownerUserId !== '' ? { ownerUserId: value.ownerUserId } : {}),
          ...(value.sendOnly === true ? { sendOnly: true } : {}),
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
      ...(this.saved.sendOnly === true ? { sendOnly: true } : {}),
      socketMode: this.saved.sendOnly !== true && this.saved.appToken !== undefined,
      listening: this.saved.sendOnly !== true && this.listening,
    };
  }

  /** Export minimal send-only credentials (botToken + channelId) for explicit user-initiated Cloud host sync. */
  sendOnlyCredentials(): { botToken: string; channelId: string } | undefined {
    if (this.saved === undefined) return undefined;
    return { botToken: this.saved.botToken, channelId: this.saved.channelId };
  }

  private persist(): void {
    if (this.saved === undefined) return;
    mkdirSync(dirname(this.options.file), { recursive: true });
    writeFileSync(this.options.file, JSON.stringify(this.saved), { mode: 0o600 });
    try { chmodSync(this.options.file, 0o600); } catch { /* best effort */ }
  }

  private async api(method: string, token: string, body?: Json | URLSearchParams): Promise<Json> {
    const form = body instanceof URLSearchParams;
    const request = (): Promise<Response> => this.fetcher(`${SLACK_API}/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8',
      },
      ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    let response = await request();
    const retryAfter = response.headers.get('Retry-After');
    if (response.status === 429 && retryAfter !== null && /^\d+$/.test(retryAfter) && Number(retryAfter) <= 30) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, Number(retryAfter) * 1_000));
      response = await request();
    }
    const payload = await response.json().catch(() => ({})) as Json;
    if (!response.ok || payload['ok'] !== true) {
      const err = str(payload['error']);
      if (err === 'invalid_auth' || err === 'not_authed' || err === 'token_revoked' || response.status === 401) {
        throw new Error('Slack did not accept that token.');
      }
      if (err === 'missing_scope' && method.startsWith('files.')) throw new Error('Add the files:write scope and reinstall the Slack bot.');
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
      const err = str(payload['error']);
      if (err === 'missing_scope' && method === 'files.info') throw new Error('Add the files:read scope and reinstall the Slack app.');
      throw new Error(`Slack (${method}): ${err || `error ${response.status}`}`);
    }
    return payload;
  }

  /** Verify the bot token via auth.test, save credentials, and start Socket Mode if an app token was supplied. */
  async connect(input: SlackConnectInput): Promise<SlackStatus> {
    const botToken = input.botToken.trim();
    const channelId = input.channelId.trim();
    const sendOnly = input.sendOnly === true;
    const appToken = sendOnly ? undefined : (input.appToken?.trim() || undefined);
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
      ...(sendOnly ? { sendOnly: true } : {}),
      botUserId,
      ...(team !== undefined ? { team } : {}),
      threads: this.saved?.threads ?? {},
    };
    this.persist();
    if (sendOnly) this.stop();
    else this.listen();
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
    return this.post({ text: body.slice(0, 35_000) }, taskId, options?.threadTs);
  }

  /** Update an existing Slack message in-place (used for loading indicators and live response streaming). */
  async update(ts: string, body: string, options?: { markdown?: boolean }): Promise<void> {
    const saved = this.need();
    if (ts.trim() === '') return;
    const text = options?.markdown === true
      ? markdownToSlackMrkdwn(body).slice(0, 35_000)
      : body.slice(0, 35_000);
    await this.api('chat.update', saved.botToken, {
      channel: saved.channelId,
      ts,
      text,
      unfurl_links: false,
      unfurl_media: false,
    });
  }

  /** Replace an existing Slack message with final Slack mrkdwn and post any overflow chunks or files in the thread. */
  async updateReply(
    ts: string,
    body: string,
    options?: { threadTs?: string; files?: readonly SlackUpload[] },
  ): Promise<SlackSendResult> {
    const saved = this.need();
    const { markdown, files } = prepareSlackReply(body);
    const uploads = [...files, ...(options?.files ?? [])];
    const content = markdown || (uploads.length > 0 ? 'Files from this reply:' : '(No written response.)');
    const [first, ...more] = slackMarkdownChunks(content);
    const resolvedThread = options?.threadTs?.trim() || ts;
    // Slack's `chat.update` accepts native `mrkdwn` in `text` (unlike `chat.postMessage`, it does not support `markdown_text`).
    await this.api('chat.update', saved.botToken, {
      channel: saved.channelId,
      ts,
      text: markdownToSlackMrkdwn(first ?? '').slice(0, 35_000),
      unfurl_links: false,
      unfurl_media: false,
    });
    for (const chunk of more) {
      await this.post({ markdown_text: chunk, unfurl_links: false, unfurl_media: false }, undefined, resolvedThread, saved);
    }
    const failed: string[] = [];
    for (const file of uploads) {
      try { await this.upload(file, resolvedThread, saved); }
      catch (error) { failed.push(`${file.name} (${error instanceof Error ? error.message : 'upload failed'})`); }
    }
    const summary = `Updated Slack reply in thread ${resolvedThread}.`;
    if (failed.length === 0) return { summary, threadTs: resolvedThread, ts };
    const notice = `Could not attach these files:\n${failed.map((name) => `• ${name}`).join('\n')}`;
    await this.post({ text: notice, mrkdwn: false }, undefined, resolvedThread, saved);
    return { summary: `${summary}\n${notice}`, threadTs: resolvedThread, ts };
  }

  /** Add a reaction emoji to a Slack message (best-effort; ignores missing scope or duplicate reactions). */
  async addReaction(ts: string, name: string): Promise<void> {
    if (this.saved === undefined || ts.trim() === '') return;
    await this.api('reactions.add', this.saved.botToken, {
      channel: this.saved.channelId,
      timestamp: ts,
      name,
    }).catch(() => undefined);
  }

  /** Remove a reaction emoji from a Slack message (best-effort). */
  async removeReaction(ts: string, name: string): Promise<void> {
    if (this.saved === undefined || ts.trim() === '') return;
    await this.api('reactions.remove', this.saved.botToken, {
      channel: this.saved.channelId,
      timestamp: ts,
      name,
    }).catch(() => undefined);
  }

  /** Post standard Markdown and share the reply's files in the same thread. */
  async sendReply(body: string, taskId?: string, options?: { threadTs?: string; files?: readonly SlackUpload[] }): Promise<SlackSendResult> {
    const saved = this.need();
    const { markdown, files } = prepareSlackReply(body);
    const uploads = [...files, ...(options?.files ?? [])];
    const content = markdown || (uploads.length > 0 ? 'Files from this reply:' : '(No written response.)');
    const [first, ...more] = slackMarkdownChunks(content);
    const sent = await this.post({ markdown_text: first, unfurl_links: false, unfurl_media: false }, taskId, options?.threadTs, saved);
    for (const chunk of more) {
      await this.post({ markdown_text: chunk, unfurl_links: false, unfurl_media: false }, undefined, sent.threadTs, saved);
    }
    const failed: string[] = [];
    for (const file of uploads) {
      try { await this.upload(file, sent.threadTs, saved); }
      catch (error) { failed.push(`${file.name} (${error instanceof Error ? error.message : 'upload failed'})`); }
    }
    if (failed.length === 0) return sent;
    const notice = `Could not attach these files:\n${failed.map((name) => `• ${name}`).join('\n')}`;
    await this.post({ text: notice, mrkdwn: false }, undefined, sent.threadTs, saved);
    return { ...sent, summary: `${sent.summary}\n${notice}` };
  }

  private async post(content: Json, taskId?: string, replyTo?: string, saved = this.need()): Promise<SlackSendResult> {
    if (this.saved !== saved) throw new Error('The Slack connection changed while sending this reply.');
    const threadTs = replyTo?.trim() || undefined;
    const sent = await this.api('chat.postMessage', saved.botToken, {
      channel: saved.channelId,
      ...content,
      ...(threadTs !== undefined ? { thread_ts: threadTs } : {}),
    });
    const ts = str(sent['ts']);
    const resolvedThread = threadTs ?? ts;
    if (this.saved === saved && taskId !== undefined && resolvedThread !== '') {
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

  private async upload(file: SlackUpload, threadTs: string, saved: Saved): Promise<void> {
    if (!threadTs) throw new Error('Slack did not return the reply thread.');
    const bytes = new Uint8Array(await file.read());
    if (this.saved !== saved) throw new Error('The Slack connection changed while uploading this reply.');
    const ticket = await this.api('files.getUploadURLExternal', saved.botToken, new URLSearchParams({ filename: file.name, length: String(bytes.length) }));
    const id = str(ticket['file_id']);
    if (id === '') throw new Error('Slack did not return a file ID.');
    const response = await this.fetcher(hostedFileUrl(str(ticket['upload_url'])), {
      method: 'POST', body: bytes, redirect: 'error',
      headers: { 'Content-Type': 'application/octet-stream' }, signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error(`File upload failed (HTTP ${response.status}).`);
    if (this.saved !== saved) throw new Error('The Slack connection changed while uploading this reply.');
    await this.api('files.completeUploadExternal', saved.botToken, {
      files: [{ id, title: file.name }], channel_id: saved.channelId, thread_ts: threadTs,
    });
  }

  /** Download only Slack-hosted files and cap the bytes before handing them to attachment storage. */
  async downloadFile(file: SlackFile): Promise<{ name: string; bytes: Buffer<ArrayBuffer> }> {
    const saved = this.need();
    const resolved = file.url === '' && file.id !== '' && !file.remote
      ? slackFile((await this.apiGet('files.info', saved.botToken, { file: file.id }))['file']) ?? file
      : file;
    if (resolved.remote || resolved.url === '') throw new Error('This file is not hosted in Slack.');
    if ((resolved.size ?? 0) > MAX_ATTACHMENT_BYTES) throw new Error('The file is larger than 25 MB.');
    const response = await this.fetcher(hostedFileUrl(resolved.url), {
      headers: { Authorization: `Bearer ${saved.botToken}` }, redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    if (response.status === 401 || response.status === 403) throw new Error('Slack denied file access. Check the bot’s files:read scope and channel access.');
    if (!response.ok || !response.body) throw new Error(`File download failed (HTTP ${response.status}).`);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_ATTACHMENT_BYTES) {
          await reader.cancel();
          throw new Error('The file is larger than 25 MB.');
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return { name: resolved.name, bytes: Buffer.concat(chunks, size) };
  }

  threadsFor(taskIds: readonly string[]): string[] {
    return taskIds.flatMap((id) => this.saved?.threads[id] ?? []);
  }

  /** Find the most recent taskId that posted into `threadTs` (for replying to agent notifications). */
  taskForThread(threadTs: string): string | undefined {
    if (this.saved === undefined || threadTs === '') return undefined;
    const entries = Object.entries(this.saved.threads);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const [taskId, threads] = entries[i]!;
      if (threads.includes(threadTs)) return taskId;
    }
    return undefined;
  }

  private toMessage(item: Json, channelId: string): SlackMessage {
    const ts = str(item['ts']);
    const files = Array.isArray(item['files']) ? item['files'].map(slackFile).filter((file) => file !== null) : [];
    return {
      id: ts,
      threadId: str(item['thread_ts']) || ts,
      channelId,
      userId: str(item['user']),
      botId: str(item['bot_id']),
      text: str(item['text']).slice(0, MAX_BODY),
      at: slackTsToIso(ts),
      ...(files.length > 0 ? { files } : {}),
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

  /** Start live Socket Mode listener when an App-Level Token (`xapp-`) is configured and not in send-only mode. */
  listen(): void {
    this.stop();
    const saved = this.saved;
    if (saved?.sendOnly === true || saved?.appToken === undefined) return;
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
    const subtype = str(event['subtype']);
    if (subtype !== '' && subtype !== 'file_share') return;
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
