import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WebContents } from 'electron';
import { isEventChannel, type IpcResult } from '@shared/ipc-contract';
import { decodeRpcValue, encodeRpcValue } from '@shared/rpc-codec';
import type { RemoteConductorActive, RemoteConductorProfile, RemoteConductorState, RemoteMcpSyncResult } from '@shared/remote-conductor';
import type { CliMcpAddInput } from '@shared/cli-mcp';
import type { IpcRouter } from '../ipc/router';
import { openRemoteSandboxViewer } from '../sandbox/sandbox-viewer';

// Connects the local Conductor desktop app to a remote headless Conductor
// server (over ngrok or direct HTTP). While connected, the local IpcRouter
// forwards all non-local IPC calls to the remote host and relays its live SSE
// events straight to the renderer.

interface StoredProfile extends RemoteConductorProfile {
  token: string;
}

interface RemoteStatusPayload {
  hostname?: string;
  platform?: string;
  mode?: string;
}

const DEFAULT_HEADERS = {
  'ngrok-skip-browser-warning': 'true',
  'User-Agent': 'Conductor-Desktop',
};

export function parseRemoteTarget(rawUrl: string, explicitToken?: string): { baseUrl: string; pairCode?: string; token?: string } {
  const trimmed = rawUrl.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('Enter a valid URL (for example, https://your-host.ngrok-free.app).');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  const hash = parsed.hash.replace(/^#/, '');
  const pairMatch = /(?:^|&)pair=([^&]+)/.exec(hash);
  const tokenMatch = /(?:^|&)token=([^&]+)/.exec(hash);
  const baseUrl = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  const pairCode = pairMatch?.[1] !== undefined ? decodeURIComponent(pairMatch[1]) : undefined;
  const fragmentToken = tokenMatch?.[1] !== undefined ? decodeURIComponent(tokenMatch[1]) : undefined;
  const token = explicitToken?.trim() || fragmentToken;
  return {
    baseUrl,
    ...(pairCode !== undefined ? { pairCode } : {}),
    ...(token !== undefined && token !== '' ? { token } : {}),
  };
}

export interface RemoteConductorHooks {
  openExternal?: (url: string) => Promise<void>;
  localMarketplace?: (search?: string) => Promise<unknown>;
  resolveMarketplaceInstall?: (entryId: string) => Promise<{ name: string; endpoint: string }>;
  localPortableMcp?: () => Promise<CliMcpAddInput[]>;
}

export class RemoteConductorService {
  private profiles: StoredProfile[] = [];
  private active: RemoteConductorActive | null = null;
  private activeToken: string | undefined;
  private sseAbort: AbortController | undefined;
  private sseTimer: ReturnType<typeof setTimeout> | undefined;
  private getWebContents: () => WebContents | null = () => null;
  private readonly fetchImpl: typeof fetch;
  private readonly hooks: RemoteConductorHooks;

  constructor(
    private readonly filePath: string,
    private readonly router: IpcRouter,
    fetchImpl: typeof fetch = fetch,
    hooks: RemoteConductorHooks = {},
  ) {
    this.fetchImpl = fetchImpl;
    this.hooks = hooks;
    this.load();
  }

  setWebContentsResolver(resolver: () => WebContents | null): void {
    this.getWebContents = resolver;
  }

  status(): RemoteConductorState {
    return {
      active: this.active !== null ? { ...this.active } : null,
      profiles: this.profiles.map(({ token: _ignored, ...pub }) => pub),
    };
  }

  async connect(input: {
    name?: string | undefined;
    url: string;
    token?: string | undefined;
    sshHost?: string | undefined;
    sshPort?: number | undefined;
    sshKeyPath?: string | undefined;
  }): Promise<RemoteConductorState> {
    const parsed = parseRemoteTarget(input.url, input.token);
    let bearer = parsed.token;

    // If a one-time pairing code was supplied, exchange it for a session token.
    if (parsed.pairCode !== undefined) {
      bearer = await this.exchangeCode(parsed.baseUrl, parsed.pairCode);
    }
    if (bearer === undefined || bearer === '') {
      throw new Error('Provide a pairing link (…/#pair=…) or an access token.');
    }

    // Verify connectivity & check remote host metadata.
    let info: RemoteStatusPayload;
    try {
      info = await this.fetchStatus(parsed.baseUrl, bearer);
    } catch (firstErr) {
      // If the user pasted a bare pairing code into the token field, try exchanging it.
      if (parsed.pairCode === undefined) {
        try {
          bearer = await this.exchangeCode(parsed.baseUrl, bearer);
          info = await this.fetchStatus(parsed.baseUrl, bearer);
        } catch {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    if (info.mode !== undefined && info.mode !== 'headless') {
      throw new Error('That Conductor instance is running in phone-only mode. Start it in headless mode (`npm run headless`) to control it from the desktop app.');
    }

    const now = new Date().toISOString();
    const existing = this.profiles.find((p) => p.url === parsed.baseUrl);
    let profile: StoredProfile;
    if (existing !== undefined) {
      existing.token = bearer;
      existing.lastConnectedAt = now;
      if (input.name !== undefined && input.name.trim() !== '') existing.name = input.name.trim();
      if (input.sshHost !== undefined && input.sshHost.trim() !== '') existing.sshHost = input.sshHost.trim();
      if (input.sshPort !== undefined) existing.sshPort = input.sshPort;
      if (input.sshKeyPath !== undefined && input.sshKeyPath.trim() !== '') existing.sshKeyPath = input.sshKeyPath.trim();
      profile = existing;
    } else {
      const defaultName = input.name?.trim() || info.hostname || new URL(parsed.baseUrl).hostname;
      profile = {
        id: randomUUID(),
        name: defaultName,
        url: parsed.baseUrl,
        token: bearer,
        ...(input.sshHost !== undefined && input.sshHost.trim() !== '' ? { sshHost: input.sshHost.trim() } : {}),
        ...(input.sshPort !== undefined ? { sshPort: input.sshPort } : {}),
        ...(input.sshKeyPath !== undefined && input.sshKeyPath.trim() !== '' ? { sshKeyPath: input.sshKeyPath.trim() } : {}),
        createdAt: now,
        lastConnectedAt: now,
      };
      this.profiles.unshift(profile);
    }
    this.save();
    this.activate(profile, info);
    return this.status();
  }

  /**
   * Save or update a provisioned remote host profile without hijacking the
   * active router mid-session (prevents stale renderer stores from mixing local
   * tasks with remote thread tiers). If the user is already connected to this
   * host (e.g. during Update & Redeploy), re-activates the connection cleanly.
   */
  saveProvisioned(input: {
    name: string;
    url: string;
    token: string;
    sshHost: string;
    sshPort?: number | undefined;
    sshKeyPath?: string | undefined;
  }): RemoteConductorProfile {
    const baseUrl = parseRemoteTarget(input.url).baseUrl;
    const now = new Date().toISOString();
    const existing = this.profiles.find((p) => p.sshHost === input.sshHost || p.url === baseUrl);
    let profile: StoredProfile;
    if (existing !== undefined) {
      existing.url = baseUrl;
      existing.token = input.token;
      existing.name = input.name.trim() || existing.name;
      existing.sshHost = input.sshHost;
      if (input.sshPort !== undefined) existing.sshPort = input.sshPort;
      if (input.sshKeyPath !== undefined && input.sshKeyPath.trim() !== '') existing.sshKeyPath = input.sshKeyPath.trim();
      profile = existing;
    } else {
      profile = {
        id: randomUUID(),
        name: input.name.trim() || input.sshHost,
        url: baseUrl,
        token: input.token,
        sshHost: input.sshHost,
        ...(input.sshPort !== undefined ? { sshPort: input.sshPort } : {}),
        ...(input.sshKeyPath !== undefined && input.sshKeyPath.trim() !== '' ? { sshKeyPath: input.sshKeyPath.trim() } : {}),
        createdAt: now,
      };
      this.profiles.unshift(profile);
    }
    this.save();
    if (this.active?.id === profile.id) {
      this.activate(profile, {});
    }
    const { token: _ignored, ...pub } = profile;
    return pub;
  }

  async connectSaved(id: string): Promise<RemoteConductorState> {
    const profile = this.profiles.find((p) => p.id === id);
    if (profile === undefined) throw new Error('Saved remote host not found.');
    const info = await this.fetchStatus(profile.url, profile.token);
    profile.lastConnectedAt = new Date().toISOString();
    this.save();
    this.activate(profile, info);
    return this.status();
  }

  disconnect(): RemoteConductorState {
    this.stopSse();
    this.active = null;
    this.activeToken = undefined;
    this.router.setRemoteProxy(undefined);
    return this.status();
  }

  remove(id: string): RemoteConductorState {
    if (this.active?.id === id) this.disconnect();
    this.profiles = this.profiles.filter((p) => p.id !== id);
    this.save();
    return this.status();
  }

  update(input: {
    id: string;
    name?: string | undefined;
    url?: string | undefined;
    token?: string | undefined;
    sshHost?: string | null | undefined;
    sshPort?: number | null | undefined;
    sshKeyPath?: string | null | undefined;
  }): RemoteConductorState {
    const profile = this.profiles.find((p) => p.id === input.id);
    if (profile === undefined) throw new Error('Saved remote host not found.');
    if (input.name !== undefined && input.name.trim() !== '') profile.name = input.name.trim();
    if (input.url !== undefined && input.url.trim() !== '') {
      profile.url = parseRemoteTarget(input.url).baseUrl;
    }
    if (input.token !== undefined && input.token.trim() !== '') profile.token = input.token.trim();
    if (input.sshHost !== undefined) {
      if (input.sshHost === null || input.sshHost.trim() === '') delete profile.sshHost;
      else profile.sshHost = input.sshHost.trim();
    }
    if (input.sshPort !== undefined) {
      if (input.sshPort === null) delete profile.sshPort;
      else profile.sshPort = input.sshPort;
    }
    if (input.sshKeyPath !== undefined) {
      if (input.sshKeyPath === null || input.sshKeyPath.trim() === '') delete profile.sshKeyPath;
      else profile.sshKeyPath = input.sshKeyPath.trim();
    }
    if (this.active?.id === profile.id) {
      this.active = {
        ...this.active,
        name: profile.name,
        url: profile.url,
        ...(profile.sshHost !== undefined ? { sshHost: profile.sshHost } : {}),
      };
    }
    this.save();
    return this.status();
  }

  /** Main-process-only lookup of a saved host's credentials (never exposed to renderer). */
  getCredentials(id: string): StoredProfile {
    const profile = this.profiles.find((p) => p.id === id);
    if (profile === undefined) throw new Error('Saved remote host not found.');
    return profile;
  }

  /** Invoke an RPC channel on any saved remote host without switching the active desktop router. */
  async callHost<T = unknown>(hostId: string, channel: string, payload?: unknown): Promise<T> {
    const profile = this.getCredentials(hostId);
    const res = await this.invokeRemote(profile.url, profile.token, channel, payload);
    if (!res.ok) throw new Error(res.error.message);
    return res.value as T;
  }

  /** Push portable MCP servers from this machine's local CLIs to a saved Cloud host. */
  async syncMcpToHost(id: string): Promise<RemoteMcpSyncResult> {
    const profile = this.profiles.find((p) => p.id === id);
    if (profile === undefined) throw new Error('Saved remote host not found.');
    const localServers = await (this.hooks.localPortableMcp?.() ?? Promise.resolve([]));
    const synced: string[] = [];
    const failed: Array<{ name: string; error: string }> = [];
    for (const server of localServers) {
      const res = await this.invokeRemote(profile.url, profile.token, 'mcp.cli.add', server);
      if (res.ok) synced.push(server.name);
      else failed.push({ name: server.name, error: res.error.message });
    }
    if (synced.length > 0) {
      await this.invokeRemote(profile.url, profile.token, 'mcp.cli.sync', undefined).catch(() => undefined);
    }
    return { synced, totalLocal: localServers.length, failed };
  }

  private activate(profile: StoredProfile, info: RemoteStatusPayload): void {
    this.stopSse();
    this.activeToken = profile.token;
    this.active = {
      id: profile.id,
      name: profile.name,
      url: profile.url,
      ...(profile.sshHost !== undefined ? { sshHost: profile.sshHost } : {}),
      connected: true,
      ...(info.hostname !== undefined ? { hostname: info.hostname } : {}),
      ...(info.platform !== undefined ? { platform: info.platform } : {}),
    };
    this.router.setRemoteProxy({
      invoke: (channel, payload) => this.invokeRemote(profile.url, profile.token, channel, payload),
    });
    this.startSse(profile.url, profile.token);
  }

  private async exchangeCode(baseUrl: string, code: string): Promise<string> {
    const res = await this.fetchImpl(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { ...DEFAULT_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({})) as { token?: string; error?: string };
    if (!res.ok || typeof data.token !== 'string' || data.token === '') {
      throw new Error(data.error ?? `Pairing failed (HTTP ${res.status}).`);
    }
    return data.token;
  }

  private async fetchStatus(baseUrl: string, token: string): Promise<RemoteStatusPayload> {
    const res = await this.fetchImpl(`${baseUrl}/api/status`, {
      method: 'GET',
      headers: { ...DEFAULT_HEADERS, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({})) as { ok?: boolean; value?: RemoteStatusPayload; error?: string };
    if (!res.ok || data.ok !== true || data.value === undefined) {
      throw new Error(data.error ?? `Could not reach remote host (HTTP ${res.status}).`);
    }
    return data.value;
  }

  private async invokeRemote(baseUrl: string, token: string, channel: string, payload: unknown): Promise<IpcResult<unknown>> {
    // Browse mcpservers.org locally (Electron Chromium bypasses bot-guard) while
    // installing and running the selected MCP server on the Cloud host.
    if (channel === 'mcp.marketplace' && this.hooks.localMarketplace !== undefined) {
      try {
        const search = (payload as { search?: string } | undefined)?.search;
        return { ok: true, value: await this.hooks.localMarketplace(search) };
      } catch (err) {
        return { ok: false, error: { code: 'handler_error', message: err instanceof Error ? err.message : String(err), channel } };
      }
    }
    if (channel === 'mcp.install' && this.hooks.resolveMarketplaceInstall !== undefined) {
      try {
        const entryId = (payload as { entryId?: string } | undefined)?.entryId;
        if (typeof entryId !== 'string' || entryId === '') {
          return { ok: false, error: { code: 'validation_failed', message: 'Missing marketplace entryId', channel } };
        }
        const resolved = await this.hooks.resolveMarketplaceInstall(entryId);
        const added = await this.invokeRemote(baseUrl, token, 'mcp.add', resolved);
        if (!added.ok) return added;
        const server = added.value as { id?: string; authentication?: { type?: string; status?: string } };
        if (server.authentication?.type === 'oauth' && server.authentication.status !== 'connected' && typeof server.id === 'string') {
          const oauth = await this.invokeRemote(baseUrl, token, 'mcp.oauth.start', { id: server.id });
          if (oauth.ok) return { ok: true, value: { server, oauth: oauth.value } };
        }
        return { ok: true, value: { server } };
      } catch (err) {
        return { ok: false, error: { code: 'handler_error', message: err instanceof Error ? err.message : String(err), channel } };
      }
    }
    // Live sandbox viewer: ask the remote host for a proxied `/w/<token>/vnc/...`
    // URL and open it locally in an isolated Electron BrowserWindow.
    if (channel === 'sandbox.viewer' || channel === 'sandbox.groupViewer' || channel === 'sandbox.flowViewer') {
      try {
        const res = await this.fetchImpl(`${baseUrl}/api/watch`, {
          method: 'POST',
          headers: { ...DEFAULT_HEADERS, 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload ?? {}),
        });
        const data = await res.json().catch(() => ({})) as { ok?: boolean; value?: { src?: string }; error?: string };
        if (!res.ok || data.ok !== true || typeof data.value?.src !== 'string') {
          return { ok: false, error: { code: 'handler_error', message: data.error ?? 'Sandbox is not running on the remote host.', channel } };
        }
        await openRemoteSandboxViewer(`${baseUrl}${data.value.src}`, this.active?.name ?? 'Remote Sandbox');
        return { ok: true, value: undefined };
      } catch (err) {
        return { ok: false, error: { code: 'handler_error', message: err instanceof Error ? err.message : String(err), channel } };
      }
    }
    try {
      const res = await this.fetchImpl(`${baseUrl}/api/remote/rpc`, {
        method: 'POST',
        headers: { ...DEFAULT_HEADERS, 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ channel, ...(payload !== undefined ? { payload: encodeRpcValue(payload) } : {}) }),
      });
      if (res.status === 401) {
        if (this.active !== null) this.active = { ...this.active, connected: false, error: 'Session expired. Reconnect to this remote host.' };
        return { ok: false, error: { code: 'handler_error', message: 'Remote session expired. Reconnect in Remote Conductor.', channel } };
      }
      const raw = await res.json().catch(() => null);
      if (!res.ok || raw === null || typeof raw !== 'object') {
        return { ok: false, error: { code: 'handler_error', message: `Remote host returned HTTP ${res.status}`, channel } };
      }
      const decoded = decodeRpcValue(raw) as IpcResult<unknown>;
      // When MCP device OAuth starts on a headless Cloud host, open the
      // verification page directly in the local desktop browser.
      if (channel === 'mcp.oauth.start' && decoded.ok && typeof decoded.value === 'object' && decoded.value !== null) {
        const uri = (decoded.value as { verificationUri?: unknown }).verificationUri;
        if (typeof uri === 'string' && /^https?:\/\//i.test(uri)) {
          void this.hooks.openExternal?.(uri).catch(() => undefined);
        }
      }
      return decoded;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.active !== null) this.active = { ...this.active, connected: false, error: message };
      return { ok: false, error: { code: 'handler_error', message: `Remote host unreachable: ${message}`, channel } };
    }
  }

  private startSse(baseUrl: string, token: string): void {
    const controller = new AbortController();
    this.sseAbort = controller;
    const run = async (): Promise<void> => {
      try {
        const res = await this.fetchImpl(`${baseUrl}/api/remote/events`, {
          method: 'GET',
          headers: { ...DEFAULT_HEADERS, Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || res.body === null) throw new Error(`SSE HTTP ${res.status}`);
        if (this.active !== null && this.activeToken === token) {
          this.active = { ...this.active, connected: true };
          delete this.active.error;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sep: number;
          while ((sep = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            this.handleSseFrame(frame);
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        if (this.active !== null && this.activeToken === token) {
          this.active = { ...this.active, connected: false, error: err instanceof Error ? err.message : 'Disconnected' };
        }
      }
      if (!controller.signal.aborted && this.activeToken === token) {
        this.sseTimer = setTimeout(() => { this.startSse(baseUrl, token); }, 3_000);
        this.sseTimer.unref?.();
      }
    };
    void run();
  }

  private handleSseFrame(frame: string): void {
    const dataLines = frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;
    try {
      const parsed = decodeRpcValue(JSON.parse(dataLines.join('\n'))) as { channel?: unknown; payload?: unknown };
      if (typeof parsed.channel !== 'string' || !isEventChannel(parsed.channel)) return;
      const target = this.getWebContents();
      if (target !== null && !target.isDestroyed()) {
        this.router.emitRemote(target, parsed.channel, parsed.payload);
      }
    } catch { /* ignore malformed SSE frames */ }
  }

  private stopSse(): void {
    if (this.sseTimer !== undefined) { clearTimeout(this.sseTimer); this.sseTimer = undefined; }
    if (this.sseAbort !== undefined) { this.sseAbort.abort(); this.sseAbort = undefined; }
  }

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      if (Array.isArray(raw)) {
        this.profiles = raw.filter((item): item is StoredProfile =>
          typeof item === 'object' && item !== null &&
          typeof (item as StoredProfile).id === 'string' &&
          typeof (item as StoredProfile).url === 'string' &&
          typeof (item as StoredProfile).token === 'string');
      }
    } catch { /* start clean on corrupt file */ }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.profiles, null, 2), { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* best-effort */ }
    renameSync(tmp, this.filePath);
  }
}
