import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@main/db/store';
import { AuditLog } from '@main/domain/audit-log';
import { SkillsService } from '@main/domain/skills-service';
import { SettingsService } from '@main/domain/settings-service';
import { WorkspaceService } from '@main/domain/workspace-service';
import { WorkingStyleService } from '@main/domain/working-style-service';
import { workingStyleRunInput } from '@main/domain/working-style-input';
import { proactiveGuidance } from '@shared/working-style';

let workDir: string;
let store: SqliteStore;
let svc: WorkingStyleService;

beforeEach(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'conductor-wsi-'));
  store = new SqliteStore(join(workDir, 'app.db'));
  await store.migrate();
  svc = new WorkingStyleService(store, new SkillsService(store, new AuditLog(store)), new SettingsService(store, new WorkspaceService(store)));
});
afterEach(() => { store.close(); rmSync(workDir, { recursive: true, force: true }); });

const approve = (scopeKey: string, name: string, scope: 'global' | 'project' = 'global') => {
  const [pid] = svc.addProposals(scopeKey, [{ action: 'create', name, preference: `${name} pref`, scope, reason: 'r' }], 'answer', []);
  return svc.approve(pid!);
};

describe('workingStyleRunInput', () => {
  it('off: no guidance, approved skills still apply, no alreadyKnown', () => {
    approve('global', 'Short');
    const out = workingStyleRunInput({ service: svc, workspaceId: null, agentId: 'codex', watched: true });
    expect(out.guidance).toBeUndefined();
    expect(out.contextItem).toMatchObject({ type: 'working_style', preferences: [{ name: 'Short', preference: 'Short pref' }] });
    expect(out.contextItem).not.toHaveProperty('alreadyKnown');
  });

  it('on + watched: capable asks, incapable notices only', () => {
    svc.setConfig({ proactiveMode: true });
    expect(workingStyleRunInput({ service: svc, workspaceId: null, agentId: 'codex', watched: true }).guidance).toBe(proactiveGuidance(true));
    expect(workingStyleRunInput({ service: svc, workspaceId: null, agentId: 'other', watched: true }).guidance).toBe(proactiveGuidance(false));
  });

  it('on + unwatched: no guidance, skills still apply', () => {
    svc.setConfig({ proactiveMode: true });
    approve('global', 'Short');
    const out = workingStyleRunInput({ service: svc, workspaceId: null, agentId: 'codex', watched: false });
    expect(out.guidance).toBeUndefined();
    expect(out.contextItem).toMatchObject({ preferences: [{ name: 'Short' }], alreadyKnown: ['Short'] });
  });

  it('on with only a pending proposal: alreadyKnown with empty preferences', () => {
    svc.setConfig({ proactiveMode: true });
    svc.addProposals('global', [{ action: 'create', name: 'Pending', preference: 'p', scope: 'global', reason: 'r' }], 'answer', []);
    const out = workingStyleRunInput({ service: svc, workspaceId: null, agentId: 'codex', watched: true });
    expect(out.contextItem).toMatchObject({ type: 'working_style', preferences: [], alreadyKnown: ['Pending'] });
  });

  it('nothing to say: no item', () => {
    expect(workingStyleRunInput({ service: svc, workspaceId: null, agentId: 'codex', watched: true }).contextItem).toBeUndefined();
  });

  it('project skill only in its workspace; markApplied increments', () => {
    const view = approve('w1', 'Proj', 'project');
    expect(workingStyleRunInput({ service: svc, workspaceId: null, agentId: 'codex', watched: true }).contextItem).toBeUndefined();
    expect(workingStyleRunInput({ service: svc, workspaceId: 'w2', agentId: 'codex', watched: true }).contextItem).toBeUndefined();
    expect(svc.listSkills().find((s) => s.skillId === view.skillId)!.appliedCount).toBe(0);
    const out = workingStyleRunInput({ service: svc, workspaceId: 'w1', agentId: 'codex', watched: true });
    expect(out.contextItem).toMatchObject({ preferences: [{ name: 'Proj' }] });
    expect(svc.listSkills().find((s) => s.skillId === view.skillId)!.appliedCount).toBe(1);
  });
});
