import { app, BrowserWindow, ipcMain, shell } from 'electron';
import { contentBounds } from '@shared/content-bounds';
import { ElectronMarketplaceCatalog } from './mcp/marketplace-catalog';
import type { BootstrapHost } from './bootstrap';

/** Electron desktop implementation of {@link BootstrapHost}. */
export function createElectronHost(): BootstrapHost {
  return {
    dataDir: app.getPath('userData'),
    version: globalThis.conductorRuntime?.version ?? app.getVersion(),
    isPackaged: app.isPackaged,
    execPath: app.getPath('exe'),
    ipcMain,
    openExternal: (url) => shell.openExternal(url),
    onBeforeQuit: (listener) => { app.once('before-quit', listener); },
    quit: () => { app.quit(); },
    marketplaceCatalog: new ElectronMarketplaceCatalog(),
    renderVisual: async (html) => {
      const win = new BrowserWindow({
        show: false, width: 1400, height: 1000,
        webPreferences: { sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false, offscreen: true },
      });
      try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        // The visual's assembly animation finishes within ~900 ms.
        await new Promise((resolve) => { setTimeout(resolve, 950); });
        const captured = await win.webContents.capturePage();
        // The diagram rarely fills the window: crop away the surrounding
        // white so it embeds at full size instead of as a tiny card inside
        // a big white frame.
        const capSize = captured.getSize();
        const bounds = contentBounds(captured.toBitmap(), capSize.width, capSize.height);
        const image = bounds !== null ? captured.crop(bounds) : captured;
        const size = image.getSize();
        const resized = size.width > 1400 ? image.resize({ width: 1400 }) : image;
        const finalSize = resized.getSize();
        return { dataBase64: resized.toPNG().toString('base64'), width: finalSize.width, height: finalSize.height };
      } finally {
        if (!win.isDestroyed()) win.destroy();
      }
    },
  };
}
