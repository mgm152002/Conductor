import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStore } from '@main/db/store';
import { AuditLog } from '@main/domain/audit-log';
import { SkillsService } from '@main/domain/skills-service';
import { SettingsService } from '@main/domain/settings-service';
import { WorkspaceService } from '@main/domain/workspace-service';
import { WorkingStyleService } from '@main/domain/working-style-service';
import { WorkingStyleWriter } from '@main/domain/working-style-writer';
import { Registry } from '@main/registry/registry';
import { FakeAdapter } from '../fakes/fake-adapter';

let workDir: string;
let store: SqliteStore;
let svc: WorkingStyleService;
let registry: Registry;
let adapter: FakeAdapter;

const fence = (items: unknown[]): string => '```conductor.workingStyleSkills\n' + JSON.stringify(items) + '\n```';
const valid = { action: 'create', name: 'Short answers', preference: 'Keep answers short.', scope: 'everywhere', reason: 'asked' };

function setup(reply: string): void {
  adapter = new FakeAdapter({ script: { events: [{ kind: 'stdout', data: reply }] } });
  registry = new Registry();
  registry.register(adapter);
}
const make = (analyzer: () => { agentId?: string; model?: string } = () => ({ agentId: 'fake-adapter' }), debounceMs = 0): WorkingStyleWriter =>
  new WorkingStyleWriter({ service: svc, registry, analyzer, sandboxPath: join(workDir, 'sandbox'), debounceMs });

beforeEach(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'conductor-wsw-'));
  store = new SqliteStore(join(workDir, 'app.db'));
  await store.migrate();
  const skills = new SkillsService(store, new AuditLog(store));
  svc = new WorkingStyleService(store, skills, new SettingsService(store, new WorkspaceService(store)));
});

afterEach(() => {
  vi.useRealTimers();
  store.close();
  rmSync(workDir, { recursive: true, force: true });
});

const obs = (scopeKey: string, text: string, source: 'answer' | 'noticed' = 'answer'): string =>
  svc.recordObservation({ source, scopeKey, threadId: 't', agent: 'codex', payload: source === 'answer' ? { question: 'Q?', options: ['a', 'b'], answer: text } : { name: 'n', preference: text, evidence: 'e' } });

describe('WorkingStyleWriter', () => {
  it('turns answers into proposals per scope', async () => {
    setup(fence([valid]));
    obs('global', 'ANSWER-GLOBAL');
    obs('w1', 'ANSWER-W1');
    const res = await make().runNow();
    expect(res).toEqual({ status: 'completed', proposals: 2 });
    expect(adapter.calls.started).toHaveLength(2);
    const objectives = (adapter.calls.started as { objective: string }[]).map((s) => s.objective);
    const g = objectives.find((o) => o.includes('ANSWER-GLOBAL'))!;
    const w = objectives.find((o) => o.includes('ANSWER-W1'))!;
    expect(g).not.toContain('ANSWER-W1');
    expect(w).not.toContain('ANSWER-GLOBAL');
    expect(svc.listProposals()).toHaveLength(2);
    expect(svc.listProposals().every((p) => p.origin === 'answer')).toBe(true);
    expect(svc.unprocessed().size).toBe(0);
  });

  it('uses noticed origin only when the batch has no answers', async () => {
    setup(fence([valid]));
    obs('global', 'terse', 'noticed');
    await make().runNow();
    expect(svc.listProposals()[0]!.origin).toBe('noticed');
  });

  it('skips without an approved Learning LLM and keeps observations', async () => {
    setup(fence([valid]));
    obs('global', 'x');
    const res = await make(() => ({})).runNow();
    expect(res).toEqual({ status: 'skipped', reason: 'no_approved_llm', proposals: 0 });
    expect(svc.unprocessed().get('global')).toHaveLength(1);
    expect(adapter.calls.started).toHaveLength(0);
  });

  it('skips when there is nothing to do', async () => {
    setup(fence([valid]));
    expect(await make().runNow()).toEqual({ status: 'skipped', reason: 'nothing_to_do', proposals: 0 });
  });

  it('drops invalid items and still processes', async () => {
    setup(fence([valid, { ...valid, name: 'Long', preference: 'x'.repeat(401) }]));
    obs('global', 'x');
    const res = await make().runNow();
    expect(res.proposals).toBe(1);
    expect(svc.listProposals()).toHaveLength(1);
    expect(svc.unprocessed().size).toBe(0);
  });

  it('leaves observations unprocessed when a run fails', async () => {
    adapter = new FakeAdapter({ script: { result: { status: 'failed', exitCode: 1, error: 'boom' } } });
    registry = new Registry();
    registry.register(adapter);
    obs('global', 'x');
    await expect(make().runNow()).rejects.toThrow('boom');
    expect(svc.unprocessed().get('global')).toHaveLength(1);
  });

  it('shares an in-flight run and debounces schedule()', async () => {
    setup(fence([valid]));
    obs('global', 'x');
    const w = make();
    const [a, b] = [w.runNow(), w.runNow()];
    expect(await a).toEqual(await b);
    expect(adapter.calls.started).toHaveLength(1);

    vi.useFakeTimers();
    obs('global', 'y');
    const d = make(undefined, 30_000);
    d.schedule();
    await vi.advanceTimersByTimeAsync(20_000);
    d.schedule();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(adapter.calls.started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(adapter.calls.started).toHaveLength(2));
  });

  it('keeps the batch when the reply has no valid fence', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setup('Sure! Here are some skills: ```conductor.workingStyleSkills\n[{"action": oops\n```');
    obs('global', 'x');
    const res = await make().runNow();
    expect(res).toEqual({ status: 'completed', proposals: 0 });
    expect(svc.unprocessed().get('global')).toHaveLength(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('marks the batch processed for a valid empty reply', async () => {
    setup(fence([]));
    obs('global', 'task specific');
    expect(await make().runNow()).toEqual({ status: 'completed', proposals: 0 });
    expect(svc.unprocessed().size).toBe(0);
  });

  it('reschedules after a completed run when rows arrived while it was in flight', async () => {
    adapter = new FakeAdapter({ script: { events: [{ kind: 'stdout', data: fence([valid]) }], streamDelayMs: 30 } });
    registry = new Registry();
    registry.register(adapter);
    obs('global', 'first');
    const w = make(undefined, 10);
    const running = w.runNow();
    obs('global', 'arrived mid-run');
    w.schedule(); // what recordObservation's caller does; joins the in-flight run
    await running;
    await vi.waitFor(() => expect(adapter.calls.started.length).toBeGreaterThanOrEqual(2), { timeout: 2000 });
    await vi.waitFor(() => expect(svc.unprocessed().size).toBe(0), { timeout: 2000 });
    const objectives = (adapter.calls.started as { objective: string }[]).map((s) => s.objective);
    expect(objectives.some((o) => o.includes('arrived mid-run'))).toBe(true);
  });

  it('does not loop when a completed run left its own batch unprocessed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setup('no fence at all');
    obs('global', 'x');
    const w = make(undefined, 5);
    await w.runNow();
    await new Promise((r) => setTimeout(r, 50));
    expect(adapter.calls.started).toHaveLength(1);
    warn.mockRestore();
  });

  it('does not reschedule after a skipped run (no Learning LLM)', async () => {
    setup(fence([valid]));
    obs('global', 'x');
    const w = make(() => ({}), 5);
    const spy = vi.spyOn(w, 'schedule');
    await w.runNow();
    await new Promise((r) => setTimeout(r, 20));
    expect(spy).not.toHaveBeenCalled();
  });

  it('scheduleIfPending schedules only when observations wait', async () => {
    setup(fence([valid]));
    const w = make(undefined, 5);
    const spy = vi.spyOn(w, 'schedule');
    w.scheduleIfPending();
    expect(spy).not.toHaveBeenCalled();
    obs('global', 'x');
    w.scheduleIfPending();
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(svc.unprocessed().size).toBe(0));
  });

  it('warns when a background run fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    adapter = new FakeAdapter({ script: { result: { status: 'failed', exitCode: 1, error: 'boom' } } });
    registry = new Registry();
    registry.register(adapter);
    obs('global', 'x');
    make(undefined, 1).schedule();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[working-style] writer run failed', expect.any(Error)));
    warn.mockRestore();
  });
});
