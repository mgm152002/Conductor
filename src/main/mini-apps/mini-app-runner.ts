import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import type {
  MiniAppAction,
  MiniAppActionResult,
  MiniAppDetail,
  MiniAppFile,
  MiniAppInteractResult,
  MiniAppScreenshotResult,
  MiniAppSummary,
  MiniAppTemplate,
} from '@shared/mini-apps';

export interface MiniAppServiceHandle {
  readonly baseUrl: string;
  list(): MiniAppSummary[];
  get(id: string): MiniAppDetail;
  create(input: {
    name: string;
    description?: string;
    icon?: string;
    template?: MiniAppTemplate;
    workspaceId?: string | null;
    files?: readonly MiniAppFile[];
    data?: Record<string, unknown>;
  }): MiniAppDetail;
  updateMeta(input: { id: string; name?: string; description?: string; icon?: string }): MiniAppSummary;
  updateFiles(input: { id: string; files?: readonly MiniAppFile[]; deletePaths?: readonly string[] }): MiniAppDetail;
  readData(id: string, path?: string): unknown;
  updateData(input: { id: string; mode: 'replace' | 'patch'; data: Record<string, unknown> }): Record<string, unknown>;
  delete(id: string): { deleted: boolean; id: string };
  screenshotsDir(id: string): string;
}

interface RunInput {
  appId: string;
  url: string;
  screenshotsDir: string;
  width?: number;
  height?: number;
}

type ScreenshotInput = RunInput & { waitMs?: number };
type InteractInput = RunInput & { actions: readonly MiniAppAction[]; screenshot?: boolean };

export interface MiniAppRunner {
  screenshot(input: ScreenshotInput): Promise<MiniAppScreenshotResult>;
  interact(input: InteractInput): Promise<MiniAppInteractResult>;
}

function isLoopbackUrl(value: string): boolean {
  const url = URL.parse(value);
  return url !== null
    && (url.protocol === 'http:' || url.protocol === 'https:')
    && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
}

async function executeAction(contents: WebContents, action: MiniAppAction): Promise<unknown> {
  if (action.type === 'wait') {
    await contents.executeJavaScript(`new Promise(resolve => setTimeout(resolve, ${JSON.stringify(action.ms)}))`);
    return;
  }
  if (action.type === 'eval') {
    const value: unknown = await contents.executeJavaScript(action.script);
    const json = JSON.stringify(value);
    return json === undefined ? undefined : JSON.parse(json) as unknown;
  }

  const error: string | undefined = await contents.executeJavaScript(`(() => {
    try {
      const { type, selector, value } = ${JSON.stringify(action)};
      const element = document.querySelector(selector);
      if (!element) throw new Error('No element matches selector: ' + selector);
      if (type === 'click') {
        if (typeof element.click !== 'function') throw new Error('Element cannot be clicked: ' + selector);
        element.click();
        return;
      }
      if (type === 'select') {
        if (!(element instanceof HTMLSelectElement)) throw new Error('Expected a select element: ' + selector);
        element.value = value;
      } else {
        const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype
          : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : null;
        if (!prototype) throw new Error('Expected an input or textarea: ' + selector);
        // Use the native setter so controlled inputs observe the change.
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
      }
      element.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  })()`);
  if (error !== undefined) throw new Error(error);
}

async function captureScreenshot(contents: WebContents, screenshotsDir: string) {
  const img = await contents.capturePage();
  const png = img.toPNG();
  mkdirSync(screenshotsDir, { recursive: true });
  const screenshotPath = resolve(screenshotsDir, `verify-${Date.now()}-${randomUUID().slice(0, 8)}.png`);
  writeFileSync(screenshotPath, png);
  return { screenshotPath, screenshotDataUrl: `data:image/png;base64,${png.toString('base64')}` };
}

export class ElectronMiniAppRunner implements MiniAppRunner {
  async screenshot(input: ScreenshotInput): Promise<MiniAppScreenshotResult> {
    return this.withWindow(input, input.waitMs, async (contents, details) => ({
      ...details,
      title: contents.getTitle(),
      ...await captureScreenshot(contents, input.screenshotsDir),
    }));
  }

  async interact(input: InteractInput): Promise<MiniAppInteractResult> {
    return this.withWindow(input, undefined, async (contents, { appId, url, consoleErrors }) => {
      const actionResults: MiniAppActionResult[] = [];
      for (const [index, action] of input.actions.entries()) {
        try {
          const value = await executeAction(contents, action);
          actionResults.push({ index, type: action.type, ok: true, ...(value === undefined ? {} : { value }) });
        } catch (error) {
          actionResults.push({ index, type: action.type, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
      const domText: string = await contents.executeJavaScript("document.body?.innerText?.slice(0, 8000) ?? ''");
      return {
        appId,
        url,
        title: contents.getTitle(),
        domText,
        consoleErrors,
        actionResults,
        ...(input.screenshot ? await captureScreenshot(contents, input.screenshotsDir) : {}),
      };
    });
  }

  private async withWindow<T>(
    { appId, url, width = 1280, height = 800 }: RunInput,
    waitMs: number | undefined,
    run: (contents: WebContents, details: {
      appId: string; url: string; width: number; height: number; consoleErrors: string[];
    }) => Promise<T>,
  ): Promise<T> {
    if (!isLoopbackUrl(url)) throw new Error('Mini App runner requires a loopback HTTP(S) URL');
    const { BrowserWindow } = await import('electron');
    const win = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        partition: 'conductor-mini-app-runner',
      },
    });
    try {
      const contents = win.webContents;
      const consoleErrors: string[] = [];
      contents.session.setPermissionCheckHandler(() => false);
      contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      const restrictNavigation = (event: { url: string; preventDefault(): void }): void => {
        if (!isLoopbackUrl(event.url)) event.preventDefault();
      };
      contents.on('will-frame-navigate', restrictNavigation);
      contents.on('will-redirect', restrictNavigation);
      contents.on('console-message', (_event, level, message) => {
        if (level >= 2) consoleErrors.push(message);
      });
      contents.on('did-fail-load', (_event, code, description, failedUrl) => {
        consoleErrors.push(`Failed to load ${failedUrl}: ${description} (${code})`);
      });

      // loadURL resolves after did-finish-load.
      await contents.loadURL(url);
      await delay(waitMs ?? 350);
      return await run(contents, { appId, url, width, height, consoleErrors });
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  }
}
