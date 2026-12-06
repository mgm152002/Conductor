import type { BrowserWindow } from 'electron';
import type { SandboxEndpoint } from './sandbox-manager';

// A window onto a sandbox's desktop (the AIO image's noVNC page), so the user
// can watch an agent use its browser and take over if needed. It is a plain,
// isolated web page: no preload, no Node, and it may not navigate away from
// the sandbox's own origin. One window per sandbox; reopening focuses it.

const viewers = new Map<string, BrowserWindow>();

export async function openSandboxViewer(endpoint: SandboxEndpoint, title = 'Sandbox'): Promise<void> {
  const existing = viewers.get(endpoint.baseUrl);
  if (existing !== undefined && !existing.isDestroyed()) { existing.show(); existing.focus(); return; }
  let BrowserWindowCtor: typeof import('electron').BrowserWindow | undefined;
  let shell: typeof import('electron').shell | undefined;
  try { ({ BrowserWindow: BrowserWindowCtor, shell } = await import('electron')); } catch { BrowserWindowCtor = undefined; }
  if (BrowserWindowCtor === undefined || shell === undefined) {
    throw new Error('Sandbox viewer window is only available in the desktop app. Use the web UI to watch a sandbox remotely.');
  }
  const window = new BrowserWindowCtor({
    width: 1280,
    height: 860,
    title: `${title} — live sandbox (Local)`,
    backgroundColor: '#111111',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  const origin = new URL(endpoint.baseUrl).origin;
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && new URL(url).origin !== origin) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    try { if (new URL(url).origin !== origin) event.preventDefault(); } catch { event.preventDefault(); }
  });
  // The API key authorises both the page and noVNC's WebSocket (/websockify),
  // which noVNC opens separately: `path` carries the key onto that URL too,
  // or the sandbox answers 401 and noVNC shows "Failed to connect to server".
  // It is only ever sent to the loopback sandbox.
  const url = new URL('/vnc/index.html', endpoint.baseUrl);
  url.searchParams.set('autoconnect', 'true');
  url.searchParams.set('resize', 'scale');
  url.searchParams.set('reconnect', 'true');
  url.searchParams.set('api_key', endpoint.apiKey);
  url.searchParams.set('path', `websockify?api_key=${encodeURIComponent(endpoint.apiKey)}`);
  void window.loadURL(url.toString());
  viewers.set(endpoint.baseUrl, window);
  window.on('closed', () => { viewers.delete(endpoint.baseUrl); });
}

/**
 * Open a remote headless host's proxied noVNC sandbox page (`/w/<token>/vnc/...`)
 * in a local Electron window, injecting the ngrok interstitial skip header so
 * free-tier ngrok tunnels load noVNC and its WebSocket cleanly.
 */
export async function openRemoteSandboxViewer(remoteUrl: string, title = 'Remote Sandbox'): Promise<void> {
  const parsed = new URL(remoteUrl);
  const key = `${parsed.origin}${parsed.pathname}`;
  const existing = viewers.get(key);
  if (existing !== undefined && !existing.isDestroyed()) { existing.show(); existing.focus(); return; }
  let BrowserWindowCtor: typeof import('electron').BrowserWindow | undefined;
  let shell: typeof import('electron').shell | undefined;
  try { ({ BrowserWindow: BrowserWindowCtor, shell } = await import('electron')); } catch { BrowserWindowCtor = undefined; }
  if (BrowserWindowCtor === undefined || shell === undefined) {
    throw new Error('Sandbox viewer window is only available in the desktop app.');
  }
  const window = new BrowserWindowCtor({
    width: 1280,
    height: 860,
    title: `${title} — live sandbox (Cloud)`,
    backgroundColor: '#111111',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  const origin = parsed.origin;
  window.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: [`${origin}/*`, `wss://${parsed.host}/*`, `ws://${parsed.host}/*`] },
    (details, callback) => {
      callback({ requestHeaders: { ...details.requestHeaders, 'ngrok-skip-browser-warning': 'true' } });
    },
  );
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && new URL(url).origin !== origin) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    try { if (new URL(url).origin !== origin) event.preventDefault(); } catch { event.preventDefault(); }
  });
  void window.loadURL(remoteUrl, { extraHeaders: 'ngrok-skip-browser-warning: true\n' });
  viewers.set(key, window);
  window.on('closed', () => { viewers.delete(key); });
}
