import qrcode from 'qrcode-generator';
import type { PhoneControlStatus } from '@shared/phone-control';
import { PhoneServer, type PhoneServerDeps } from './phone-server';
import { findNgrok, startTunnel, type StartTunnelOptions, type Tunnel } from './ngrok-tunnel';

// "Control on phone" & headless remote host server: a web server plus an
// optional ngrok tunnel to it. In desktop mode it starts only when the user
// asks and stops when they turn it off or quit. In headless mode it starts
// automatically, prints a terminal QR code / pairing link, and exposes both
// the lightweight status/phone web UI and full RPC/SSE control for the desktop
// Conductor app.

export interface PhoneControlOptions extends PhoneServerDeps {
  /** Overridable for tests. */
  ngrokPath?: () => string | undefined;
  tunnel?: typeof startTunnel;
}

export interface PhoneStartOptions {
  /** Local port to listen on (0 = ephemeral). */
  port?: number;
  /** Local bind address (default 127.0.0.1). */
  host?: string;
  /** Start an ngrok tunnel (default true). Set false to use a reverse proxy / LAN. */
  ngrok?: boolean;
  /** Public base URL override when `ngrok` is false. */
  publicUrl?: string;
  /** Optional ngrok tunnel options (domain, region, authtoken, timeoutMs). */
  tunnelOptions?: StartTunnelOptions;
  /** Called if the ngrok tunnel exits unexpectedly after starting. */
  onTunnelExit?: (reason: string) => void;
}

export function qrDataUrl(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

/** Compact Unicode half-block QR code suitable for SSH terminals. */
export function qrTerminal(text: string): string {
  const qr = qrcode(0, 'L');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const pad = 1;
  const dark = (r: number, c: number): boolean =>
    r >= 0 && r < count && c >= 0 && c < count ? qr.isDark(r, c) : false;
  const lines: string[] = [];
  for (let r = -pad; r < count + pad; r += 2) {
    let line = '';
    for (let c = -pad; c < count + pad; c += 1) {
      const top = dark(r, c);
      const bottom = dark(r + 1, c);
      // Invert for dark terminal backgrounds (white border/modules = filled blocks).
      if (!top && !bottom) line += '█';
      else if (!top && bottom) line += '▀';
      else if (top && !bottom) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export class PhoneControl {
  private server: PhoneServer | undefined;
  private tunnel: Tunnel | undefined;
  private current: PhoneControlStatus;
  private starting: Promise<PhoneControlStatus> | undefined;
  private readonly ngrokPath: () => string | undefined;
  private readonly openTunnel: typeof startTunnel;
  private publicUrl: string | undefined;
  private boundPort: number | undefined;

  constructor(private readonly options: PhoneControlOptions) {
    this.ngrokPath = options.ngrokPath ?? findNgrok;
    this.openTunnel = options.tunnel ?? startTunnel;
    this.current = { state: 'off', ngrokInstalled: this.ngrokPath() !== undefined, devices: 0 };
  }

  status(): PhoneControlStatus {
    return { ...this.current, ngrokInstalled: this.ngrokPath() !== undefined, devices: this.server?.devices ?? 0 };
  }

  localPort(): number | undefined {
    return this.boundPort;
  }

  /** Forward a main-process event to any connected remote Conductor desktop clients. */
  emitEvent(channel: string, payload: unknown): void {
    this.server?.broadcastEvent(channel, payload);
  }

  start(startOptions: PhoneStartOptions = {}): Promise<PhoneControlStatus> {
    if (this.current.state === 'on') return Promise.resolve(this.refreshPairing());
    this.starting ??= this.boot(startOptions).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  /** A new QR code (the old one stops working). */
  refreshPairing(): PhoneControlStatus {
    if (this.server === undefined || this.publicUrl === undefined) return this.status();
    const { code, expiresAt } = this.server.newPairing();
    const pairUrl = `${this.publicUrl}/#pair=${code}`;
    this.current = { ...this.current, state: 'on', url: this.publicUrl, pairUrl, qr: qrDataUrl(pairUrl), pairExpiresAt: new Date(expiresAt).toISOString() };
    delete this.current.error;
    return this.status();
  }

  signOutAll(): PhoneControlStatus { this.server?.revokeAll(); return this.status(); }

  async stop(): Promise<PhoneControlStatus> {
    const tunnel = this.tunnel; const server = this.server;
    this.tunnel = undefined; this.server = undefined; this.publicUrl = undefined; this.boundPort = undefined;
    tunnel?.stop();
    await server?.close();
    this.current = { state: 'off', ngrokInstalled: this.ngrokPath() !== undefined, devices: 0 };
    return this.status();
  }

  private async boot(startOptions: PhoneStartOptions): Promise<PhoneControlStatus> {
    const useNgrok = startOptions.ngrok !== false;
    const binary = useNgrok ? this.ngrokPath() : undefined;
    if (useNgrok && binary === undefined) {
      const installHint = process.platform === 'darwin'
        ? 'Run “brew install ngrok” in Terminal'
        : 'Install ngrok (https://ngrok.com/download)';
      this.current = { state: 'error', ngrokInstalled: false, devices: 0, error: `ngrok isn’t installed. ${installHint}, add your token with “ngrok config add-authtoken <token>” (or set NGROK_AUTHTOKEN), then try again.` };
      return this.status();
    }
    this.current = { state: 'starting', ngrokInstalled: this.ngrokPath() !== undefined, devices: 0 };
    const server = new PhoneServer(this.options);
    try {
      const bindHost = startOptions.host ?? '127.0.0.1';
      const port = await server.listen(startOptions.port ?? 0, bindHost);
      this.server = server;
      this.boundPort = port;
      if (useNgrok && binary !== undefined) {
        const tunnel = await this.openTunnel(binary, port, (reason) => {
          // The tunnel dropped: shut the server too, so nothing stays half-open.
          void this.stop().then(() => {
            this.current = { state: 'error', ngrokInstalled: true, devices: 0, error: reason };
            startOptions.onTunnelExit?.(reason);
          });
        }, startOptions.tunnelOptions);
        this.tunnel = tunnel;
        this.publicUrl = tunnel.url;
      } else {
        const hostForUrl = bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost;
        this.publicUrl = (startOptions.publicUrl ?? `http://${hostForUrl}:${port}`).replace(/\/+$/, '');
      }
      return this.refreshPairing();
    } catch (error) {
      await this.stop();
      this.current = { state: 'error', ngrokInstalled: this.ngrokPath() !== undefined, devices: 0, error: error instanceof Error ? error.message : String(error) };
      return this.status();
    }
  }
}
