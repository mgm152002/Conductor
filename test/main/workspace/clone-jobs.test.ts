import { execFileSync, type spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { CloneJobs, cloneFolderName, parseCloneProgress } from '../../../src/main/desk/clone-jobs';
import type { CloneJob } from '../../../src/shared/desk';

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

/** A fake `git clone` child: writes into the target, then exits when told (or when killed). */
function fakeSpawn(behaviour: { chunks: string[]; exit?: number }) {
  const children: (EventEmitter & { kill: () => boolean })[] = [];
  const fn = ((_cmd: string, args: readonly string[]) => {
    const target = args.at(-1)!;
    mkdirSync(join(target, '.git'), { recursive: true });
    writeFileSync(join(target, 'partial.pack'), 'x');
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stderr,
      kill: () => { setImmediate(() => child.emit('close', null)); return true; },
    });
    children.push(child);
    setImmediate(() => {
      for (const chunk of behaviour.chunks) stderr.write(chunk);
      if (behaviour.exit !== undefined) setImmediate(() => child.emit('close', behaviour.exit));
    });
    return child;
  }) as unknown as typeof spawn;
  return { fn, children };
}

describe('clone progress parsing', () => {
  it('maps git phases to an overall percentage', () => {
    expect(parseCloneProgress('Cloning into \'x\'...\n')).toBeUndefined();
    expect(parseCloneProgress('remote: Counting objects:  50% (5/10)\r')).toMatchObject({ phase: 'counting', phasePercent: 50, percent: 3 });
    expect(parseCloneProgress('Receiving objects:   0% (0/100)\rReceiving objects:  50% (50/100), 1.2 MiB | 3 MiB/s\r')).toEqual({ phase: 'receiving', phasePercent: 50, percent: 43 });
    expect(parseCloneProgress('Receiving objects: 100% (100/100), done.\nResolving deltas:  40% (4/10)\r')).toMatchObject({ phase: 'resolving', percent: 86 });
    expect(parseCloneProgress('Updating files: 100% (12/12), done.\n')).toMatchObject({ phase: 'checkout', percent: 100 });
  });

  it('derives a safe folder name from the URL', () => {
    expect(cloneFolderName('https://github.com/acme/widgets.git')).toBe('widgets');
    expect(cloneFolderName('https://github.com/acme/widgets/')).toBe('widgets');
    expect(cloneFolderName('https://github.com/')).toBe('github.com');
    expect(cloneFolderName('https://example.com/a/..')).toBeUndefined();
  });
});

describe('background clone jobs', () => {
  it('clones a real repository in the background and registers it', async () => {
    dir = mkdtempSync(join(tmpdir(), 'conductor-clone-'));
    const source = join(dir, 'source');
    git(dir, 'init', '-q', '-b', 'main', source);
    writeFileSync(join(source, 'a.txt'), 'hello\n');
    git(source, 'add', '.');
    git(source, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-qm', 'base');
    const parent = join(dir, 'parent');
    mkdirSync(parent);
    const events: CloneJob[] = [];
    const registered: { name: string; rootPath: string }[] = [];
    const jobs = new CloneJobs({ register: (input) => { registered.push(input); return { id: 'ws-1' }; }, emit: (job) => events.push(job) });
    const job = jobs.start({ folder: parent, url: 'file://' + source, name: 'My source', index: true });
    expect(job.state).toBe('running');
    const done = await jobs.settled(job.id);
    expect(done).toMatchObject({ state: 'done', percent: 100, workspaceId: 'ws-1', name: 'My source', index: true });
    expect(registered).toEqual([{ name: 'My source', rootPath: join(parent, 'source') }]);
    expect(existsSync(join(parent, 'source', 'a.txt'))).toBe(true);
    expect(events[0]!.state).toBe('running');
    expect(events.at(-1)!.state).toBe('done');
    expect(() => jobs.start({ folder: parent, url: 'file://' + source, index: false })).toThrow(/already exists/);
  });

  it('removes the partial folder when git fails', async () => {
    dir = mkdtempSync(join(tmpdir(), 'conductor-clone-'));
    const { fn } = fakeSpawn({ chunks: ['Receiving objects:  10% (1/10)\r', 'fatal: early EOF\n'], exit: 128 });
    const events: CloneJob[] = [];
    const jobs = new CloneJobs({ register: () => { throw new Error('should not register'); }, emit: (j) => events.push(j), spawnFn: fn });
    const job = jobs.start({ folder: dir, url: 'https://github.com/acme/widgets.git', index: false });
    const done = await jobs.settled(job.id);
    expect(done).toMatchObject({ state: 'failed', error: 'fatal: early EOF' });
    expect(events.some((e) => e.phase === 'receiving' && e.percent === 13)).toBe(true);
    expect(existsSync(join(dir, 'widgets'))).toBe(false);
  });

  it('cancels a running clone and removes its folder', async () => {
    dir = mkdtempSync(join(tmpdir(), 'conductor-clone-'));
    const { fn } = fakeSpawn({ chunks: ['Receiving objects:  30% (3/10)\r'] });
    const registered: unknown[] = [];
    const jobs = new CloneJobs({ register: (i) => { registered.push(i); return { id: 'x' }; }, emit: () => undefined, spawnFn: fn });
    const job = jobs.start({ folder: dir, url: 'https://github.com/acme/widgets.git', index: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(join(dir, 'widgets'))).toBe(true);
    expect(jobs.list()[0]).toMatchObject({ state: 'running', phase: 'receiving' });
    jobs.cancel(job.id);
    expect(await jobs.settled(job.id)).toMatchObject({ state: 'cancelled' });
    expect(existsSync(join(dir, 'widgets'))).toBe(false);
    expect(registered).toEqual([]);
    jobs.dismiss(job.id);
    expect(jobs.list()).toEqual([]);
  });
});
