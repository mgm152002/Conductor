import { app } from 'electron';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UPDATE_PUBLIC_KEY } from './public-key.js';
import { openRuntime } from './runtime.js';

// This entry point stays in the installed app. Only the primary process may
// consume a pending update. A second launch still hands off its prompt URL.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const baseDir = app.getAppPath();
  const restart = (): void => { app.relaunch(); app.quit(); };
  let timer: NodeJS.Timeout | undefined;
  const runtime = openRuntime({
    target: 'desktop', base: app.getVersion(), baseDir, key: UPDATE_PUBLIC_KEY,
    root: join(app.getPath('userData'), 'updates'), restart,
    onReady: () => clearTimeout(timer),
  });
  globalThis.conductorRuntime = runtime;
  if (runtime.trial) {
    timer = setTimeout(() => { app.relaunch(); app.exit(1); }, 60_000);
  }
  const patched = join(runtime.out, 'main/index.js');
  const usePatch = runtime.version !== runtime.base && existsSync(patched);
  if (usePatch) {
    // Patched ESM lives outside app.asar. Resolve its external dependencies
    // against the immutable installed package, including native modules.
    const prefix = pathToFileURL(runtime.out + '/').href;
    registerHooks({
      resolve(specifier, context, next) {
        if (context.parentURL?.startsWith(prefix) && !/^(?:\.|\/|[a-z]+:)/i.test(specifier)) {
          return next(specifier, { ...context, parentURL: import.meta.url });
        }
        return next(specifier, context);
      },
    });
  }
  try {
    await import(usePatch ? pathToFileURL(patched).href : './desktop-entry.js');
  } catch (error) {
    console.error('Desktop startup failed', error);
    if (runtime.trial) app.relaunch();
    app.exit(1);
  }
}
