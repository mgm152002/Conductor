import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { WebContents } from 'electron';
import { bootstrap, type BootstrapHost } from './bootstrap';
import { qrTerminal } from './phone/phone-control';
import type { StartTunnelOptions } from './phone/ngrok-tunnel';

// Headless Conductor server: runs the entire Conductor backend on a remote
// Linux or macOS host with zero Electron / GUI dependency, exposed over ngrok
// (or direct HTTP behind your own reverse proxy). Controllable from your local
// Conductor desktop app or via the built-in lightweight status/phone web UI.

export interface HeadlessCliConfig {
  dataDir: string;
  port: number;
  host: string;
  ngrok: boolean;
  publicUrl?: string;
  ngrokDomain?: string;
  ngrokRegion?: string;
  ngrokAuthtoken?: string;
  accessToken?: string;
  showQr: boolean;
  help: boolean;
}

const USAGE = `Conductor Headless Server

Usage:
  npm run headless -- [options]
  node out/main/headless.js [options]

Options:
  --data-dir <path>         Data directory (default: $CONDUCTOR_DATA_DIR or ~/.conductor)
  --port <number>           Local HTTP port (default: $CONDUCTOR_PORT or 0; 4789 with --no-ngrok)
  --host <addr>             Bind address (default: $CONDUCTOR_HOST or 127.0.0.1)
  --no-ngrok                Do not start an ngrok tunnel (use reverse proxy / LAN / SSH tunnel)
  --public-url <url>        Public base URL when using --no-ngrok
  --ngrok-domain <domain>   Static ngrok domain (env: NGROK_DOMAIN)
  --ngrok-region <region>   ngrok region, e.g. us, eu, ap (env: NGROK_REGION)
  --ngrok-authtoken <tok>   ngrok authtoken (env: NGROK_AUTHTOKEN)
  --token <secret>          Static access token for unattended restarts & desktop app
                            (env: CONDUCTOR_ACCESS_TOKEN)
  --no-qr                   Do not print ASCII QR code to stdout
  -h, --help                Show this help message

Environment:
  CONDUCTOR_SECRET_BACKEND=file   Force encrypted file secret store (automatic on Linux)
  CONDUCTOR_SECRET_KEY=<key>      Master passphrase for encrypted file secret store
`;

export function parseHeadlessArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): HeadlessCliConfig {
  let dataDir = env['CONDUCTOR_DATA_DIR']?.trim() || join(homedir(), '.conductor');
  let portRaw = env['CONDUCTOR_PORT']?.trim();
  let host = env['CONDUCTOR_HOST']?.trim() || '127.0.0.1';
  let ngrok = env['CONDUCTOR_NO_NGROK'] !== '1' && env['CONDUCTOR_NO_NGROK'] !== 'true';
  let publicUrl = env['CONDUCTOR_PUBLIC_URL']?.trim() || undefined;
  let ngrokDomain = env['NGROK_DOMAIN']?.trim() || undefined;
  let ngrokRegion = env['NGROK_REGION']?.trim() || undefined;
  let ngrokAuthtoken = env['NGROK_AUTHTOKEN']?.trim() || undefined;
  let accessToken = env['CONDUCTOR_ACCESS_TOKEN']?.trim() || undefined;
  let showQr = true;
  let help = false;

  const take = (i: number, flag: string): string => {
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) throw new Error(`Missing value for ${flag}`);
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') { help = true; continue; }
    if (arg === '--no-ngrok') { ngrok = false; continue; }
    if (arg === '--no-qr') { showQr = false; continue; }
    if (arg === '--data-dir') { dataDir = take(i, arg); i += 1; continue; }
    if (arg === '--port') { portRaw = take(i, arg); i += 1; continue; }
    if (arg === '--host') { host = take(i, arg); i += 1; continue; }
    if (arg === '--public-url') { publicUrl = take(i, arg); i += 1; continue; }
    if (arg === '--ngrok-domain') { ngrokDomain = take(i, arg); i += 1; continue; }
    if (arg === '--ngrok-region') { ngrokRegion = take(i, arg); i += 1; continue; }
    if (arg === '--ngrok-authtoken') { ngrokAuthtoken = take(i, arg); i += 1; continue; }
    if (arg === '--token') { accessToken = take(i, arg); i += 1; continue; }
    throw new Error(`Unknown option: ${arg}`);
  }

  const parsedPort = portRaw !== undefined && portRaw !== '' ? Number(portRaw) : (ngrok ? 0 : 4789);
  if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
    throw new Error(`Invalid port: ${String(portRaw)}`);
  }

  return {
    dataDir: resolve(dataDir),
    port: parsedPort,
    host,
    ngrok,
    ...(publicUrl !== undefined ? { publicUrl } : {}),
    ...(ngrokDomain !== undefined ? { ngrokDomain } : {}),
    ...(ngrokRegion !== undefined ? { ngrokRegion } : {}),
    ...(ngrokAuthtoken !== undefined ? { ngrokAuthtoken } : {}),
    ...(accessToken !== undefined ? { accessToken } : {}),
    showQr,
    help,
  };
}

function printPairingBanner(status: { url?: string; pairUrl?: string }, config: HeadlessCliConfig, localPort?: number): void {
  console.log('');
  console.log('────────────────────────────────────────────────────────');
  console.log(`Conductor headless server is running on ${hostname()}`);
  if (status.url !== undefined) console.log(`  Public URL:   ${status.url}`);
  if (localPort !== undefined) console.log(`  Local URL:    http://${config.host}:${localPort}`);
  if (status.pairUrl !== undefined) console.log(`  Pairing link: ${status.pairUrl}`);
  if (config.accessToken !== undefined) {
    console.log('  Access token: configured (CONDUCTOR_ACCESS_TOKEN)');
  }
  console.log('');
  console.log('  • Open the Public URL in a browser for the lightweight status/control web UI.');
  console.log('  • Paste the Pairing link (or Public URL + access token) into your local');
  console.log('    Conductor desktop app ("Remote Conductor") to control this host.');
  console.log('────────────────────────────────────────────────────────');
  if (config.showQr && status.pairUrl !== undefined) {
    console.log('');
    console.log(qrTerminal(status.pairUrl));
    console.log('');
  }
}

export async function runHeadless(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const config = parseHeadlessArgs(argv);
  if (config.help) {
    console.log(USAGE);
    return;
  }

  const beforeQuitHooks: Array<() => void> = [];
  let shuttingDown = false;
  let shutdownFn: (exitCode?: number) => Promise<void> = async () => {};

  const host: BootstrapHost = {
    dataDir: config.dataDir,
    version: globalThis.conductorRuntime?.version ?? process.env['npm_package_version'] ?? '0.12.0',
    isPackaged: false,
    execPath: process.execPath,
    headless: true,
    ...(config.accessToken !== undefined ? { accessToken: config.accessToken } : {}),
    openExternal: async (url) => { console.log(`[conductor] Open URL in a browser: ${url}`); },
    onBeforeQuit: (listener) => { beforeQuitHooks.push(listener); },
    quit: () => { void shutdownFn(); },
  };

  console.log(`[conductor] Starting headless backend (dataDir: ${config.dataDir})…`);
  const services = await bootstrap(host);

  // Virtual WebContents sink: relays all redacted main-process events to
  // connected remote Conductor desktop clients over SSE.
  const eventSink = {
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      services.phone.emitEvent(channel, payload);
    },
  } as unknown as WebContents;
  const getWebContents = (): WebContents => eventSink;

  services.taskEvents.setWebContentsResolver(getWebContents);
  services.chatEvents.setWebContentsResolver(getWebContents);
  services.externalFlowEvents.setWebContentsResolver(getWebContents);
  services.connectorEvents.setWebContentsResolver(getWebContents);
  services.suggestionEvents.setWebContentsResolver(getWebContents);

  // Start background services (mirrors src/main/index.ts).
  services.connectorRuntime.start();
  services.mcp.startHealthChecks();
  void services.sandboxes.cleanupOrphans();
  setTimeout(() => {
    void services.cliMcp.overview({ sync: true }).catch((error: unknown) => {
      console.warn('[conductor] MCP sync failed:', error instanceof Error ? error.message : 'unavailable');
    });
  }, 8_000).unref?.();
  services.quotaPolling.start();
  services.modelPricing.start();
  services.learningCron.start();

  const tunnelOptions: StartTunnelOptions = {
    ...(config.ngrokDomain !== undefined ? { domain: config.ngrokDomain } : {}),
    ...(config.ngrokRegion !== undefined ? { region: config.ngrokRegion } : {}),
    ...(config.ngrokAuthtoken !== undefined ? { authtoken: config.ngrokAuthtoken } : {}),
  };

  const status = await services.phone.start({
    port: config.port,
    host: config.host,
    ngrok: config.ngrok,
    ...(config.publicUrl !== undefined ? { publicUrl: config.publicUrl } : {}),
    tunnelOptions,
    onTunnelExit: (reason) => {
      console.error(`[conductor] ngrok tunnel exited: ${reason}`);
      void shutdownFn(1);
    },
  });

  if (status.state === 'error') {
    console.error(`[conductor] Failed to start remote server: ${status.error ?? 'unknown error'}`);
    await services.phone.stop();
    process.exitCode = 1;
    return;
  }

  printPairingBanner(status, config, services.phone.localPort());

  let rl: ReturnType<typeof createInterface> | undefined;

  shutdownFn = async (exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[conductor] Shutting down…');
    rl?.close();
    for (const hook of beforeQuitHooks) {
      try { hook(); } catch { /* best-effort */ }
    }
    try {
      await Promise.allSettled([
        services.phone.stop(),
        services.chat.stop(),
        services.mcp.stop(),
        services.sandboxes.stopAll(),
      ]);
      services.connectorRuntime.stop();
      services.learningCron.stop();
      services.quotaPolling.stop();
      services.modelPricing.stop();
      services.sandboxGateway.close();
      services.store.close();
    } finally {
      process.exit(exitCode);
    }
  };

  globalThis.conductorRuntime?.ready();
  process.once('SIGINT', () => { void shutdownFn(0); });
  process.once('SIGTERM', () => { void shutdownFn(0); });

  if (process.stdin.isTTY) {
    console.log('Commands: "code" (new pairing link), "status", "signout", "quit"');
    rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on('line', (line) => {
      const cmd = line.trim().toLowerCase();
      if (cmd === 'code') {
        const next = services.phone.refreshPairing();
        printPairingBanner(next, config, services.phone.localPort());
      } else if (cmd === 'status') {
        const cur = services.phone.status();
        console.log(`[conductor] state=${cur.state} url=${cur.url ?? 'none'} devices=${cur.devices} activeTasks=${services.orchestrator.listActive().length}`);
      } else if (cmd === 'signout') {
        services.phone.signOutAll();
        console.log('[conductor] Signed out all paired sessions.');
      } else if (cmd === 'quit' || cmd === 'exit') {
        void shutdownFn(0);
      } else if (cmd !== '') {
        console.log('Commands: "code", "status", "signout", "quit"');
      }
    });
  }
}

// Run when invoked directly (not imported by tests).
const isDirect = process.argv[1] !== undefined && /headless\.(?:[cm]?js|ts)$/.test(process.argv[1]);
if (isDirect) {
  void runHeadless().catch((err: unknown) => {
    console.error('[conductor] Fatal:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
