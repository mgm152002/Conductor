import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import { SqliteStore } from '@main/db/store';
import { AuditLog } from '@main/domain/audit-log';
import { SkillsService } from '@main/domain/skills-service';
import { SettingsService } from '@main/domain/settings-service';
import { WorkspaceService } from '@main/domain/workspace-service';
import { WorkingStyleService } from '@main/domain/working-style-service';
import { IpcRouter } from '@main/ipc/router';
import { registerIntegrationHandlers, registerWorkingStyleHandlers } from '@main/ipc/register-integrations';
import type { IpcResult } from '@shared/ipc-contract';

let workDir: string;
let store: SqliteStore;
let service: WorkingStyleService;
let router: IpcRouter;
let startInterview: ReturnType<typeof vi.fn>;
let learningLlm = false;
let runNow: ReturnType<typeof vi.fn>;

const call = (channel: string, payload?: unknown): Promise<IpcResult<any>> => router.invoke(channel, payload);

beforeEach(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'conductor-ws-ipc-'));
  store = new SqliteStore(join(workDir, 'app.db'));
  await store.migrate();
  const skills = new SkillsService(store, new AuditLog(store));
  service = new WorkingStyleService(store, skills, new SettingsService(store, new WorkspaceService(store)));
  router = new IpcRouter({ ipcMain: { handle: vi.fn() } as unknown as IpcMain });
  startInterview = vi.fn(async () => ({ threadId: `t-${startInterview.mock.calls.length}` }));
  learningLlm = false;
  runNow = vi.fn(async () => ({ status: 'completed', proposals: 2 }));
  registerWorkingStyleHandlers({
    router,
    workingStyle: service,
    writer: { runNow } as never,
    learningLlm: () => learningLlm,
    startInterview: startInterview as never,
  });
});

afterEach(() => {
  store.close();
  rmSync(workDir, { recursive: true, force: true });
});

describe('workingStyle IPC', () => {
  it('config reports learningLlm', async () => {
    const off = await call('workingStyle.config');
    expect(off).toMatchObject({ ok: true, value: { proactiveMode: false, interviewStarted: false, learningLlm: false, pendingObservations: 0 } });
    service.recordObservation({ source: 'answer', scopeKey: 'global', threadId: 't', agent: 'codex', payload: {} });
    expect(await call('workingStyle.config')).toMatchObject({ ok: true, value: { pendingObservations: 1 } });
    learningLlm = true;
    expect(await call('workingStyle.config')).toMatchObject({ ok: true, value: { learningLlm: true } });
  });

  it('toggles proactive mode without starting an interview', async () => {
    for (const enabled of [true, false, true]) {
      expect(await call('workingStyle.setProactive', { enabled })).toEqual({
        ok: true,
        value: { config: { proactiveMode: enabled, interviewStarted: false } },
      });
      expect(service.getConfig()).toEqual({ proactiveMode: enabled, interviewStarted: false });
    }
    expect(startInterview).not.toHaveBeenCalled();
  });

  it('startInterview channel returns the thread id and marks the interview started', async () => {
    expect(await call('workingStyle.startInterview')).toMatchObject({ ok: true, value: { threadId: 't-1' } });
    expect(service.getConfig().interviewStarted).toBe(true);
  });

  it('runNow returns the writer result', async () => {
    expect(await call('workingStyle.runNow')).toMatchObject({ ok: true, value: { status: 'completed', proposals: 2 } });
    expect(runNow).toHaveBeenCalledTimes(1);
  });

  it('invalid edits are rejected by the schema', async () => {
    const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const bad = [
      { name: '' }, { name: 'x'.repeat(81) }, { preference: '' }, { preference: 'x'.repeat(401) },
      { scope: 'team' }, { scopeRef: 'not-a-uuid' },
    ];
    for (const edits of bad) {
      expect((await call('workingStyle.approve', { id: uuid, edits })).ok).toBe(false);
      expect((await call('workingStyle.edit', { skillId: uuid, edits })).ok).toBe(false);
    }
    // valid edits pass validation (the handler then fails on the unknown proposal)
    const ok = await call('workingStyle.approve', { id: uuid, edits: { name: 'A', preference: 'B', scope: 'global', scopeRef: '' } });
    expect(ok.ok === false && ok.error.code).toBe('handler_error');
  });

  it('lists proposals and skills', async () => {
    expect(await call('workingStyle.proposals')).toMatchObject({ ok: true, value: [] });
    expect(await call('workingStyle.skills')).toMatchObject({ ok: true, value: [] });
  });

  it('approving a Learning LLM schedules processing of recorded answers', async () => {
    const r = new IpcRouter({ ipcMain: { handle: vi.fn() } as unknown as IpcMain });
    let analyzerAgentId: string | undefined;
    const scheduleIfPending = vi.fn();
    registerIntegrationHandlers({
      router: r,
      workingStyle: service,
      workingStyleWriter: { scheduleIfPending, runNow },
      startInterview,
      learningCron: {
        getConfig: () => ({ analyzerAgentId }),
        setConfig: (input: { analyzerAgentId?: string }) => {
          if (input.analyzerAgentId !== undefined) analyzerAgentId = input.analyzerAgentId;
          return { enabled: true, mode: 'manual', ...(analyzerAgentId !== undefined ? { analyzerAgentId } : {}) };
        },
      },
    } as never);
    await r.invoke('learning.setConfig', { enabled: true });
    expect(scheduleIfPending).not.toHaveBeenCalled();
    expect((await r.invoke('learning.setConfig', { analyzerAgentId: 'codex' })).ok).toBe(true);
    expect(scheduleIfPending).toHaveBeenCalledTimes(1);
  });
});
