import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkingStyleSkillView } from '../../src/shared/working-style';
import { defaultSkillRoots, skillFileName, syncSkillFiles } from '../../src/main/domain/skill-files';

const skill = (over: Partial<WorkingStyleSkillView>): WorkingStyleSkillView => ({
  skillId: 's1', name: 'Short answers', preference: 'Keep answers short.', scope: 'global', scopeRef: '',
  enabled: true, appliedCount: 0, origin: 'answer', approvedAt: '2026-11-28T00:00:00Z', ...over,
});

let root: string;
let a: string;
let b: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skill-files-'));
  a = join(root, 'agents', 'skills');
  b = join(root, 'claude', 'skills');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('skillFileName', () => {
  it('uses the name the user gave the skill in its text', () => {
    expect(skillFileName(skill({ name: 'Create a council of multiple agents of each', preference: 'create a council of agents and grade the work this skills name is council' }))).toBe('council');
    expect(skillFileName(skill({ name: 'x', preference: 'Do X. Call it "deep-review".' }))).toBe('deep-review');
  });

  it('falls back to a slug of the skill name', () => {
    expect(skillFileName(skill({ name: 'Design pattern explanations!' }))).toBe('design-pattern-explanations');
  });
});

describe('defaultSkillRoots', () => {
  it("lists every installed CLI's skill folder, plus the shared ~/.agents/skills", () => {
    const home = join(root, 'home');
    for (const dir of ['.claude', '.gemini', '.config/opencode', '.kiro', '.commandcode']) mkdirSync(join(home, dir), { recursive: true });
    expect(defaultSkillRoots(home, {})).toEqual([
      join(home, '.agents', 'skills'),
      join(home, '.claude', 'skills'),
      join(home, '.gemini', 'config', 'skills'),
      join(home, '.config', 'opencode', 'skills'),
      join(home, '.kiro', 'skills'),
      join(home, '.commandcode', 'skills'),
    ]);
  });

  it('leaves out CLIs that are not installed', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, '.kiro'), { recursive: true });
    expect(defaultSkillRoots(home, {})).toEqual([join(home, '.agents', 'skills'), join(home, '.kiro', 'skills')]);
  });
});

describe('syncSkillFiles', () => {
  it('writes each enabled global skill as SKILL.md into every root', () => {
    syncSkillFiles([skill({ name: 'Council', preference: 'Grade with a council. "quoted" text: yes' })], [a, b]);
    for (const dir of [a, b]) {
      const text = readFileSync(join(dir, 'council', 'SKILL.md'), 'utf8');
      expect(text).toMatch(/^---\nname: council\ndescription: "Grade with a council\. \\"quoted\\" text: yes"\n---\n/);
      expect(text).toContain('Grade with a council.');
    }
  });

  it('skips disabled and project skills', () => {
    syncSkillFiles([skill({ name: 'Off', enabled: false }), skill({ skillId: 's2', name: 'Proj', scope: 'project', scopeRef: 'w' })], [a]);
    expect(existsSync(join(a, 'off'))).toBe(false);
    expect(existsSync(join(a, 'proj'))).toBe(false);
  });

  it('never overwrites a skill folder it did not write', () => {
    mkdirSync(join(a, 'council'), { recursive: true });
    writeFileSync(join(a, 'council', 'SKILL.md'), 'mine');
    syncSkillFiles([skill({ name: 'Council' })], [a]);
    expect(readFileSync(join(a, 'council', 'SKILL.md'), 'utf8')).toBe('mine');
  });

  it('removes its own folders when a skill goes away, leaving other folders', () => {
    mkdirSync(join(a, 'user-skill'), { recursive: true });
    syncSkillFiles([skill({ name: 'Council' })], [a]);
    expect(existsSync(join(a, 'council', 'SKILL.md'))).toBe(true);
    syncSkillFiles([], [a]);
    expect(existsSync(join(a, 'council'))).toBe(false);
    expect(existsSync(join(a, 'user-skill'))).toBe(true);
  });

  it('gives two skills with the same file name distinct folders', () => {
    syncSkillFiles([skill({ name: 'Council' }), skill({ skillId: 's2', name: 'council' })], [a]);
    expect(existsSync(join(a, 'council', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(a, 'council-2', 'SKILL.md'))).toBe(true);
  });
});
