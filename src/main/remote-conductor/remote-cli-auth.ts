import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import type { RemoteCliAuthStatus, RemoteCliId, RemoteCliStatusEntry } from '@shared/remote-conductor';
import { assertSshHost } from '../adapters/ssh-transport';
import { buildSshArgs, type SshTarget } from './ssh-provisioner';

// Remote CLI authentication from the main machine without ever opening the
// remote VM or Mac:
//   1. Runs the CLI's login command on the remote host over SSH (`-tt`).
//   2. Strips ANSI codes and detects any OAuth / device-code URL and
//      verification code printed by the CLI.
//   3. If the URL or output references a localhost callback port (e.g.
//      `redirect_uri=http%3A%2F%2Flocalhost%3A1455`), automatically starts an
//      SSH local port forward (`ssh -N -L <port>:127.0.0.1:<port>`) BEFORE
//      opening the URL in the main machine's browser so the OAuth callback
//      tunnels straight back to the remote CLI.
//   4. Allows sending interactive stdin (e.g. pasting a verification code) and
//      cancelling cleanly (tearing down both the login process and port forward).

const REMOTE_PATH_EXPORT = 'export PATH="$HOME/.local/node/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"';

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;
// eslint-disable-next-line no-control-regex
const CONTROL_NOISE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export function stripAnsi(text: string): string {
  return text
    .replace(ANSI_PATTERN, '')
    .replace(CONTROL_NOISE, '')
    .replace(/(?:11;\?|7501;\?)/g, '');
}

/** Extract the first OAuth / login HTTPS URL from terminal output. */
export function extractAuthUrl(text: string): string | undefined {
  const clean = stripAnsi(text);
  // Prefer the exact unwrapped URL emitted by our BROWSER wrapper once newline-terminated.
  const tagged = /CONDUCTOR_AUTH_URL=(https:\/\/[^\r\n]+)\r?\n/.exec(clean);
  if (tagged?.[1] !== undefined) return tagged[1].trim();
  const match = /https:\/\/[^\s"'<>()│─╭╮╰╯]+/i.exec(clean);
  if (match === null) return undefined;
  // Guard against two URLs glued together without whitespace (which duplicates query params like client_id).
  const first = match[0].replace(/(https?:\/\/.+?)https?:\/\/.*$/i, '$1');
  return first.replace(/[.,;!?]+$/, '');
}

/** Extract a localhost callback port from either raw text or URL-encoded redirect_uri. */
export function extractCallbackPort(text: string): number | undefined {
  const clean = stripAnsi(text);
  const decoded = (() => { try { return decodeURIComponent(clean); } catch { return clean; } })();
  const match = /https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})\b/i.exec(decoded);
  if (match?.[1] === undefined) return undefined;
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : undefined;
}

/** Extract a device-code style verification code (e.g. ABCD-EFGH or WXYZ-1234). */
export function extractDeviceCode(text: string): string | undefined {
  const clean = stripAnsi(text);
  const explicit = /(?:code|enter)[:\s]+([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/i.exec(clean);
  if (explicit?.[1] !== undefined) return explicit[1].toUpperCase();
  const bare = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(clean);
  return bare?.[1];
}

export function cliLoginCommand(cli: RemoteCliId): string {
  switch (cli) {
    case 'codex': return 'codex login';
    case 'claude-code': return 'claude auth login || claude login';
    case 'opencode': return 'opencode auth login';
    case 'antigravity': return 'agy';
    case 'kiro': return 'kiro-cli login';
  }
}

interface AuthSession {
  status: RemoteCliAuthStatus;
  target: SshTarget;
  child: ChildProcess;
  forwarder?: ChildProcess;
  openedUrl: boolean;
  autoSelectedLogin: boolean;
  buffer: string;
}

export interface RemoteCliAuthOptions {
  openExternal: (url: string) => Promise<void>;
  sshPath?: string;
}

export class RemoteCliAuthManager {
  private readonly sessions = new Map<string, AuthSession>();
  private readonly sshPath: string;

  constructor(private readonly options: RemoteCliAuthOptions) {
    this.sshPath = options.sshPath ?? '/usr/bin/ssh';
  }

  start(input: { sshHost: string; sshPort?: number | undefined; sshKeyPath?: string | undefined; cli: RemoteCliId }): RemoteCliAuthStatus {
    const sshHost = assertSshHost(input.sshHost);
    const target: SshTarget = { sshHost, sshPort: input.sshPort, sshKeyPath: input.sshKeyPath };
    const id = randomUUID();
    const status: RemoteCliAuthStatus = {
      id,
      cli: input.cli,
      sshHost,
      state: 'running',
      logs: [`Starting ${input.cli} sign-in on ${sshHost}…`],
    };

    // Wide PTY columns (500) prevent 80-col line-wrapping of OAuth URLs, and a
    // tiny BROWSER wrapper emits the exact unwrapped URL as CONDUCTOR_AUTH_URL=...
    const remoteScript = [
      REMOTE_PATH_EXPORT,
      'stty cols 500 2>/dev/null || true',
      'BROWSER_WRAP=$(mktemp)',
      'trap \'rm -f "$BROWSER_WRAP"\' EXIT',
      'printf \'#!/bin/sh\\nprintf "\\nCONDUCTOR_AUTH_URL=%s\\n" "$1"\\n\' > "$BROWSER_WRAP"',
      'chmod +x "$BROWSER_WRAP"',
      'export BROWSER="$BROWSER_WRAP"',
      cliLoginCommand(input.cli),
    ].join('; ');
    const args = buildSshArgs(target, ['-tt']);
    args.push(remoteScript);
    const child = spawn(this.sshPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });

    const session: AuthSession = { status, target, child, openedUrl: false, autoSelectedLogin: false, buffer: '' };
    this.sessions.set(id, session);

    const onOutput = (chunk: Buffer): void => {
      const text = stripAnsi(chunk.toString('utf8'));
      session.buffer = (session.buffer + text).slice(-16_384);
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trimEnd();
        if (line !== '' && !line.startsWith('CONDUCTOR_AUTH_URL=')) {
          status.logs.push(line);
          if (status.logs.length > 120) status.logs.splice(0, status.logs.length - 120);
        }
      }
      this.inspectOutput(session, text);
    };

    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.once('error', (err) => {
      this.cleanupForwarder(session);
      if (status.state === 'running') {
        status.state = 'error';
        status.error = err.message;
      }
    });
    child.once('close', (code) => {
      this.cleanupForwarder(session);
      if (status.state !== 'running') return;
      if (code === 0) {
        status.state = 'completed';
        status.logs.push(`${input.cli} sign-in completed.`);
      } else {
        status.state = 'error';
        status.error = `${input.cli} login exited with code ${String(code)}.`;
      }
    });

    return this.snapshot(status);
  }

  status(id: string): RemoteCliAuthStatus {
    const session = this.sessions.get(id);
    if (session === undefined) throw new Error('Auth session not found.');
    return this.snapshot(session.status);
  }

  send(id: string, input: string): RemoteCliAuthStatus {
    const session = this.sessions.get(id);
    if (session === undefined) throw new Error('Auth session not found.');
    if (session.status.state !== 'running') throw new Error('Auth session is no longer running.');
    // Interactive TUIs over SSH PTY (`-tt`) expect carriage return (`\r`) for Enter.
    session.child.stdin?.write(`${input}\r`);
    return this.snapshot(session.status);
  }

  cancel(id: string): RemoteCliAuthStatus {
    const session = this.sessions.get(id);
    if (session === undefined) throw new Error('Auth session not found.');
    if (session.status.state === 'running') {
      session.status.state = 'cancelled';
      session.status.logs.push('Sign-in cancelled.');
    }
    try { session.child.kill('SIGTERM'); } catch { /* ignore */ }
    this.cleanupForwarder(session);
    return this.snapshot(session.status);
  }

  stopAll(): void {
    for (const id of this.sessions.keys()) {
      try { this.cancel(id); } catch { /* ignore */ }
    }
  }

  /** Probe which agent CLIs are installed and signed in on a remote SSH host. */
  checkStatus(input: { sshHost: string; sshPort?: number | undefined; sshKeyPath?: string | undefined }): Promise<RemoteCliStatusEntry[]> {
    const sshHost = assertSshHost(input.sshHost);
    const target: SshTarget = { sshHost, sshPort: input.sshPort, sshKeyPath: input.sshKeyPath };
    const script = [
      REMOTE_PATH_EXPORT,
      '[ -f "$HOME/.conductor/remote.env" ] && { set -a; . "$HOME/.conductor/remote.env"; set +a; }',
      'check_one() {',
      '  id="$1"; bin="$2"; auth="$3"',
      '  inst=0; signed=0',
      '  command -v "$bin" >/dev/null 2>&1 && inst=1',
      '  if [ "$inst" = "1" ] && eval "$auth" >/dev/null 2>&1; then signed=1; fi',
      '  echo "$id:$inst:$signed"',
      '}',
      'check_one codex codex "[ -n \\"${OPENAI_API_KEY:-}\\" ] || [ -s \\"$HOME/.codex/auth.json\\" ] || codex login status"',
      'check_one claude-code claude "[ -n \\"${ANTHROPIC_API_KEY:-}\\" ] || [ -s \\"$HOME/.claude/.credentials.json\\" ] || claude auth status"',
      'check_one opencode opencode "[ -s \\"$HOME/.local/share/opencode/auth.json\\" ] || [ -n \\"${OPENAI_API_KEY:-}${ANTHROPIC_API_KEY:-}\\" ]"',
      'check_one antigravity agy "[ -n \\"${GEMINI_API_KEY:-}\\" ] || [ -s \\"$HOME/.gemini/antigravity-cli/antigravity-oauth-token\\" ] || [ -s \\"$HOME/.gemini/antigravity-cli/oauth_creds.json\\" ] || [ -s \\"$HOME/.config/antigravity/credentials.json\\" ]"',
      'check_one kiro kiro-cli "[ -n \\"${KIRO_API_KEY:-}\\" ] || kiro-cli whoami"',
    ].join('\n');

    return new Promise((resolve, reject) => {
      const args = buildSshArgs(target, ['-T']);
      args.push(script);
      const child = spawn(this.sshPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('SSH status check timed out')); }, 25_000);
      child.stdout?.on('data', (c: Buffer) => { stdout += c.toString('utf8'); });
      child.stderr?.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
      child.once('error', (err) => { clearTimeout(timer); reject(err); });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 && stdout.trim() === '') {
          reject(new Error(stderr.trim() || `SSH status check failed (exit ${String(code)})`));
          return;
        }
        const entries: RemoteCliStatusEntry[] = [];
        for (const line of stdout.trim().split(/\r?\n/)) {
          const [id, inst, signed] = line.trim().split(':');
          if (id === 'codex' || id === 'claude-code' || id === 'opencode' || id === 'antigravity' || id === 'kiro') {
            entries.push({ cli: id, installed: inst === '1', signedIn: signed === '1' });
          }
        }
        resolve(entries);
      });
    });
  }

  private inspectOutput(session: AuthSession, text: string): void {
    const { status } = session;
    // Antigravity (`agy`) opens an interactive TUI menu asking to pick a login
    // method (`> 1. Google OAuth`). Auto-confirm option 1 so the OAuth URL is
    // emitted immediately without requiring manual terminal interaction.
    if (status.cli === 'antigravity' && !session.autoSelectedLogin && /Select login method|Google OAuth/i.test(text)) {
      session.autoSelectedLogin = true;
      setTimeout(() => {
        if (status.state === 'running') {
          try { session.child.stdin?.write('\r'); } catch { /* ignore */ }
        }
      }, 300);
    }
    const code = extractDeviceCode(session.buffer);
    if (code !== undefined && status.deviceCode === undefined) {
      status.deviceCode = code;
    }
    const port = extractCallbackPort(session.buffer);
    if (port !== undefined && status.forwardedPort === undefined) {
      this.startForwarder(session, port);
    }
    // Only extract from the accumulated buffer once we have a newline-terminated
    // URL (prefers CONDUCTOR_AUTH_URL=... from the BROWSER wrapper).
    const hasCompleteLine = session.buffer.includes('\n');
    const url = hasCompleteLine ? extractAuthUrl(session.buffer) : undefined;
    if (url !== undefined && !session.openedUrl) {
      session.openedUrl = true;
      status.authUrl = url;
      const urlPort = extractCallbackPort(url);
      if (urlPort !== undefined && status.forwardedPort === undefined) {
        this.startForwarder(session, urlPort);
      }
      // Give SSH port forward a brief moment to bind before opening the browser.
      const delay = status.forwardedPort !== undefined ? 600 : 0;
      setTimeout(() => {
        void this.options.openExternal(url).catch(() => undefined);
      }, delay);
    }
    // If `agy` completed OAuth and entered its post-login onboarding (theme picker) or chat prompt, finish cleanly.
    if (status.cli === 'antigravity' && session.openedUrl && /signed in|successfully authenticated|type a message|\/help|enter Confirm|tokyo night|solarized dark|\[Next\]/i.test(text)) {
      status.state = 'completed';
      status.logs.push('antigravity sign-in completed.');
      try { session.child.kill('SIGTERM'); } catch { /* ignore */ }
      this.cleanupForwarder(session);
    }
  }

  private startForwarder(session: AuthSession, port: number): void {
    session.status.forwardedPort = port;
    session.status.logs.push(`Forwarding localhost:${port} over SSH for OAuth callback…`);
    const args = buildSshArgs(session.target, [
      '-N',
      '-o', 'ExitOnForwardFailure=yes',
      '-L', `127.0.0.1:${port}:127.0.0.1:${port}`,
    ]);
    const forwarder = spawn(this.sshPath, args, { stdio: 'ignore' });
    session.forwarder = forwarder;
    forwarder.once('error', () => { /* non-fatal; user can still copy/paste */ });
  }

  private cleanupForwarder(session: AuthSession): void {
    if (session.forwarder !== undefined) {
      try { session.forwarder.kill('SIGTERM'); } catch { /* ignore */ }
      delete session.forwarder;
    }
  }

  private snapshot(status: RemoteCliAuthStatus): RemoteCliAuthStatus {
    return { ...status, logs: [...status.logs] };
  }
}
