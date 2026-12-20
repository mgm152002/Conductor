import { resolve } from 'node:path';
import { app, systemPreferences, type BrowserWindow } from 'electron';
import { CONVERSATION_SCHEMAS as C, PROMPT_LINK_SCHEME, parsePromptLink, promptLinkFromArgv, type PromptLink } from '@shared/conversation';
import type { AppServices } from './bootstrap';

// Desktop-only conversation plumbing:
// * conductor://prompt?text=&project=&model=&pr= links. Conductor registers as
//   the scheme's handler; a link opened while it runs arrives as `open-url`
//   (macOS) or in a second instance's argv (which then exits). Links are
//   validated and length-limited, and only ever prefill a new draft in the
//   renderer for the user to review; nothing is sent automatically.
// * Microphone access for dictation (macOS asks once, then System Settings).

export interface PromptLinks {
  /** False in a second instance, which hands its link over and quits. */
  readonly primary: boolean;
  attach(services: AppServices, window: () => BrowserWindow): void;
}

/** Call at startup, before `app.whenReady`, so a cold-start `open-url` is not missed. */
export function installPromptLinks(): PromptLinks {
  // Dev runs (`electron-vite dev`) and explicit multi-instance launches must be
  // able to open alongside an already-running Conductor.app without hitting its
  // single-instance lock or hijacking the installed conductor:// handler.
  const allowMultiInstance =
    process.env['ELECTRON_RENDERER_URL'] !== undefined ||
    process.env['CONDUCTOR_ALLOW_MULTI_INSTANCE'] === '1';
  const primary = allowMultiInstance || app.hasSingleInstanceLock() || app.requestSingleInstanceLock();
  if (!primary) { app.quit(); return { primary, attach: () => undefined }; }
  if (!allowMultiInstance) {
    if (process.defaultApp && process.argv[1] !== undefined) app.setAsDefaultProtocolClient(PROMPT_LINK_SCHEME, process.execPath, [resolve(process.argv[1])]);
    else app.setAsDefaultProtocolClient(PROMPT_LINK_SCHEME);
  }

  let pending: PromptLink | null = null;
  let deliver: ((link: PromptLink) => void) | undefined;
  const open = (raw: string): void => {
    const link = parsePromptLink(raw);
    if (link === null) return; // malformed or oversized: ignored
    pending = link;
    deliver?.(link);
  };
  app.on('open-url', (event, url) => { event.preventDefault(); open(url); });
  const cold = promptLinkFromArgv(process.argv);
  if (cold !== undefined) open(cold);

  return {
    primary,
    attach(services, window) {
      deliver = (link) => {
        const target = window();
        if (target.isDestroyed()) return;
        if (target.isMinimized()) target.restore();
        target.show();
        target.focus();
        // A window still loading pulls the link with prompt.pending once mounted.
        if (!target.webContents.isLoading()) { pending = null; services.router.emit(target.webContents, 'prompt.link', link); }
      };
      app.on('second-instance', (_event, argv) => {
        const url = promptLinkFromArgv(argv);
        if (url !== undefined) open(url);
        else { const target = window(); if (!target.isDestroyed()) { target.show(); target.focus(); } }
      });
      services.router.handle('prompt.pending', C['prompt.pending'], () => { const link = pending; pending = null; return link; }, { localOnly: true });
      services.router.handle('dictation.microphone', C['dictation.microphone'], async () => {
        if (process.platform !== 'darwin') return true;
        const status = systemPreferences.getMediaAccessStatus('microphone');
        if (status === 'granted') return true;
        if (status === 'denied' || status === 'restricted') return false;
        return systemPreferences.askForMediaAccess('microphone');
      }, { localOnly: true });
    },
  };
}
