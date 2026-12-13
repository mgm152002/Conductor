import { fork } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UPDATE_PUBLIC_KEY } from './public-key.js';
import { openRuntime } from './runtime.js';

// Keep the original PID, environment, command line and log streams across
// upgrades, including on hosts started with nohup rather than systemd.
if (process.argv.slice(2).some(arg => arg === '--help' || arg === '-h')) {
  // Inspecting CLI usage must not consume the pending update.
  await import(new URL('./cloud-entry.js', import.meta.url).href);
} else if (process.env['CONDUCTOR_UPDATE_CHILD'] !== '1' || !process.send) {
  let stopping = false;
  function start(): void {
    const child = fork(fileURLToPath(import.meta.url), process.argv.slice(2), {
      stdio: 'inherit', env: { ...process.env, CONDUCTOR_UPDATE_CHILD: '1' },
    });
    let retry = false;
    let deadline: NodeJS.Timeout | undefined;
    child.on('message', message => {
      if (message === 'trial') {
        retry = true;
        deadline = setTimeout(() => child.kill('SIGKILL'), 120_000);
      } else if (message === 'ready') {
        retry = false;
        clearTimeout(deadline);
      } else if (message === 'restart') {
        retry = true;
        child.kill('SIGTERM');
        deadline = setTimeout(() => child.kill('SIGKILL'), 60_000);
      }
    });
    const stop = (): void => { stopping = true; child.kill('SIGTERM'); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    child.once('exit', code => {
      clearTimeout(deadline);
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      if (retry && !stopping) start();
      else process.exitCode = code ?? 1;
    });
  }
  start();
} else {
  delete process.env['CONDUCTOR_UPDATE_CHILD'];
  const baseDir = fileURLToPath(new URL('../../', import.meta.url));
  const base = JSON.parse(readFileSync(join(baseDir, 'package.json'), 'utf8')).version as string;
  const runtime = openRuntime({
    target: 'cloud', base, baseDir, key: UPDATE_PUBLIC_KEY,
    root: join(baseDir, '.runtime/updates'),
    restart: () => { process.send?.('restart'); },
    onReady: () => { process.send?.('ready'); },
  });
  globalThis.conductorRuntime = runtime;
  if (runtime.trial) process.send('trial');
  const patched = join(runtime.out, 'main/headless.js');
  const entry = runtime.version !== base && existsSync(patched) ? pathToFileURL(patched).href : './cloud-entry.js';
  await import(entry);
}
