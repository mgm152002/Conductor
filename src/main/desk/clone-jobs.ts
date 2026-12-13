import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { CloneJob, ClonePhase } from '@shared/desk';

// Background `git clone`: the Add Project dialog starts a job and may close
// while it runs. Progress comes from `git clone --progress` (stderr, lines
// separated by \r) and is pushed over the `desk.clone` event channel. On
// success the folder is registered as a project; on cancel or failure the
// partially written destination folder is removed.

const PHASES: readonly { match: RegExp; phase: ClonePhase; from: number; to: number }[] = [
  { match: /^(?:remote: )?Enumerating objects/, phase: 'counting', from: 0, to: 2 },
  { match: /^(?:remote: )?Counting objects/, phase: 'counting', from: 2, to: 4 },
  { match: /^(?:remote: )?Compressing objects/, phase: 'compressing', from: 4, to: 6 },
  { match: /^Receiving objects/, phase: 'receiving', from: 6, to: 80 },
  { match: /^Resolving deltas/, phase: 'resolving', from: 80, to: 95 },
  { match: /^(?:Updating files|Checking out files)/, phase: 'checkout', from: 95, to: 100 },
];

/** The latest progress report in a chunk of `git clone --progress` stderr. */
export function parseCloneProgress(text: string): { phase: ClonePhase; phasePercent: number; percent: number } | undefined {
  const lines = text.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    const step = PHASES.find((p) => p.match.test(line));
    if (step === undefined) continue;
    const match = /(\d{1,3})%/.exec(line);
    const phasePercent = match ? Math.min(100, Number(match[1])) : 0;
    return { phase: step.phase, phasePercent, percent: Math.round(step.from + (step.to - step.from) * phasePercent / 100) };
  }
  return undefined;
}

/** Folder name `git clone` would choose for a URL, or undefined if unsafe. */
export function cloneFolderName(url: string): string | undefined {
  const name = url.replace(/[?#].*$/, '').split('/').filter(Boolean).at(-1)?.replace(/\.git$/, '');
  return name && /^\w[\w.-]*$/.test(name) ? name : undefined;
}

export interface CloneDeps {
  /** Register the cloned folder as a project; the result is reported to the renderer. */
  register: (input: { name: string; rootPath: string }) => { id: string } | Promise<{ id: string }>;
  emit: (job: CloneJob) => void;
  spawnFn?: typeof spawn;
}

interface Running { job: CloneJob; child?: ChildProcess; cancelled: boolean; done: Promise<void> }

export class CloneJobs {
  private readonly jobs = new Map<string, Running>();
  constructor(private readonly deps: CloneDeps) {}

  list(): CloneJob[] { return [...this.jobs.values()].map((r) => r.job); }

  /** Wait for a job to finish (tests and shutdown). */
  async settled(id: string): Promise<CloneJob | undefined> {
    await this.jobs.get(id)?.done;
    return this.jobs.get(id)?.job;
  }

  start(input: { folder: string; url: string; name?: string; index: boolean }): CloneJob {
    const folderName = cloneFolderName(input.url);
    if (folderName === undefined) throw new Error('Enter a repository URL');
    const target = join(input.folder, folderName);
    if (existsSync(target) || [...this.jobs.values()].some((r) => r.job.target === target && r.job.state === 'running')) throw new Error('That destination already exists');
    const job: CloneJob = {
      id: randomUUID(), url: input.url, target, name: input.name?.trim() || folderName, index: input.index,
      state: 'running', phase: 'starting', percent: 0, phasePercent: 0, startedAt: new Date().toISOString(),
    };
    const running: Running = { job, cancelled: false, done: Promise.resolve() };
    this.jobs.set(job.id, running);
    running.done = this.run(running);
    this.emit(running);
    return job;
  }

  cancel(id: string): void {
    const running = this.jobs.get(id);
    if (running === undefined || running.job.state !== 'running') return;
    running.cancelled = true;
    running.child?.kill('SIGTERM');
  }

  /** Forget finished jobs (the renderer dismissed them). */
  dismiss(id: string): void {
    if (this.jobs.get(id)?.job.state !== 'running') this.jobs.delete(id);
  }

  /** Stop every running clone (app quit); their folders are removed. */
  async close(): Promise<void> {
    for (const id of this.jobs.keys()) this.cancel(id);
    await Promise.all([...this.jobs.values()].map((r) => r.done));
  }

  private emit(running: Running): void {
    try { this.deps.emit({ ...running.job }); } catch { /* window gone */ }
  }

  private async run(running: Running): Promise<void> {
    const { job } = running;
    let tail = '';
    const code = await new Promise<number | null>((resolve) => {
      const child = (this.deps.spawnFn ?? spawn)('git', ['clone', '--progress', '--', job.url, job.target], {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      });
      running.child = child;
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        tail = (tail + chunk).slice(-4000);
        const progress = parseCloneProgress(chunk);
        if (progress === undefined || running.cancelled) return;
        if (progress.phase === job.phase && progress.percent === job.percent) return;
        Object.assign(job, progress);
        this.emit(running);
      });
      child.once('error', (error) => { tail += '\n' + error.message; resolve(null); });
      child.once('close', (exit) => { resolve(exit); });
    });
    delete running.child;
    if (code === 0 && !running.cancelled) {
      try {
        const workspace = await this.deps.register({ name: job.name, rootPath: job.target });
        Object.assign(job, { state: 'done', phase: 'checkout', percent: 100, phasePercent: 100, workspaceId: workspace.id });
      } catch (error) {
        Object.assign(job, { state: 'failed', error: error instanceof Error ? error.message : String(error) });
      }
    } else {
      await rm(job.target, { recursive: true, force: true }).catch(() => undefined);
      const reason = tail.split(/[\r\n]+/).map((l) => l.trim()).filter((l) => /^(fatal|error):/.test(l)).at(-1);
      Object.assign(job, running.cancelled ? { state: 'cancelled' } : { state: 'failed', error: reason ?? 'git clone failed' });
    }
    job.finishedAt = new Date().toISOString();
    this.emit(running);
  }
}
