import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// macOS starts apps from Finder/Dock with PATH=/usr/bin:/bin:/usr/sbin:/sbin,
// so Homebrew, npm and user-level installs (~/.local/bin, nvm) are invisible to
// a packaged Electron app. This builds the PATH a terminal would have: well-known
// install directories immediately (non-blocking) plus the user's login-shell PATH
// warmed asynchronously in the background. Used for CLI discovery, installs and
// launching agents.

let cached: string[] | undefined;
let warmPromise: Promise<string[]> | undefined;

function basePathEntries(): string[] {
  const home = homedir();
  return [...new Set([
    ...(process.env['PATH'] ?? '').split(delimiter),
    join(home, '.local/bin'),
    join(home, '.npm-global/bin'),
    join(home, '.bun/bin'),
    join(home, '.opencode/bin'),
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ])].filter((entry) => entry.length > 0);
}

async function loginShellPathAsync(): Promise<string[]> {
  if (process.env['VITEST'] !== undefined) return [];
  const shell = process.env['SHELL'];
  if (shell === undefined || !/^\/[\w/.-]+$/.test(shell)) return [];
  try {
    const { stdout } = await execFileAsync(shell, ['-ilc', 'printf "__PATH__%s__END__" "$PATH"'], {
      encoding: 'utf8', timeout: 4000,
    });
    const match = /__PATH__(.*)__END__/s.exec(stdout);
    return match?.[1]?.split(delimiter).filter(Boolean) ?? [];
  } catch {
    return [];
  }
}

/** Asynchronously warms the cached PATH with the user's login-shell PATH. */
export function warmSearchPath(): Promise<string[]> {
  if (warmPromise !== undefined) return warmPromise;
  warmPromise = loginShellPathAsync().then((shellEntries) => {
    const merged = [...new Set([
      ...(process.env['PATH'] ?? '').split(delimiter),
      ...shellEntries,
      ...basePathEntries(),
    ])].filter((entry) => entry.length > 0);
    cached = merged;
    return merged;
  });
  return warmPromise;
}

export function searchPathEntries(): string[] {
  if (cached !== undefined) return cached;
  cached = basePathEntries();
  if (process.env['VITEST'] === undefined) {
    void warmSearchPath();
  }
  return cached;
}

/** PATH string for child processes. */
export function searchPath(): string {
  return searchPathEntries().join(delimiter);
}

/** Environment variables from Conductor's own Electron/npm host that must not leak into child shells or agents. */
const HOST_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_RENDERER_URL',
  'ELECTRON_NO_ASAR',
  'NODE_ENV',
  'INIT_CWD',
]);

/** Environment for child processes with the full search PATH and host Electron/npm vars stripped. */
export function childEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (HOST_ENV_KEYS.has(key) || key.startsWith('npm_')) continue;
    env[key] = value;
  }
  env['PATH'] = searchPath();
  return env;
}
