import { registerDesk } from "./desk/register";
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isApplicationUrl } from './navigation-policy';
import { app, BrowserWindow, shell } from 'electron';
import { bootstrap, type AppServices } from './bootstrap';
import { createElectronHost } from './electron-host';
import { registerThemeRelay } from './ipc/theme';
import { installPromptLinks } from './desktop-conversation';

// electron-vite injects these at build time; in dev the renderer is served by
// the dev server, in production it is loaded from the packaged bundle.
const RENDERER_DEV_URL = process.env['ELECTRON_RENDERER_URL'];
// conductor://prompt links and single-instance hand-off; registered before ready.
const promptLinks = installPromptLinks();

function component(file: string): string {
  const runtime = globalThis.conductorRuntime;
  if (!runtime) return join(__dirname, '..', file);
  const updated = join(runtime.out, file);
  return existsSync(updated) ? updated : join(runtime.baseDir, 'out', file);
}

function createMainWindow(initialTask?:string,detached=false): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 832,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#0b0b0d',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      additionalArguments:detached?['--conductor-thread-window']:[],
      preload: component('preload/index.js'),
      // Hardened boundary — the renderer gets no Node handle and runs
      // sandboxed with a dedicated origin. Loosening any of these is a
      // security regression (see design: Process & module boundaries).
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      nodeIntegration: false,
    },
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  const applicationUrl = RENDERER_DEV_URL ?? pathToFileURL(component('renderer/index.html')).href;
  const openInBrowser = (url: string): void => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  };
  window.webContents.setWindowOpenHandler(({ url }) => { openInBrowser(url); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => {
    if (!isApplicationUrl(url, applicationUrl)) { event.preventDefault(); openInBrowser(url); }
  });

  if(initialTask){
    const url=new URL(applicationUrl);
    url.hash='/work?thread='+encodeURIComponent(initialTask);
    void window.loadURL(url.href);
  } else if (RENDERER_DEV_URL !== undefined) {
    void window.loadURL(RENDERER_DEV_URL);
  } else {
    void window.loadFile(component('renderer/index.html'));
  }

  return window;
}

app.whenReady().then(async () => {
  if (!promptLinks.primary) return;
  // Compose the main-process services (store, domain, validated IPC router)
  // before opening the window so the renderer's first bridge calls resolve.
  const services: AppServices = await bootstrap(createElectronHost());

  let window = createMainWindow();
  const runtime = globalThis.conductorRuntime;
  if (runtime) {
    const initial = window.webContents;
    initial.once('did-finish-load', () => {
      if (!runtime.trial) { runtime.ready(); return; }
      const probe = setInterval(() => {
        if (initial.isDestroyed()) { clearInterval(probe); return; }
        void initial.executeJavaScript('Boolean(window.conductor && document.querySelector("#root > *"))')
          .then(ok => { if (ok) { clearInterval(probe); runtime.ready(); } })
          .catch(() => { /* the launcher handles startup timeouts */ });
      }, 250);
    });
  }
  promptLinks.attach(services, () => window);
  const children=new Map<string,BrowserWindow>();
  registerDesk(services, () => [window,...children.values()], (sender,taskId)=>{
    if(sender!==window){
      if(window.isDestroyed())window=createMainWindow(taskId);
      else services.router.emit(window.webContents,'desk.focus',taskId);
      window.show();
      window.focus();
      sender.close();
      return;
    }
    const existing=children.get(taskId);
    if(existing){existing.show();existing.focus();return;}
    const child=createMainWindow(taskId,true);
    children.set(taskId,child);
    const stop=services.taskEvents.subscribe((channel,payload)=>{
      if(!child.isDestroyed())services.router.emitPreRedacted(child.webContents,channel,payload);
    });
    child.once('closed',()=>{stop();children.delete(taskId);});
  });

  // Resolve the live renderer target each time so it survives window recreation
  // on `activate`. Shared by the theme relay and the task-event emitter.
  const getWebContents = (): Electron.WebContents | null => {
    if (window.isDestroyed()) {
      return null;
    }
    return window.webContents;
  };

  // Relay macOS appearance through the IPC event channel.
  registerThemeRelay({ router: services.router, getWebContents });

  // Let the orchestrator stream RUNNING execution events to the renderer.
  services.taskEvents.setWebContentsResolver(getWebContents);
  services.chatEvents.setWebContentsResolver(getWebContents);
  services.miniAppEvents.setWebContentsResolver(getWebContents);
  services.remoteConductor.setWebContentsResolver(getWebContents);

  // Let the data-control service surface the external-flow indicator (Req 21.1).
  services.externalFlowEvents.setWebContentsResolver(getWebContents);
  // Live connector state for the Connections screen. Defer background indexing,
  // health checks, and polling briefly so they never compete with first paint.
  services.connectorEvents.setWebContentsResolver(getWebContents);
  services.suggestionEvents.setWebContentsResolver(getWebContents);
  const deferredStartup = setTimeout(() => {
    services.connectorRuntime.start();
    services.mcp.startHealthChecks();
    void services.sandboxes.cleanupOrphans();
    services.quotaPolling.start();
    services.modelPricing.start();
    services.learningCron.start();
  }, 2_500);
  deferredStartup.unref?.();
  // When the user has turned auto-sync on, copy MCP servers installed in one
  // agent CLI into the others (add-only, respects per-CLI removals). It is off
  // by default. Delayed so it never competes with first paint.
  const deferredMcpSync = setTimeout(() => {
    void services.cliMcp.overview({ sync: true }).catch((error: unknown) => {
      console.warn('MCP sync failed:', error instanceof Error ? error.message : 'unavailable');
    });
  }, 8_000);
  deferredMcpSync.unref?.();
  app.on('before-quit', () => {
    clearTimeout(deferredStartup);
    clearTimeout(deferredMcpSync);
    void services.chat.stop();
    services.connectorRuntime.stop();
    services.learningCron.stop();
    services.quotaPolling.stop();
    services.modelPricing.stop();
    void services.mcp.stop();
    services.sandboxGateway.close();
    void services.sandboxes.stopAll();
  });

  app.on('activate', () => {
    if (window.isDestroyed()) {
      window = createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  // macOS apps conventionally stay alive until the user quits explicitly.
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
