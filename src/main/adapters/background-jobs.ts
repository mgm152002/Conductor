import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// Background jobs for every agent CLI. An agent may start a command in the
// background and end its turn, expecting to be told when it finishes. In
// Conductor the run used to end with the turn, which killed those commands.
// Instead, the adapter notes the CLI's processes before a turn, finds the new
// shell commands still running after it, waits for them, and then gives the
// agent a follow-up turn in the same session to report their results.

export interface ProcessInfo { pid: number; ppid: number; pgid: number; command: string }
export interface BackgroundJob { pid: number; command: string }

/** How long Conductor keeps a run open for an agent's background jobs. */
export const BACKGROUND_WAIT_MS = 30 * 60_000;
/** Follow-up turns per run for background jobs, so a loop cannot run forever. */
export const BACKGROUND_ROUNDS = 3;

/** Told to every agent, so it ends its turn knowing what happens next. */
export const BACKGROUND_JOBS_INSTRUCTION =
  ' Background commands: if you start commands in the background and end your turn, Conductor keeps this run open, waits for those commands to finish, and then sends you a follow-up message in this same session; read their output then and give the final answer. Never stop at "I will wait for the results": either wait for them yourself or end your turn and finish when that follow-up arrives.';

export function parsePs(output: string): ProcessInfo[] {
  const rows: ProcessInfo[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match !== null) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4]!.trim() });
  }
  return rows;
}

/** Every process on this machine (empty where `ps` is unavailable). */
export async function listProcesses(): Promise<ProcessInfo[]> {
  if (process.platform === 'win32') return [];
  try {
    const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return parsePs(stdout);
  } catch {
    return [];
  }
}

/** The CLI's descendants plus anything left in its process group (orphans after it exits). */
export function processFamily(rootPid: number, table: readonly ProcessInfo[]): Set<number> {
  const family = new Set<number>();
  for (const row of table) if (row.pgid === rootPid && row.pid !== rootPid) family.add(row.pid);
  // Then every descendant of the CLI or of a group member, to a fixed point.
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of table) {
      if (row.pid !== rootPid && !family.has(row.pid) && (row.ppid === rootPid || family.has(row.ppid))) { family.add(row.pid); grew = true; }
    }
  }
  return family;
}

/** Long-lived helpers a CLI starts for itself (MCP servers, language servers, Codex computer-use / JS REPL helpers), not the agent's jobs. */
export const HELPER = /modelcontextprotocol|\bmcp\b|mcp[-_]|[-_]mcp|language-?server|langserver|\blsp\b|--stdio\b|grpc\+stdio|\bnode_repl\b|[\\/]cua_node[\\/]|[\\/]\.tmp[^\\/\s]+[\\/](?:kernel|trusted-worker)\.js\b|\b(gopls|rust-analyzer|clangd|jdtls|sourcekit-lsp)\b|daemon|app-server|SkyComputerUse|CUALockScreenGuardian|Codex Computer Use\.app|codex-(?:code-mode-host|exec-server)|[\\/]\.codex[\\/]computer-use[\\/]|\.app[\\/]Contents[\\/](?:SharedSupport|Helpers|XPCServices)[\\/]/i;

/** Persistent dev/watch servers that are meant to stay alive after a turn rather than exit. */
export const PERSISTENT_SERVER = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview|serve|watch)\b|\belectron-vite\s+(?:dev|preview)\b|\b(?:vite|next|nuxt|astro|remix|svelte-kit)\s+(?:dev|preview)\b|\bwebpack(?:-dev-server)?\s+serve\b|\b(?:nodemon|tsx\s+watch)\b/i;

/** Runtimes a CLI may be launched through; their folder says nothing about the CLI. */
const INTERPRETER = /^(node|bun|deno|python[\d.]*|ruby|java|sh|bash|zsh)$/;

/**
 * The folder holding the CLI's own executables (e.g. Codex's release `bin`,
 * which also holds `codex-code-mode-host`), resolved through symlinks; a
 * process run from there is part of the CLI, not a job the agent started.
 */
export function cliBinDir(rootCommand: string | undefined, resolve: (path: string) => string = realpathSync): string | undefined {
  const exe = rootCommand?.split(/\s+/)[0];
  if (exe === undefined || !exe.startsWith('/')) return undefined;
  try {
    const real = resolve(exe);
    return INTERPRETER.test(basename(real)) ? undefined : dirname(real);
  } catch {
    return undefined;
  }
}

const runsFrom = (command: string, dir: string | undefined): boolean => {
  const exe = command.split(/\s+/)[0];
  return dir !== undefined && exe !== undefined && dirname(exe) === dir;
};

/** A shell with no command (`zsh -l`, `bash -i`) is an idle terminal, not a job. */
function isIdleShell(command: string): boolean {
  const [exe, ...args] = command.split(/\s+/);
  if (exe === undefined || !/(^|\/)-?(sh|bash|zsh|dash|fish)$/.test(exe)) return false;
  return !args.some((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
}

const isJob = (command: string, binDir?: string): boolean => !isIdleShell(command) && !HELPER.test(command) && !PERSISTENT_SERVER.test(command) && !runsFrom(command, binDir);

/**
 * Processes the agent started during the turn that are still running, i.e.
 * new members of the CLI's family that are not its own helpers; outermost
 * only, so a job's children are not counted again. A shell running a single
 * command often replaces itself with that command, so the job is the
 * process, not necessarily a shell.
 */
export function backgroundJobs(rootPid: number, table: readonly ProcessInfo[], before: ReadonlySet<number>, binDir?: string): BackgroundJob[] {
  const family = processFamily(rootPid, table);
  const shells = table.filter((row) => family.has(row.pid) && !before.has(row.pid) && isJob(row.command, binDir));
  const shellPids = new Set(shells.map((row) => row.pid));
  const byPid = new Map(table.map((row) => [row.pid, row]));
  const nested = (row: ProcessInfo): boolean => {
    for (let parent = byPid.get(row.ppid); parent !== undefined; parent = byPid.get(parent.ppid)) {
      if (shellPids.has(parent.pid) || PERSISTENT_SERVER.test(parent.command)) return true;
      if (parent.pid === rootPid || parent.pid <= 1) return false;
    }
    return false;
  };
  return shells.filter((row) => !nested(row)).map((row) => ({ pid: row.pid, command: row.command }));
}

/** Process ids in the CLI's family right now (the "before" for the next turn). */
export async function familySnapshot(rootPid: number | undefined): Promise<Set<number>> {
  return rootPid === undefined ? new Set() : processFamily(rootPid, await listProcesses());
}

/** Background jobs left running by the turn that just ended. */
export async function pendingJobs(rootPid: number | undefined, before: ReadonlySet<number>): Promise<BackgroundJob[]> {
  if (rootPid === undefined) return [];
  const table = await listProcesses();
  const binDir = cliBinDir(table.find((row) => row.pid === rootPid)?.command);
  return backgroundJobs(rootPid, table, before, binDir);
}

export function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export async function waitForJobs(jobs: readonly BackgroundJob[], options: {
  isAlive?: (pid: number) => boolean; pollMs?: number; maxMs?: number; signal?: AbortSignal;
} = {}): Promise<'done' | 'timeout' | 'aborted'> {
  const alive = options.isAlive ?? isPidAlive;
  const pollMs = options.pollMs ?? 2_000;
  const deadline = Date.now() + (options.maxMs ?? BACKGROUND_WAIT_MS);
  while (true) {
    if (options.signal?.aborted === true) return 'aborted';
    if (jobs.every((job) => !alive(job.pid))) return 'done';
    if (Date.now() >= deadline) return 'timeout';
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, pollMs);
      options.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
}

const shortCommand = (command: string): string => (command.length > 300 ? `${command.slice(0, 299)}…` : command);

/** One log line for the thread while Conductor waits. */
export function waitingMessage(jobs: readonly BackgroundJob[]): string {
  return `Waiting for ${jobs.length} background job${jobs.length === 1 ? '' : 's'} to finish`;
}

export function jobsDetail(jobs: readonly BackgroundJob[]): string {
  return jobs.map((job) => shortCommand(job.command)).join('\n');
}

/** Stop jobs the user cancelled: their process group when they lead one, else the process. */
export function stopJobs(jobs: readonly BackgroundJob[]): void {
  for (const job of jobs) {
    try { process.kill(-job.pid, 'SIGTERM'); } catch {
      try { process.kill(job.pid, 'SIGTERM'); } catch { /* already gone */ }
    }
  }
}

/**
 * Wait for the jobs, showing one activity row in the thread that turns from
 * running to done. On abort (the run was cancelled) the jobs are stopped.
 */
export async function waitForBackground(
  jobs: readonly BackgroundJob[],
  log: (entry: Record<string, unknown>) => void,
  source: string,
  signal?: AbortSignal,
  options: { isAlive?: (pid: number) => boolean; pollMs?: number; maxMs?: number } = {},
): Promise<'done' | 'timeout' | 'aborted'> {
  const key = `background:${jobs.map((job) => job.pid).join(',')}`;
  const detail = jobsDetail(jobs);
  log({ message: waitingMessage(jobs), detail, kind: 'tool', key, status: 'running', source });
  const outcome = await waitForJobs(jobs, { ...options, ...(signal !== undefined ? { signal } : {}) });
  if (outcome === 'aborted') stopJobs(jobs);
  const plural = jobs.length === 1 ? '' : 's';
  log({
    message: outcome === 'done' ? `Background job${plural} finished` : outcome === 'timeout'
      ? `Stopped waiting for background job${plural} after ${BACKGROUND_WAIT_MS / 60_000} minutes` : `Stopped background job${plural}`,
    detail, kind: 'tool', key, status: outcome === 'done' ? 'completed' : 'neutral', source,
  });
  return outcome;
}

/** The follow-up turn sent once the jobs are done (or the wait hit its cap). */
export function jobsFinishedPrompt(jobs: readonly BackgroundJob[], outcome: 'done' | 'timeout'): string {
  const list = jobs.map((job) => `- ${shortCommand(job.command)}`).join('\n');
  return outcome === 'done'
    ? `Conductor: the background command(s) you started have finished:\n${list}\nRead their output now and finish the task: give the user the final results. Do not start the same work again.`
    : `Conductor: these background command(s) are still running after ${BACKGROUND_WAIT_MS / 60_000} minutes:\n${list}\nReport what they have produced so far and finish the task without waiting for them.`;
}
