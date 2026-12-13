import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractPatch, isVersion, verifyPatch, type Target } from './payload.js';

export interface Runtime {
  target: Target;
  trial: boolean;
  base: string;
  version: string;
  baseDir: string;
  out: string;
  stage: (version: string, bytes: Buffer) => void;
  ready: () => void;
  restart: () => void;
}

declare global {
  var conductorRuntime: Runtime | undefined;
}

// Keep the last healthy package until the new process acknowledges startup.
// Consuming pending before import makes crashes revert on the next launch.
export function openRuntime(options: {
  target: Target; base: string; baseDir: string; root: string; key: string;
  restart: () => void; onReady: () => void;
}): Runtime {
  const { target, base, baseDir, key } = options;
  const dir = join(options.root, target, base);
  // A read-only installation can still run its built-in version.
  if (!isVersion(base)) throw Error('Invalid installed version.');
  const pending = join(dir, 'pending');
  const active = join(dir, 'active');
  const archive = (v: string): string => join(dir, v + '.bin');
  function atomic(file: string, data: Buffer | string): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = file + '.' + process.pid;
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, file);
  }
  let version = base;
  let out = join(baseDir, 'out');
  let trial = false;
  for (const pointer of [pending, active]) {
    if (!existsSync(pointer)) continue;
    try {
      const candidate = readFileSync(pointer, 'utf8');
      if (pointer === pending) rmSync(pointer);
      if (!isVersion(candidate) || candidate.localeCompare(base, 'en', { numeric: true }) <= 0) throw Error('Invalid release version');
      const patch = verifyPatch(readFileSync(archive(candidate)), key, { target, base, version: candidate });
      const next = mkdtempSync(join(dir, 'run-' + process.pid + '-'));
      writeFileSync(join(next, 'package.json'), '{"type":"module"}');
      extractPatch(patch, next);
      out = next;
      version = candidate;
      trial = pointer === pending;
      break;
    } catch (error) {
      console.error('Skipping unusable update', error);
    }
  }
  // Only prune after a healthy start. A Cloud host can have more than one
  // process using the same install, so leave other live processes alone.
  function prune(): void {
    if (!existsSync(dir) || existsSync(pending)) return;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const run = /^run-(\d+)-[a-zA-Z0-9]+$/.exec(name);
      if (run && path !== out) {
        try { process.kill(Number(run[1]), 0); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') rmSync(path, { recursive: true, force: true });
        }
      } else if (name.endsWith('.bin') && isVersion(name.slice(0, -4)) && path !== archive(version)) {
        rmSync(path, { force: true });
      }
    }
  }
  return {
    base, target, version, baseDir, out, trial,
    stage(next, bytes) {
      verifyPatch(bytes, key, { target, base, version: next });
      if (next.localeCompare(version, 'en', { numeric: true }) <= 0) throw Error('Refusing older update.');
      atomic(archive(next), bytes);
      atomic(pending, next);
    },
    ready() {
      if (trial) atomic(active, version);
      options.onReady();
      try { prune(); } catch (error) { console.warn('Update cleanup failed', error); }
    },
    restart: options.restart,
  };
}
