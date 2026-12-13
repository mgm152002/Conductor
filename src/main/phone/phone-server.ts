import { join } from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { arch as osArch, hostname as osHostname, platform as osPlatform } from 'node:os';
import type { Duplex } from 'node:stream';
import { MAX_ATTACHMENT_BYTES } from '@shared/attachments';
import type { IpcResult } from '@shared/ipc-contract';
import { decodeRpcValue, encodeRpcValue } from '@shared/rpc-codec';
import type { Task } from '@shared/domain';
import type { TaskDetails } from '@shared/task-view';
import { parseArtifactSpec } from '@shared/generated-artifacts';
import type { FileBytes, FilePreview } from '@shared/file-preview';
import type { DelegationLineage } from '@shared/delegation';
import { buildTimeline, latestActivity } from '../../renderer/lib/timeline';
import { isWorkingState, threadTitle } from '../../renderer/lib/thread-status';
import { phoneChatVisuals, phoneUserText, phoneVisuals, visualDocument, type PhoneVisual, type VisualKind } from './phone-visuals';
import { groupThreads, threadKey } from '../../renderer/lib/threads';
import { classifyThreadTier, groupThreadsByTier, type ThreadTierPref } from '../../renderer/lib/thread-tiers';
import type { ThreadTierStore } from './thread-tier-store';
import { mobilePage } from './mobile-page';
import { phoneMarkdown } from './phone-markdown';

// The web server behind "Control on phone". It listens on loopback only; the
// ngrok tunnel is the only way in from outside. Nothing is reachable without
// a session token, and a token is only issued for a one-time pairing code
// that the QR code carries in the link's #fragment (never sent to a server
// log). Phones can call a short allowlist of actions: chat, watch and steer
// work, answer approvals, run flows and workflows, browse skills and memory,
// review learning proposals and suggestions, rename or delete chats and
// threads, group chats into spaces, look at usage and limits. Settings, secrets, MCP servers, connected apps,
// projects and agent definitions are not reachable from here.

export interface SandboxEndpointLike { baseUrl: string; apiKey: string }

/** Actions a signed-in phone may call. */
export const PHONE_CHANNELS: ReadonlySet<string> = new Set([
  'task.list', 'task.get', 'task.details', 'task.thread', 'task.create', 'task.enqueue', 'task.cancel', 'task.queueList', 'task.queueEdit', 'task.queueCancel',
  'task.steerSupport', 'task.suggestNext', 'task.rewind', 'task.restorable', 'task.session',
  'task.listActive', 'task.retry', 'task.renameThread', 'task.deleteThread',
  'delegation.list', 'delegation.childKeys', 'delegation.send', 'delegation.cancel',
  'github.stacks', 'github.threadPrs', 'github.status',
  'permission.getProfile',
  'approval.list', 'approval.resolve', 'question.list', 'question.answer',
  'usage.summary', 'workspace.list', 'registry.listAdapters', 'agents.list', 'agents.models',
  'agents.sandbox.list', 'agents.sandbox.threads', 'agents.workspace',
  'agents.group.list', 'agents.group.messages', 'agents.group.send', 'agents.group.create',
  'chat.list', 'chat.get', 'chat.send', 'chat.cancel', 'chat.rename', 'chat.delete', 'chat.fork',
  'chat.listSpaces', 'chat.createSpace', 'chat.renameSpace', 'chat.deleteSpace', 'chat.setThreadSpace',
  'flows.list', 'flows.run', 'flows.runs', 'flows.stop',
  'workflow.list', 'workflow.start', 'workflow.history',
  'skill.list', 'skill.get',
  'memory.search', 'memory.inspect', 'memory.delete',
  'learning.status', 'learning.proposals', 'learning.approve', 'learning.reject', 'learning.runNow',
  'suggestion.list', 'suggestion.confirm', 'suggestion.dismiss',
  'resume.snapshot', 'resume.act',
]);

/**
 * Fields a phone may not send on a channel: each would turn a one-off answer
 * into a standing rule (always approve this, always run this suggestion).
 */
const STRIPPED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'approval.resolve': ['remember'],
  'suggestion.confirm': ['always'],
};

/** Channels that require a local Electron window/dialog and cannot run remotely. */
const REMOTE_BLOCKED_CHANNELS: ReadonlySet<string> = new Set([
  'system.pickDirectory',
  'attachment.pick',
  'sandbox.viewer',
  'sandbox.groupViewer',
  'sandbox.flowViewer',
]);

const PAIR_TTL_MS = 10 * 60_000;
const SESSION_IDLE_MS = 24 * 3_600_000;
const WATCH_MS = 30 * 60_000;
const MAX_DEVICES = 5;
const MAX_BODY = 64 * 1024;
/** A file request may carry an agent's whole artifact block. */
const MAX_FILE_BODY = 1024 * 1024;
/** Base64-encoded binary RPC payloads (e.g. attachment uploads) expand by ~4/3. */
const MAX_REMOTE_RPC_BODY = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 64 * 1024;
const FAIL_WINDOW_MS = 60_000;
const FAIL_LIMIT = 8;
/** Visuals kept for phones to load; the oldest go first. */
const MAX_VISUALS = 400;
const SSE_HEARTBEAT_MS = 20_000;

/** The Mermaid build the app ships, served to the phone's diagram frames. */
function mermaidScript(): string | undefined {
  try { return createRequire(globalThis.conductorRuntime ? join(globalThis.conductorRuntime.baseDir, 'package.json') : import.meta.url).resolve('mermaid/dist/mermaid.min.js'); } catch { return undefined; }
}

export interface PhoneServerDeps {
  invoke(channel: string, payload: unknown): Promise<IpcResult<unknown>>;
  /** Where a sandbox's live desktop is, while it runs. */
  sandboxEndpoint?: (agentId: string) => SandboxEndpointLike | undefined;
  /** Local Mem0 endpoint to proxy at `/api/mem0/*` for shared memory across Local & Cloud. */
  mem0Endpoint?: () => { url: string; apiKey: string } | undefined;
  tiers?: ThreadTierStore;
  now?: () => number;
  /** Enable full RPC + SSE endpoints for remote Conductor desktop control (headless mode). */
  allowFullRpc?: boolean;
  /** Optional static access token (e.g. CONDUCTOR_ACCESS_TOKEN) for unattended remote access. */
  accessToken?: string;
}

interface Session { hash: string; lastSeen: number; label: string }
interface Watch { agentId: string; session: string; expires: number }
interface TurnFile { id: string; name: string; mimeType?: string; sizeBytes?: number }
interface TurnShot { ref: string; label: string }
type TurnMessage =
  | { role: 'user' | 'agent' | 'error'; text: string; html?: string; at: string }
  | { role: 'delegation'; delegationId: string; childTaskId: string; childThreadKey: string; title: string; roleName: string; agentName?: string; model?: string; isolation: string; at: string };
interface Turn { id: string; state: string; working: boolean; createdAt: string; activity?: string; files: TurnFile[]; screenshots?: TurnShot[]; messages: TurnMessage[] }

const SESSION_HMAC_KEY = randomBytes(32);
const sha = (value: string): string => createHmac('sha256', SESSION_HMAC_KEY).update(value).digest('hex');
const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
};
const ALLOWED_MEM0_PATH = /^\/(?:health|memories(?:\/[a-zA-Z0-9_-]{1,128})?|v1\/memories(?:\/[a-zA-Z0-9_-]{1,128})?(?:\/search)?|search|reset)$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export class PhoneServer {
  private server: Server | undefined;
  private pairCode: { code: string; expires: number } | undefined;
  private readonly sessions = new Map<string, Session>();
  private readonly watches = new Map<string, Watch>();
  private readonly sseClients = new Set<ServerResponse>();
  private sseHeartbeat: ReturnType<typeof setInterval> | undefined;
  private readonly startedAt = Date.now();
  private failures: number[] = [];
  private readonly now: () => number;
  /** Visuals from replies, by an HMAC of their content: unguessable, and stable across polls. */
  private readonly visuals = new Map<string, PhoneVisual>();
  private readonly visualKey = randomBytes(32);
  private readonly registerVisual = (kind: VisualKind, code: string): string => {
    const id = createHmac('sha256', this.visualKey).update(`${kind}\n${code}`).digest('hex').slice(0, 40);
    if (!this.visuals.has(id)) {
      this.visuals.set(id, { kind, code });
      if (this.visuals.size > MAX_VISUALS) this.visuals.delete(this.visuals.keys().next().value!);
    }
    return id;
  };

  constructor(private readonly deps: PhoneServerDeps) { this.now = deps.now ?? Date.now; }

  get devices(): number { this.prune(); return this.sessions.size; }

  async listen(port = 0, host = '127.0.0.1'): Promise<number> {
    this.server = createServer((req, res) => { void this.handle(req, res).catch(() => this.send(res, 500, { error: 'Something went wrong.' })); });
    this.server.on('upgrade', (req, socket, head) => { this.upgrade(req, socket, head); });
    await new Promise<void>((resolve, reject) => { this.server!.once('error', reject); this.server!.listen(port, host, resolve); });
    return (this.server.address() as AddressInfo).port;
  }

  /** Push a live main-process event to every connected remote Conductor SSE client. */
  broadcastEvent(channel: string, payload: unknown): void {
    if (this.sseClients.size === 0) return;
    const frame = `data: ${JSON.stringify(encodeRpcValue({ channel, payload }))}\n\n`;
    for (const res of this.sseClients) {
      if (res.writableEnded || res.destroyed) { this.sseClients.delete(res); continue; }
      try { res.write(frame); } catch { this.sseClients.delete(res); }
    }
  }

  async close(): Promise<void> {
    if (this.sseHeartbeat !== undefined) { clearInterval(this.sseHeartbeat); this.sseHeartbeat = undefined; }
    for (const res of this.sseClients) { try { res.end(); } catch { /* ignore */ } }
    this.sseClients.clear();
    this.sessions.clear();
    this.watches.clear();
    this.visuals.clear();
    this.pairCode = undefined;
    const server = this.server;
    this.server = undefined;
    if (server === undefined) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  }

  /** A fresh single-use code; the previous one stops working. */
  newPairing(): { code: string; expiresAt: number } {
    const code = randomBytes(18).toString('hex');
    const expiresAt = this.now() + PAIR_TTL_MS;
    this.pairCode = { code, expires: expiresAt };
    return { code, expiresAt };
  }

  /** Sign every phone out. */
  revokeAll(): void { this.sessions.clear(); this.watches.clear(); }

  // ---- requests -------------------------------------------------------------

  private prune(): void {
    const cutoff = this.now() - SESSION_IDLE_MS;
    for (const [id, session] of this.sessions) if (session.lastSeen < cutoff) this.sessions.delete(id);
  }

  private limited(): boolean {
    const cutoff = this.now() - FAIL_WINDOW_MS;
    this.failures = this.failures.filter((at) => at > cutoff);
    return this.failures.length >= FAIL_LIMIT;
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    });
    res.end(JSON.stringify(body));
  }

  private body(req: IncomingMessage, limit = MAX_BODY): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
        chunks.push(chunk);
      });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); } catch { reject(new Error('bad json')); } });
      req.on('error', reject);
    });
  }

  private matchesStaticToken(token: string): boolean {
    const configured = this.deps.accessToken;
    return configured !== undefined && configured !== '' && token !== '' && safeEqual(token, configured);
  }

  private authorised(req: IncomingMessage): Session | undefined {
    this.prune();
    const header = req.headers.authorization ?? '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (bearer !== '') {
      const session = this.sessions.get(sha(bearer));
      if (session !== undefined) {
        session.lastSeen = this.now();
        return session;
      }
      if (this.matchesStaticToken(bearer)) {
        return { hash: 'static', lastSeen: this.now(), label: (req.headers['user-agent'] ?? 'Remote').slice(0, 80) };
      }
    }
    const apiKeyHeader = req.headers['x-api-key'];
    if (typeof apiKeyHeader === 'string' && apiKeyHeader !== '' && this.matchesStaticToken(apiKeyHeader)) {
      return { hash: 'static', lastSeen: this.now(), label: (req.headers['user-agent'] ?? 'Remote').slice(0, 80) };
    }
    return undefined;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://local');
    if (req.method === 'GET' && url.pathname === '/api/health') {
      this.send(res, 200, { ok: true, mode: this.deps.allowFullRpc === true ? 'headless' : 'desktop' });
      return;
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const nonce = randomBytes(16).toString('base64');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'SAMEORIGIN',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
      });
      res.end(mobilePage(nonce));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      if (this.limited()) { this.send(res, 429, { error: 'Too many attempts.' }); return; }
      if (this.authorised(req) === undefined) { this.failures.push(this.now()); this.send(res, 401, { error: 'Unauthorized.' }); return; }
      this.send(res, 200, { ok: true, value: await this.hostStatus() });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/remote/events') {
      if (this.deps.allowFullRpc !== true) { this.send(res, 403, { error: 'Remote control is only enabled in headless mode.' }); return; }
      if (this.limited()) { this.send(res, 429, { error: 'Too many attempts.' }); return; }
      if (this.authorised(req) === undefined) { this.failures.push(this.now()); this.send(res, 401, { error: 'Unauthorized.' }); return; }
      this.handleRemoteEvents(req, res);
      return;
    }
    if (url.pathname.startsWith('/api/mem0/')) {
      if (this.deps.allowFullRpc !== true) { this.send(res, 403, { error: 'Shared memory proxy is only enabled in headless mode.' }); return; }
      if (this.limited()) { this.send(res, 429, { error: 'Too many attempts.' }); return; }
      // /api/mem0/health can be probed by Mem0Client.test() without an API key;
      // all other /api/mem0/* routes require Bearer or X-API-Key authentication.
      if (url.pathname !== '/api/mem0/health' && this.authorised(req) === undefined) {
        this.failures.push(this.now());
        this.send(res, 401, { error: 'Unauthorized.' });
        return;
      }
      this.proxyMem0(req, res, url);
      return;
    }
    if (url.pathname.startsWith('/w/')) { this.proxy(req, res, url); return; }
    if (req.method === 'GET' && url.pathname.startsWith('/v/')) { this.visual(res, url); return; }
    if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) { this.send(res, 404, { error: 'Not found.' }); return; }
    // Same-origin calls only: a page on another site can't drive the API.
    const origin = req.headers.origin;
    if (origin !== undefined && new URL(origin).host !== req.headers.host) { this.send(res, 403, { error: 'Not allowed.' }); return; }
    const upload = url.pathname === '/api/upload';
    if (!upload && !(req.headers['content-type'] ?? '').startsWith('application/json')) { this.send(res, 415, { error: 'Send JSON.' }); return; }

    if (url.pathname === '/api/pair') {
      if (this.limited()) { this.send(res, 429, { error: 'Too many attempts. Wait a minute and try again.' }); return; }
      let code = '';
      try { const body = await this.body(req) as { code?: unknown } | null; code = typeof body?.code === 'string' ? body.code : ''; } catch { this.send(res, 400, { error: 'Bad request.' }); return; }
      const pairing = this.pairCode;
      const validPair = pairing !== undefined && pairing.expires >= this.now() && code !== '' && safeEqual(code, pairing.code);
      const validStatic = this.matchesStaticToken(code);
      if (!validPair && !validStatic) {
        this.failures.push(this.now());
        this.send(res, 401, { error: 'Invalid or expired code. Generate a new code or enter your access token.' });
        return;
      }
      if (validPair) this.pairCode = undefined; // single use
      this.prune();
      if (this.sessions.size >= MAX_DEVICES) {
        const oldest = [...this.sessions.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
        if (oldest !== undefined) this.sessions.delete(oldest[0]);
      }
      const token = randomBytes(32).toString('hex');
      this.sessions.set(sha(token), { hash: sha(token), lastSeen: this.now(), label: (req.headers['user-agent'] ?? 'Client').slice(0, 80) });
      this.send(res, 200, { token });
      return;
    }

    if (this.limited()) { this.send(res, 429, { error: 'Too many attempts.' }); return; }
    const session = this.authorised(req);
    if (session === undefined) { this.failures.push(this.now()); this.send(res, 401, { error: 'Signed out. Scan the QR code or enter your access token.' }); return; }
    if (upload) { await this.upload(req, res, url); return; }
    const limit = url.pathname === '/api/remote/rpc' ? MAX_REMOTE_RPC_BODY
      : url.pathname === '/api/file' || url.pathname === '/api/preview' ? MAX_FILE_BODY
        : MAX_BODY;
    let body: unknown;
    try { body = await this.body(req, limit); } catch { this.send(res, 400, { error: 'Bad request.' }); return; }

    switch (url.pathname) {
      case '/api/remote/rpc': {
        if (this.deps.allowFullRpc !== true) { this.send(res, 403, { error: 'Remote control is only enabled in headless mode.' }); return; }
        const call = body as { channel?: unknown; payload?: unknown } | null;
        const channel = typeof call?.channel === 'string' ? call.channel : '';
        if (channel === '' || REMOTE_BLOCKED_CHANNELS.has(channel)) {
          this.send(res, 200, { ok: false, error: { code: 'handler_error', message: `Action "${channel}" requires the desktop app.`, channel } });
          return;
        }
        const payload = call?.payload === undefined ? undefined : decodeRpcValue(call.payload);
        const result = await this.deps.invoke(channel, payload);
        this.send(res, 200, encodeRpcValue(result));
        return;
      }
      case '/api/status': {
        this.send(res, 200, { ok: true, value: await this.hostStatus() });
        return;
      }
      case '/api/rpc': {
        const call = body as { channel?: unknown; payload?: unknown } | null;
        const channel = typeof call?.channel === 'string' ? call.channel : '';
        if (!PHONE_CHANNELS.has(channel)) { this.send(res, 403, { error: 'That isn’t available from the phone.' }); return; }
        let payload = call?.payload;
        // A phone can approve once, never grant a standing approval.
        const stripped = STRIPPED_FIELDS[channel];
        if (stripped !== undefined && payload !== null && typeof payload === 'object') {
          const rest = { ...(payload as Record<string, unknown>) };
          for (const field of stripped) delete rest[field];
          payload = rest;
        }
        const result = await this.deps.invoke(channel, payload === null ? undefined : payload);
        const value = result.ok && channel === 'chat.get' ? phoneChatVisuals(result.value, this.registerVisual) : result.ok ? result.value : undefined;
        this.send(res, 200, result.ok ? { ok: true, value } : { ok: false, error: result.error.message });
        return;
      }
      case '/api/thread': {
        const threadId = (body as { threadId?: unknown } | null)?.threadId;
        if (typeof threadId !== 'string') { this.send(res, 400, { error: 'Bad request.' }); return; }
        this.send(res, 200, { ok: true, value: await this.threadView(threadId) });
        return;
      }
      case '/api/task': {
        const id = (body as { id?: unknown } | null)?.id;
        if (typeof id !== 'string') { this.send(res, 400, { error: 'Bad request.' }); return; }
        const task = await this.call<Task>('task.get', { id });
        this.send(res, 200, { ok: true, value: task === undefined ? null : await this.turnView(task) });
        return;
      }
      case '/api/screenshot': {
        const reqBody = body as { ref?: unknown; taskId?: unknown } | null;
        if (typeof reqBody?.ref !== 'string' || reqBody.ref.trim() === '') { this.send(res, 400, { error: 'Bad request.' }); return; }
        const ref = reqBody.ref.trim();
        const payload = /^[a-f0-9]{64}$/.test(ref)
          ? { hash: ref }
          : { path: ref, ...(typeof reqBody.taskId === 'string' ? { taskId: reqBody.taskId } : {}) };
        const shot = await this.call<{ dataUrl?: string; dataBase64?: string; mimeType?: string }>('desk.screenshot', payload);
        if (shot === undefined) { this.send(res, 404, { error: 'Screenshot unavailable.' }); return; }
        this.send(res, 200, { ok: true, value: shot });
        return;
      }
      case '/api/file':
      case '/api/preview': {
        try {
          const file = await this.fileFor(body);
          if (url.pathname === '/api/file') {
            res.writeHead(200, {
              'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
              'Content-Disposition': 'attachment', 'X-File-Name': encodeURIComponent(file.fileName), 'X-File-Type': file.mimeType,
            });
            res.end(Buffer.from(file.dataBase64, 'base64'));
            return;
          }
          const preview = await this.deps.invoke('artifact.preview', { fileName: file.fileName, dataBase64: file.dataBase64 });
          if (!preview.ok) { this.send(res, 200, { ok: false, error: preview.error.message }); return; }
          const shown = preview.value as FilePreview;
          // A Markdown file renders with the same parser as replies.
          const value = shown.format === 'markdown' ? { ...shown, html: phoneMarkdown(shown.markdown) } : shown;
          this.send(res, 200, { ok: true, value: { fileName: file.fileName, mimeType: file.mimeType, preview: value } });
        } catch (error) {
          this.send(res, 400, { error: error instanceof Error ? error.message : 'That file could not be opened.' });
        }
        return;
      }
      case '/api/work':
        this.send(res, 200, { ok: true, value: await this.work(typeof (body as { workspaceId?: unknown } | null)?.workspaceId === 'string' ? (body as { workspaceId: string }).workspaceId : undefined) });
        return;
      case '/api/tier': {
        const call = body as { key?: unknown; action?: unknown; until?: unknown } | null;
        const result = await this.tier(typeof call?.key === 'string' ? call.key : '', call?.action, typeof call?.until === 'string' ? call.until : undefined);
        this.send(res, result === true ? 200 : 400, result === true ? { ok: true, value: true } : { error: result });
        return;
      }
      case '/api/watch': {
        const reqBody = body as { agentId?: unknown; groupId?: unknown; flowId?: unknown } | null;
        let sandboxKey: string | undefined;
        let endpoint: SandboxEndpointLike | undefined;
        if (typeof reqBody?.agentId === 'string') {
          sandboxKey = reqBody.agentId;
          endpoint = this.deps.sandboxEndpoint?.(sandboxKey);
        } else if (typeof reqBody?.flowId === 'string') {
          sandboxKey = `group-flow-${reqBody.flowId}`;
          endpoint = this.deps.sandboxEndpoint?.(sandboxKey);
        } else if (typeof reqBody?.groupId === 'string') {
          const sharedKey = `group-${reqBody.groupId}`;
          endpoint = this.deps.sandboxEndpoint?.(sharedKey);
          if (endpoint !== undefined) {
            sandboxKey = sharedKey;
          } else {
            // Groups whose members run independently use each member's own sandbox.
            const groupInfo = await this.call<{ groups?: Array<{ id: string; agentIds: string[] }> }>('agents.group.list');
            const group = groupInfo?.groups?.find((item) => item.id === reqBody.groupId);
            for (const memberId of group?.agentIds ?? []) {
              const memberEndpoint = this.deps.sandboxEndpoint?.(memberId);
              if (memberEndpoint !== undefined) {
                sandboxKey = memberId;
                endpoint = memberEndpoint;
                break;
              }
            }
          }
        }
        if (sandboxKey === undefined || endpoint === undefined) { this.send(res, 409, { error: 'That sandbox isn’t running right now. It starts when the agent begins a task.' }); return; }
        const token = randomBytes(24).toString('hex');
        this.watches.set(token, { agentId: sandboxKey, session: session.hash, expires: this.now() + WATCH_MS });
        const path = `w/${token}/websockify`;
        this.send(res, 200, { ok: true, value: { src: `/w/${token}/vnc/index.html?autoconnect=true&resize=scale&reconnect=true&path=${encodeURIComponent(path)}` } });
        return;
      }
      default:
        this.send(res, 404, { error: 'Not found.' });
    }
  }

  // ---- charts and diagrams -----------------------------------------------------------
  // A phone frame loads /v/<id>: no session header (frames can't send one), so
  // the id is the capability. It is an HMAC under a key that never leaves this
  // process, and only serves while some phone is signed in. The page runs in
  // an opaque-origin sandbox under a nonce-only script policy.

  private visual(res: ServerResponse, url: URL): void {
    this.prune();
    const notFound = (): void => { res.writeHead(404, { 'Cache-Control': 'no-store' }).end(); };
    if (this.sessions.size === 0) { notFound(); return; }
    if (url.pathname === '/v/mermaid.js') {
      const file = mermaidScript();
      if (file === undefined) { notFound(); return; }
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' });
      createReadStream(file).on('error', () => { res.destroy(); }).pipe(res);
      return;
    }
    const id = /^\/v\/([0-9a-f]{40})$/.exec(url.pathname)?.[1];
    const visual = id === undefined ? undefined : this.visuals.get(id);
    if (id === undefined || visual === undefined) { notFound(); return; }
    const nonce = randomBytes(16).toString('base64');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
    });
    res.end(visualDocument(id, visual, url.searchParams.get('d') === '1', nonce));
  }

  // ---- files agents handed back -----------------------------------------------------

  /**
   * The bytes of one file: a stored task output (task + artifact id), or one
   * generated from an artifact block the agent wrote in its reply (the raw
   * block text, as the desktop generates it).
   */
  private async fileFor(body: unknown): Promise<FileBytes> {
    const request = body as { taskId?: unknown; artifactId?: unknown; raw?: unknown } | null;
    if (typeof request?.taskId === 'string' && typeof request.artifactId === 'string') {
      const result = await this.deps.invoke('task.artifactFile', { taskId: request.taskId, artifactId: request.artifactId });
      if (!result.ok) throw new Error(result.error.message);
      return result.value as FileBytes;
    }
    if (typeof request?.raw === 'string') {
      const spec = parseArtifactSpec(request.raw);
      if (spec === null) throw new Error('That file isn’t finished yet.');
      if (spec.kind === 'video') throw new Error('Videos are made in the Mac app. Open this chat there to watch it.');
      const result = await this.deps.invoke('artifact.generate', { spec, images: {} });
      if (!result.ok) throw new Error(result.error.message);
      return result.value as FileBytes;
    }
    throw new Error('Bad request.');
  }

  // ---- uploads ---------------------------------------------------------------

  /** A photo or file from the phone, stored like a desktop attachment. */
  private async upload(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const name = (url.searchParams.get('name') ?? 'file').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 120) || 'file';
    const type = (url.searchParams.get('type') ?? 'application/octet-stream').slice(0, 120);
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        req.on('data', (chunk: Buffer) => { size += chunk.length; if (size > MAX_ATTACHMENT_BYTES) { reject(new Error('too large')); req.destroy(); return; } chunks.push(chunk); });
        req.on('end', () => { resolve(); });
        req.on('error', reject);
      });
    } catch { this.send(res, 413, { error: 'That file is over the 25 MB limit.' }); return; }
    if (size === 0) { this.send(res, 400, { error: 'The file is empty.' }); return; }
    const result = await this.deps.invoke('attachment.ingestBytes', { name, mimeType: type, bytes: new Uint8Array(Buffer.concat(chunks)) });
    this.send(res, 200, result.ok ? { ok: true, value: result.value } : { ok: false, error: result.error.message });
  }

  // ---- the work list -----------------------------------------------------------

  private async call<T>(channel: string, payload?: unknown): Promise<T | undefined> {
    const result = await this.deps.invoke(channel, payload);
    return result.ok ? result.value as T : undefined;
  }

  /**
   * Recent tasks across projects, plus every agent chat: those live in a hidden
   * workspace and in whichever project a chat was started in, so older ones
   * fall outside "the latest 300 tasks" and are fetched by their thread.
   */
  private async loadTasks(agentThreads: Record<string, string>): Promise<Task[]> {
    const recent = (await this.call<Task[]>('task.list', { limit: 300 })) ?? [];
    const byId = new Map(recent.map((task) => [task.id, task]));
    const present = new Set(recent.map((task) => threadKey(task)));
    const hidden = await this.call<string>('agents.workspace');
    const fromHidden = hidden === undefined ? [] : (await this.call<Task[]>('task.list', { workspaceId: hidden, limit: 400 })) ?? [];
    for (const task of fromHidden) { byId.set(task.id, task); present.add(threadKey(task)); }
    const missing = Object.keys(agentThreads).filter((key) => !present.has(key)).slice(0, 80);
    const threads = await Promise.all(missing.map((key) => this.call<Task[]>('task.thread', { threadId: key })));
    for (const list of threads) for (const task of list ?? []) byId.set(task.id, task);
    return [...byId.values()];
  }

  /** Threads in the same tiers as the desktop's Work board, plus agent chats. */
  private async work(workspaceId?: string): Promise<unknown> {
    const [approvals = [], questions = [], agentThreads = {}, workspaces = [], groupInfo, childKeys = [], archivedRaw] = await Promise.all([
      this.call<Array<{ taskId: string; status: string }>>('approval.list'),
      this.call<Array<{ taskId: string; status: string }>>('question.list'),
      this.call<Record<string, string>>('agents.sandbox.threads'),
      this.call<Array<{ id: string; name: string }>>('workspace.list'),
      this.call<{ groupThreads?: Record<string, string> }>('agents.group.list'),
      this.call<string[]>('delegation.childKeys'),
      this.call<unknown>('settings.get', { key: 'projects.archived', scope: 'global' }),
    ]);
    const tasks = await this.loadTasks(agentThreads);
    const inGroup = groupInfo?.groupThreads ?? {};
    const delegatedChildSet = new Set(childKeys);
    const archivedSet = new Set(Array.isArray(archivedRaw) ? archivedRaw.filter((v): v is string => typeof v === 'string') : []);
    const prefs = this.deps.tiers?.get() ?? {};
    const byTask = new Map(tasks.map((task) => [task.id, threadKey(task)]));
    const waiting = new Set(approvals.filter((a) => a.status === 'pending').map((a) => byTask.get(a.taskId) ?? a.taskId));
    const asking = new Set(questions.filter((q) => q.status === 'pending').map((q) => byTask.get(q.taskId) ?? q.taskId));
    const all = groupThreads(tasks)
      .filter((thread) => !delegatedChildSet.has(thread.key) && !archivedSet.has(thread.root.workspaceId))
      .filter((thread) => workspaceId === undefined || thread.root.workspaceId === workspaceId)
      .sort((a, b) => b.latest.updatedAt.localeCompare(a.latest.updatedAt));
    const project = new Map(workspaces.map((w) => [w.id, w.name]));
    const signals = (key: string) => ({ hasPendingApproval: waiting.has(key), hasPendingQuestion: asking.has(key) });
    const groups = groupThreadsByTier(all.filter((thread) => agentThreads[thread.key] === undefined), prefs, (thread) => signals(thread.key));
    const row = (thread: (typeof all)[number]): Record<string, unknown> => {
      const info = classifyThreadTier(thread, prefs[thread.key], signals(thread.key));
      return {
        key: thread.key, title: threadTitle(thread.root), state: thread.latest.state, working: isWorkingState(thread.latest.state),
        updatedAt: thread.latest.updatedAt, project: project.get(thread.root.workspaceId), turns: thread.tasks.length,
        ...(info.attentionLabel !== undefined ? { label: info.attentionLabel } : {}),
        ...(info.tier === 'snoozed' && prefs[thread.key]?.snoozedUntil !== undefined ? { until: prefs[thread.key]!.snoozedUntil } : {}),
        ...(thread.root.prUrl !== undefined ? { pr: thread.root.prUrl } : {}),
      };
    };
    return {
      groups: groups.map((group) => ({ id: group.id, label: group.label, threads: group.threads.map(row) })),
      agentChats: all.filter((thread) => agentThreads[thread.key] !== undefined && inGroup[thread.key] === undefined).map((thread) => ({ ...row(thread), agentId: agentThreads[thread.key] })),
      waiting: waiting.size + asking.size,
    };
  }

  /** Settle, snooze or restore a thread, the way the desktop does. */
  private async tier(key: string, action: unknown, until: string | undefined): Promise<true | string> {
    const tiers = this.deps.tiers;
    if (tiers === undefined || !/^[\w-]{1,64}$/.test(key)) return 'Unknown thread.';
    if (action === 'clear') { tiers.put(key, undefined); return true; }
    const tasks = await this.loadTasks((await this.call<Record<string, string>>('agents.sandbox.threads')) ?? {});
    const thread = groupThreads(tasks).find((t) => t.key === key);
    if (thread === undefined) return 'That thread no longer exists.';
    const seenUpdatedAt = thread.latest.updatedAt;
    if (action === 'settle') { tiers.put(key, { mode: 'settled', seenUpdatedAt } satisfies ThreadTierPref); return true; }
    if (action === 'snooze') {
      if (until !== undefined && (Number.isNaN(Date.parse(until)) || Date.parse(until) <= this.now())) return 'Pick a time in the future.';
      tiers.put(key, { mode: 'snoozed', seenUpdatedAt, ...(until !== undefined ? { snoozedUntil: new Date(until).toISOString() } : {}) });
      return true;
    }
    return 'Unknown action.';
  }

  // ---- watching an agent's sandbox -------------------------------------------------
  // The phone sees the sandbox's desktop through this server: the sandbox's own
  // address and API key stay on the Mac. A watch link is random, expires, and
  // dies with the phone's session.

  private watchFor(path: string): { endpoint: SandboxEndpointLike; rest: string } | undefined {
    const match = /^\/w\/([0-9a-f]{48})(\/.*)?$/.exec(path);
    if (match === null) return undefined;
    const watch = this.watches.get(match[1]!);
    const sessionValid = watch !== undefined && (watch.session === 'static' ? (this.deps.accessToken?.trim() ?? '') !== '' : this.sessions.has(watch.session));
    if (watch === undefined || watch.expires < this.now() || !sessionValid) return undefined;
    watch.expires = this.now() + WATCH_MS;
    const endpoint = this.deps.sandboxEndpoint?.(watch.agentId);
    return endpoint === undefined ? undefined : { endpoint, rest: match[2] ?? '/' };
  }

  private proxyHeaders(req: IncomingMessage, endpoint: SandboxEndpointLike): Record<string, string | string[] | undefined> {
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: new URL(endpoint.baseUrl).host, 'x-aio-api-key': endpoint.apiKey };
    for (const name of ['cookie', 'authorization', 'origin', 'referer']) delete headers[name];
    return headers;
  }

  /**
   * The upstream request for a watch path. Scheme, host and port always come
   * from the sandbox's own base URL; the phone only picks the path and query.
   * Resolving the phone's path against the base (`new URL(rest, base)`) would
   * let `//other.host/…` redirect the request, API key included, off the Mac.
   */
  private sandboxTarget(endpoint: SandboxEndpointLike, rest: string, search: string): URL {
    const base = new URL(endpoint.baseUrl);
    const target = new URL(base.origin);
    const prefix = base.pathname.replace(/\/+$/, '');
    target.pathname = `${prefix}/${rest.replace(/^\/+/, '')}`;
    target.search = search;
    if (target.origin !== base.origin) throw new Error('Sandbox target escaped its origin.');
    return target;
  }

  private proxy(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const found = this.watchFor(url.pathname);
    if (found === undefined || req.method !== 'GET') { res.writeHead(404).end(); return; }
    const target = this.sandboxTarget(found.endpoint, found.rest, url.search);
    const upstream = httpRequest({
      protocol: target.protocol, hostname: target.hostname, port: target.port, path: `${target.pathname}${target.search}`,
      method: 'GET', headers: this.proxyHeaders(req, found.endpoint),
    }, (reply) => {
      const headers = { ...reply.headers };
      delete headers['x-frame-options']; delete headers['content-security-policy']; delete headers['set-cookie'];
      headers['cache-control'] = 'no-store';
      res.writeHead(reply.statusCode ?? 502, headers);
      reply.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    upstream.end();
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url ?? '/', 'http://local');
    const found = this.watchFor(url.pathname);
    if (found === undefined) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    const target = this.sandboxTarget(found.endpoint, found.rest, url.search);
    target.searchParams.set('api_key', found.endpoint.apiKey);
    const upstream = httpRequest({
      protocol: target.protocol, hostname: target.hostname, port: target.port, path: `${target.pathname}${target.search}`,
      method: 'GET', headers: this.proxyHeaders(req, found.endpoint),
    });
    upstream.on('upgrade', (reply, remote, remoteHead) => {
      const lines = [`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}`];
      for (let i = 0; i < reply.rawHeaders.length; i += 2) lines.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`);
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (remoteHead.length > 0) socket.write(remoteHead);
      if (head.length > 0) remote.write(head);
      remote.pipe(socket); socket.pipe(remote);
      const close = (): void => { remote.destroy(); socket.destroy(); };
      remote.on('error', close); socket.on('error', close); remote.on('close', close); socket.on('close', close);
    });
    upstream.on('response', () => { socket.destroy(); });
    upstream.on('error', () => { socket.destroy(); });
    upstream.end();
  }

  // ---- conversations -----------------------------------------------------------------

  private async turnView(task: Task): Promise<Turn> {
    const details = await this.call<TaskDetails>('task.details', { id: task.id });
    const items = details === undefined ? [] : buildTimeline(task, details);
    const messages: Turn['messages'] = [];
    const screenshots: TurnShot[] = [];
    const seenShots = new Set<string>();
    for (const item of items) {
      if (item.kind === 'user') messages.push({ role: 'user', text: phoneUserText(item.text), at: item.at });
      else if (item.kind === 'assistant') { const text = phoneVisuals(item.text, this.registerVisual); messages.push({ role: 'agent', text, html: phoneMarkdown(text), at: item.at }); }
      else if (item.kind === 'error') messages.push({ role: 'error', text: item.text, at: item.at });
      else if (item.kind === 'delegation') {
        messages.push({
          role: 'delegation',
          delegationId: item.delegationId,
          childTaskId: item.childTaskId,
          childThreadKey: item.childThreadKey,
          title: item.title,
          roleName: item.role,
          ...(item.agentName !== undefined ? { agentName: item.agentName } : {}),
          ...(item.model !== undefined ? { model: item.model } : {}),
          isolation: item.isolation,
          at: item.at,
        });
      } else if (item.kind === 'work') {
        for (const entry of item.entries) {
          for (const hash of entry.screenshots ?? []) {
            if (!seenShots.has(hash)) {
              seenShots.add(hash);
              screenshots.push({ ref: hash, label: entry.label || 'Screenshot' });
            }
          }
          if (entry.imagePath && !seenShots.has(entry.imagePath)) {
            seenShots.add(entry.imagePath);
            screenshots.push({ ref: entry.imagePath, label: entry.label || 'Image' });
          }
        }
      }
    }
    const working = isWorkingState(task.state);
    const activity = working ? latestActivity(items)?.label : undefined;
    const files = (details?.artifacts ?? []).filter((artifact) => artifact.name !== undefined && artifact.name !== '')
      .map((artifact): TurnFile => ({ id: artifact.id, name: artifact.name!, ...(artifact.mimeType !== undefined ? { mimeType: artifact.mimeType } : {}), ...(artifact.sizeBytes !== undefined ? { sizeBytes: artifact.sizeBytes } : {}) }));
    return {
      id: task.id, state: task.state, working, createdAt: task.createdAt,
      ...(activity !== undefined ? { activity } : {}),
      files,
      ...(screenshots.length > 0 ? { screenshots } : {}),
      messages,
    };
  }

  /** A thread as plain turns for the phone: what was asked, what came back, plus subagents & inline approvals/questions. */
  private async threadView(threadId: string): Promise<{
    turns: Turn[];
    workspaceId: string | null;
    lineage?: DelegationLineage;
    steerInPlace?: boolean;
    pendingApprovals?: unknown[];
    pendingQuestions?: unknown[];
  }> {
    const list = await this.call<Task[]>('task.thread', { threadId });
    const tasks = (list ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const taskIds = new Set(tasks.map((t) => t.id));
    const latest = tasks[tasks.length - 1];
    const [turns, lineage, steerSupport, approvals = [], questions = []] = await Promise.all([
      Promise.all(tasks.map((task) => this.turnView(task))),
      this.call<DelegationLineage>('delegation.list', { threadKey: threadId }),
      latest !== undefined && isWorkingState(latest.state)
        ? this.call<{ inPlace: boolean }>('task.steerSupport', { taskId: latest.id })
        : Promise.resolve(undefined),
      this.call<Array<{ taskId: string; status: string }>>('approval.list'),
      this.call<Array<{ taskId: string; status: string }>>('question.list'),
    ]);
    const pendingApprovals = approvals.filter((a) => a.status === 'pending' && taskIds.has(a.taskId));
    const pendingQuestions = questions.filter((q) => q.status === 'pending' && taskIds.has(q.taskId));
    return {
      turns,
      workspaceId: tasks[0]?.workspaceId ?? null,
      ...(lineage !== undefined ? { lineage } : {}),
      ...(steerSupport !== undefined ? { steerInPlace: steerSupport.inPlace } : {}),
      ...(pendingApprovals.length > 0 ? { pendingApprovals } : {}),
      ...(pendingQuestions.length > 0 ? { pendingQuestions } : {}),
    };
  }

  // ---- remote host status & SSE stream -----------------------------------------------

  private proxyMem0(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const endpoint = this.deps.mem0Endpoint?.();
    if (endpoint === undefined) {
      this.send(res, 503, { error: 'Mem0 is not configured on this host.' });
      return;
    }
    let base: URL;
    try {
      base = new URL(endpoint.url);
    } catch {
      this.send(res, 502, { error: 'Invalid Mem0 endpoint.' });
      return;
    }
    if (base.protocol !== 'http:' || !LOOPBACK_HOSTS.has(base.hostname)) {
      this.send(res, 403, { error: 'Mem0 proxy only targets loopback endpoints.' });
      return;
    }
    const targetPath = url.pathname.slice('/api/mem0'.length) || '/';
    if (!ALLOWED_MEM0_PATH.test(targetPath)) {
      this.send(res, 400, { error: 'Unsupported Mem0 endpoint path.' });
      return;
    }
    const safeSearch = url.searchParams.toString();
    const requestPath = safeSearch !== '' ? `${targetPath}?${safeSearch}` : targetPath;
    const headers: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: base.host,
      'x-api-key': endpoint.apiKey,
    };
    delete headers.authorization;
    const upstream = httpRequest({
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port,
      path: requestPath,
      method: req.method ?? 'GET',
      headers,
    }, (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    });
    upstream.on('error', () => { this.send(res, 502, { error: 'Mem0 service is offline on this host.' }); });
    req.pipe(upstream);
  }

  private handleRemoteEvents(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write(': connected\n\n');
    this.sseClients.add(res);
    if (this.sseHeartbeat === undefined) {
      this.sseHeartbeat = setInterval(() => {
        for (const client of this.sseClients) {
          if (client.writableEnded || client.destroyed) { this.sseClients.delete(client); continue; }
          try { client.write(': ping\n\n'); } catch { this.sseClients.delete(client); }
        }
        if (this.sseClients.size === 0 && this.sseHeartbeat !== undefined) {
          clearInterval(this.sseHeartbeat);
          this.sseHeartbeat = undefined;
        }
      }, SSE_HEARTBEAT_MS);
      this.sseHeartbeat.unref?.();
    }
    const cleanup = (): void => { this.sseClients.delete(res); };
    req.once('close', cleanup);
    res.once('close', cleanup);
  }

  private async hostStatus(): Promise<Record<string, unknown>> {
    const [activeTasks = [], approvals = [], questions = [], adapters = []] = await Promise.all([
      this.call<Task[]>('task.listActive'),
      this.call<Array<{ status: string }>>('approval.list'),
      this.call<Array<{ status: string }>>('question.list'),
      this.call<Array<{ id: string; name: string; available: boolean }>>('registry.listAdapters'),
    ]);
    return {
      hostname: osHostname(),
      platform: osPlatform(),
      arch: osArch(),
      nodeVersion: process.version,
      uptimeSec: Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000)),
      mode: this.deps.allowFullRpc === true ? 'headless' : 'desktop',
      devices: this.devices,
      remoteClients: this.sseClients.size,
      activeTasks: activeTasks.filter((t) => isWorkingState(t.state) || t.state === 'WAITING_FOR_APPROVAL').length,
      pendingApprovals: approvals.filter((a) => a.status === 'pending').length,
      pendingQuestions: questions.filter((q) => q.status === 'pending').length,
      adapters: adapters.map((a) => ({ id: a.id, name: a.name, available: a.available })),
    };
  }
}
