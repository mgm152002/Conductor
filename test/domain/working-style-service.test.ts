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
import type { WriterItem } from '@shared/working-style';

let workDir: string;
let store: SqliteStore;
let skills: SkillsService;
let svc: WorkingStyleService;
let tick = 0;

const item = (over: Partial<WriterItem> = {}): WriterItem => ({
  action: 'create',
  name: 'Short answers',
  preference: 'Keep answers short.',
  scope: 'global',
  reason: 'asked',
  ...over,
});

beforeEach(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'conductor-ws-'));
  store = new SqliteStore(join(workDir, 'app.db'));
  await store.migrate();
  skills = new SkillsService(store, new AuditLog(store));
  const settings = new SettingsService(store, new WorkspaceService(store));
  tick = 0;
  svc = new WorkingStyleService(store, skills, settings, () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString());
});

afterEach(() => {
  store.close();
  rmSync(workDir, { recursive: true, force: true });
});

describe('WorkingStyleService', () => {
  it('config defaults off and persists', () => {
    expect(svc.getConfig()).toEqual({ proactiveMode: false, interviewStarted: false });
    expect(svc.setConfig({ proactiveMode: true })).toEqual({ proactiveMode: true, interviewStarted: false });
    expect(svc.getConfig().proactiveMode).toBe(true);
  });

  it('approving a proposal creates an active skill in its scope', () => {
    const [pid] = svc.addProposals('global', [item()], 'answer', []);
    const view = svc.approve(pid!);
    expect(view.enabled).toBe(true);
    expect(svc.listSkills().map((s) => s.skillId)).toContain(view.skillId);
    expect(svc.activeFor(null).map((s) => s.skillId)).toContain(view.skillId);
    expect(svc.listProposals()).toHaveLength(0);
  });

  it('project skills stay in their project', () => {
    const [pid] = svc.addProposals('w1', [item({ scope: 'project' })], 'noticed', []);
    const view = svc.approve(pid!);
    expect(view.scope).toBe('project');
    expect(view.scopeRef).toBe('w1');
    expect(svc.activeFor(null)).toHaveLength(0);
    expect(svc.activeFor('w2')).toHaveLength(0);
    expect(svc.activeFor('w1').map((s) => s.skillId)).toEqual([view.skillId]);
  });

  it('nothing applies before approval', () => {
    svc.addProposals('global', [item()], 'answer', []);
    expect(svc.activeFor(null)).toHaveLength(0);
    expect(svc.coveredNames(null)).toContain('Short answers');
  });

  it('edit makes a new version; turn off stops injection; delete removes', () => {
    const [pid] = svc.addProposals('global', [item()], 'answer', []);
    const view = svc.approve(pid!);
    const v1 = skills.get(view.skillId)!.currentVersion;
    const edited = svc.editSkill(view.skillId, { preference: 'Keep answers very short.' });
    expect(edited.preference).toBe('Keep answers very short.');
    expect(skills.get(view.skillId)!.currentVersion).toBe(v1 + 1);
    svc.setEnabled(view.skillId, false);
    expect(svc.activeFor(null)).toHaveLength(0);
    expect(svc.listSkills()[0]!.enabled).toBe(false);
    svc.remove(view.skillId);
    expect(svc.listSkills()).toHaveLength(0);
    expect(skills.get(view.skillId)).toBeUndefined();
  });

  it('tells its listener about every approved-skill change, so skill files stay current', () => {
    let changes = 0;
    svc.onSkillsChanged = () => { changes += 1; };
    const [pid] = svc.addProposals('global', [item()], 'answer', []);
    const view = svc.approve(pid!);
    svc.editSkill(view.skillId, { preference: 'Keep answers very short.' });
    svc.setEnabled(view.skillId, false);
    svc.remove(view.skillId);
    expect(changes).toBe(4);
  });

  it('approval rejects text over 400 characters', () => {
    const [pid] = svc.addProposals('global', [item()], 'answer', []);
    expect(() => svc.approve(pid!, { preference: 'x'.repeat(401) })).toThrow();
    expect(svc.listProposals()).toHaveLength(1);
  });

  it('update proposal edits the referenced skill; missing target becomes create', () => {
    const [p1] = svc.addProposals('global', [item()], 'answer', []);
    const s = svc.approve(p1!);
    const [p2] = svc.addProposals('global', [item({ action: 'update', skillId: s.skillId, preference: 'Be terse.' })], 'noticed', []);
    const updated = svc.approve(p2!);
    expect(updated.skillId).toBe(s.skillId);
    expect(updated.preference).toBe('Be terse.');
    const [p3] = svc.addProposals('global', [item({ action: 'update', skillId: 'gone', name: 'Other', preference: 'Hi.' })], 'noticed', []);
    expect(svc.approve(p3!).name).toBe('Other');
  });

  it('name collision updates the existing working-style skill', () => {
    const [p1] = svc.addProposals('global', [item()], 'answer', []);
    const s = svc.approve(p1!);
    const [p2] = svc.addProposals('global', [item({ preference: 'Different.' })], 'answer', []);
    const again = svc.approve(p2!);
    expect(again.skillId).toBe(s.skillId);
    expect(svc.listSkills()).toHaveLength(1);
  });

  it('reject resolves a proposal and observations round trip', () => {
    const [pid] = svc.addProposals('global', [item()], 'answer', []);
    svc.reject(pid!);
    expect(svc.listProposals()).toHaveLength(0);
    expect(svc.coveredNames(null)).toHaveLength(0);
    const id = svc.recordObservation({ source: 'answer', scopeKey: 'global', threadId: 't', agent: 'codex', payload: { q: 1 } });
    expect(svc.unprocessed().get('global')).toEqual([{ id, source: 'answer', payload: { q: 1 } }]);
    svc.markProcessed([id]);
    expect(svc.unprocessed().size).toBe(0);
  });

  it('activeFor caps at 25 newest first; markApplied counts', () => {
    for (let i = 0; i < 27; i++) {
      const [pid] = svc.addProposals('global', [item({ name: `n${i}` })], 'answer', []);
      svc.approve(pid!);
    }
    const active = svc.activeFor(null);
    expect(active).toHaveLength(25);
    expect(active[0]!.name).toBe('n26');
    svc.markApplied([active[0]!.skillId]);
    expect(svc.listSkills().find((s) => s.name === 'n26')!.appliedCount).toBe(1);
  });

  it('coveredNames includes pending questions in scope and turned-off skills', () => {
    const [pid] = svc.addProposals('global', [item({ name: 'Ask first' })], 'answer', []);
    const view = svc.approve(pid!);
    svc.setEnabled(view.skillId, false);
    svc.recordObservation({ source: 'answer', scopeKey: 'global', threadId: 't', agent: 'codex',
      payload: { questions: [{ question: 'How much detail do you want?' }], answers: {} } });
    svc.recordObservation({ source: 'answer', scopeKey: 'w1', threadId: 't', agent: 'codex',
      payload: { questions: [{ question: 'Which test runner?' }], answers: {} } });
    svc.recordObservation({ source: 'noticed', scopeKey: 'w2', threadId: 't', agent: 'codex',
      payload: { name: 'Tabs not spaces', preference: 'p', scope: 'project', evidence: 'e' } });
    const processed = svc.recordObservation({ source: 'answer', scopeKey: 'global', threadId: 't', agent: 'codex',
      payload: { questions: [{ question: 'Already processed?' }], answers: {} } });
    svc.markProcessed([processed]);

    const chat = svc.coveredNames(null);
    expect(chat).toEqual(expect.arrayContaining(['Ask first', 'How much detail do you want?']));
    expect(chat).not.toContain('Which test runner?');
    expect(chat).not.toContain('Already processed?');
    const w1 = svc.coveredNames('w1');
    expect(w1).toEqual(expect.arrayContaining(['Ask first', 'How much detail do you want?', 'Which test runner?']));
    expect(w1).not.toContain('Tabs not spaces');
    expect(svc.coveredNames('w2')).toContain('Tabs not spaces');
    expect(svc.pendingCount()).toBe(3);
  });
});

describe('learn (/learn command)', () => {
  it('saves the stated preference as an approved, enabled global skill', () => {
    const skill = svc.learn('Use the council skill when I ask to review or grade completed work.');
    expect(skill).toMatchObject({ scope: 'global', enabled: true, origin: 'answer', preference: 'Use the council skill when I ask to review or grade completed work.' });
    expect(skill.name).toBe('Use the council skill when I ask to');
    expect(svc.activeFor(null).map((s) => s.skillId)).toContain(skill.skillId);
    expect(svc.listProposals()).toHaveLength(0);
  });

  it('updates the same-named skill instead of duplicating it', () => {
    const first = svc.learn('Keep answers short');
    const again = svc.learn('Keep answers short');
    expect(again.skillId).toBe(first.skillId);
    expect(svc.listSkills()).toHaveLength(1);
  });

  it('rejects an empty preference', () => {
    expect(() => svc.learn('   ')).toThrow(/Say what to learn/);
  });
});
