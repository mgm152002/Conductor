import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { REPO_CONFIG_PATH, RepoConfig, type RepoConfigView } from '@shared/repo-config';
import type { Store } from '../db/types';

// Loads `.conductor/config.json` and runs its worktree lifecycle hooks.
// Setup and cleanup commands come from the checked-in file of the worktree
// itself (the committed version at the thread's starting commit), never from
// renderer input. They run in that worktree only.

const MAX_BYTES = 256 * 1024;
const MAX_OUTPUT = 64 * 1024;
export const DEFAULT_HOOK_TIMEOUT_MS = 10 * 60_000;

export async function loadRepoConfig(dir: string): Promise<RepoConfigView & { timeoutMs: number }> {
  const empty = { found: false, actions: [], setup: [], cleanup: [], timeoutMs: DEFAULT_HOOK_TIMEOUT_MS };
  const file = join(dir, REPO_CONFIG_PATH);
  const entry = await lstat(file).catch(() => undefined);
  if (entry === undefined) return empty;
  // A link could point anywhere on disk; only a plain file in the repo counts.
  if (!entry.isFile()) return { ...empty, found: true, error: `${REPO_CONFIG_PATH} must be a regular file.` };
  if (entry.size > MAX_BYTES) return { ...empty, found: true, error: `${REPO_CONFIG_PATH} is larger than 256 KB.` };
  let json: unknown;
  try { json = JSON.parse(await readFile(file, 'utf8')); } catch { return { ...empty, found: true, error: `${REPO_CONFIG_PATH} is not valid JSON.` }; }
  const parsed = RepoConfig.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ...empty, found: true, error: `${REPO_CONFIG_PATH}: ${issue?.path.join('.') || 'file'} ${issue?.message ?? 'is invalid'}` };
  }
  const { actions, setup, cleanup, timeoutSeconds } = parsed.data;
  return { found: true, actions, setup, cleanup, timeoutMs: timeoutSeconds !== undefined ? timeoutSeconds * 1000 : DEFAULT_HOOK_TIMEOUT_MS };
}

export interface HookResult { command: string; code: number | null; output: string; timedOut: boolean }

/** Run one command in a login shell (so PATH matches the user's terminal), killing its process group on timeout. */
export function runHook(command: string, cwd: string, timeoutMs: number, env: Record<string, string> = {}): Promise<HookResult> {
  return new Promise((resolve) => {
    const shell = process.env['SHELL'] || '/bin/sh';
    let output = '';
    let timedOut = false;
    const child = spawn(shell, ['-lc', command], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    const append = (chunk: Buffer): void => { output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const kill = (signal: NodeJS.Signals): void => {
      try { if (child.pid !== undefined) process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } }
    };
    const timer = setTimeout(() => { timedOut = true; kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 3000).unref(); }, timeoutMs);
    child.on('error', (error) => { clearTimeout(timer); resolve({ command, code: null, output: output + String(error.message), timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ command, code: timedOut ? null : code, output, timedOut }); });
  });
}

/** Run commands in order, stopping at the first failure. */
export async function runHooks(commands: readonly string[], cwd: string, timeoutMs: number, env: Record<string, string> = {}): Promise<{ ok: boolean; results: HookResult[] }> {
  const results: HookResult[] = [];
  for (const command of commands) {
    const result = await runHook(command, cwd, timeoutMs, env);
    results.push(result);
    if (result.code !== 0) return { ok: false, results };
  }
  return { ok: true, results };
}

const hookEnv = (root: string, path: string): Record<string, string> => ({ CONDUCTOR_ROOT_PATH: root, CONDUCTOR_WORKSPACE_PATH: path });

export function describeHooks(kind: 'Setup' | 'Cleanup', run: { ok: boolean; results: HookResult[] }): { message: string; detail: string } {
  const failed = run.results.find((r) => r.code !== 0);
  const message = run.ok ? `${kind} finished (${run.results.length} command${run.results.length === 1 ? '' : 's'})`
    : failed?.timedOut ? `${kind} timed out: ${failed.command}` : `${kind} failed: ${failed?.command ?? ''}${failed?.code !== null && failed?.code !== undefined ? ` (exit ${failed.code})` : ''}`;
  const detail = run.results.map((r) => `$ ${r.command}\n${r.output.trimEnd()}${r.timedOut ? '\n[timed out]' : r.code !== 0 ? `\n[exit ${r.code ?? 'error'}]` : ''}`).join('\n\n');
  return { message, detail };
}

/**
 * Run the repository's `setup` commands in a worktree Conductor just created,
 * reported as a thread activity entry on the task (running, then completed or
 * failed with the captured output). A failure is reported but does not move
 * the work anywhere: the agent still runs in the new worktree, never in the
 * primary checkout.
 */
export async function runWorktreeSetup(deps: { store: Store; notify?: (taskId: string) => void }, taskId: string, root: string, path: string): Promise<{ ok: boolean } | undefined> {
  const config = await loadRepoConfig(path);
  const log = (key: string, status: string, message: string, detail?: string): void => {
    deps.store.db.prepare("INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at) VALUES (?, ?, NULL, 'log', ?, ?)")
      .run(randomUUID(), taskId, JSON.stringify({ key, kind: 'command', status, phase: 'setup', worktreeSetup: true, message, ...(detail !== undefined ? { detail } : {}) }), new Date().toISOString());
    try { deps.notify?.(taskId); } catch { /* observers never affect setup */ }
  };
  const key = `worktree-setup:${randomUUID()}`;
  if (config.error !== undefined) { log(key, 'failed', 'Repository configuration ignored', config.error); return { ok: false }; }
  if (config.setup.length === 0) return undefined;
  log(key, 'running', `Running worktree setup (${config.setup.length} command${config.setup.length === 1 ? '' : 's'})`);
  const run = await runHooks(config.setup, path, config.timeoutMs, hookEnv(root, path));
  const { message, detail } = describeHooks('Setup', run);
  log(key, run.ok ? 'completed' : 'failed', message, detail);
  return { ok: run.ok };
}

/** Run `cleanup` commands in a worktree about to be removed. Never throws. */
export async function runWorktreeCleanup(root: string, path: string): Promise<{ ok: boolean; message: string } | undefined> {
  const config = await loadRepoConfig(path).catch(() => undefined);
  if (config === undefined || config.error !== undefined || config.cleanup.length === 0) return undefined;
  const run = await runHooks(config.cleanup, path, config.timeoutMs, hookEnv(root, path)).catch(() => ({ ok: false, results: [] }));
  return { ok: run.ok, message: describeHooks('Cleanup', run).message };
}
