import { describe, expect, it } from 'vitest';
import {
  NOTICED_FENCE,
  WORKING_STYLE_LIMITS,
  WRITER_FENCE,
  extractNoticed,
  INTERVIEW_MESSAGE,
  parseWriterItems,
  parseWriterReply,
  proactiveGuidance,
  parseLearnCommand,
  learnSkillName,
  writerRunMessage,
  workingStyleContext,
} from '../../src/shared/working-style';

const fence = (name: string, body: unknown): string =>
  `Some prose before.\n\`\`\`${name}\n${JSON.stringify(body)}\n\`\`\`\nAfter.`;

describe('working-style', () => {
  it('extractNoticed reads one bounded block', () => {
    const ok = extractNoticed(
      fence(NOTICED_FENCE, { name: 'Short', preference: 'Keep short', scope: 'everywhere', evidence: 'said so' }),
    );
    expect(ok).toEqual({ name: 'Short', preference: 'Keep short', scope: 'global', evidence: 'said so' });
    const project = extractNoticed(
      fence(NOTICED_FENCE, { name: 'S', preference: 'p', scope: 'project', evidence: 'e' }),
    );
    expect(project?.scope).toBe('project');
    expect(
      extractNoticed(
        fence(NOTICED_FENCE, { name: 'S', preference: 'x'.repeat(401), scope: 'project', evidence: 'e' }),
      ),
    ).toBeNull();
    expect(extractNoticed('no fence here')).toBeNull();
  });

  it('parseWriterItems keeps valid items and forces chat items global', () => {
    const items = parseWriterItems(
      fence(WRITER_FENCE, [
        { action: 'create', name: 'Short replies', preference: 'Keep replies short', scope: 'project', reason: 'r' },
        { action: 'delete' },
        { action: 'update', name: 'x', preference: 'y', scope: 'global', reason: 'r' },
      ]),
      'global',
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.scope).toBe('global');
    const wrapped = parseWriterItems(
      fence(WRITER_FENCE, {
        items: [{ action: 'update', skillId: 's1', name: 'x', preference: 'y', scope: 'project', reason: 'r' }],
      }),
      'ws-1',
    );
    expect(wrapped).toHaveLength(1);
    expect(wrapped[0]?.scope).toBe('project');
  });

  it('parseWriterItems caps at 10 items', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({
      action: 'create', name: `n${i}`, preference: 'p', scope: 'global', reason: 'r',
    }));
    expect(parseWriterItems(fence(WRITER_FENCE, many), 'ws')).toHaveLength(10);
  });

  it('proactiveGuidance never tells an incapable agent to ask', () => {
    const no = proactiveGuidance(false);
    const yes = proactiveGuidance(true);
    expect(no).toContain('conductor.workingStyle');
    expect(no).not.toContain('question tool');
    expect(yes).toContain('conductor.workingStyle');
    expect(yes).toContain('question tool');
    expect(no).not.toContain('\n');
    expect(yes).not.toContain('\n');
  });

  it('workingStyleContext trims to 4096 bytes, newest first', () => {
    expect(workingStyleContext([])).toBeNull();
    const skills = Array.from({ length: 40 }, (_, i) => ({
      name: `skill ${i}`,
      preference: 'p'.repeat(400),
      approvedAt: new Date(2026, 0, 1 + i).toISOString(),
    }));
    const result = workingStyleContext(skills)!;
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(WORKING_STYLE_LIMITS.contextBytes);
    expect(result.type).toBe('working_style');
    expect(result.preferences[0]?.name).toBe('skill 39');
  });

  it('parseWriterReply tells a missing or malformed fence from a valid empty one', () => {
    expect(parseWriterReply('no fence here', 'global')).toEqual({ found: false, items: [] });
    expect(parseWriterReply('```' + WRITER_FENCE + '\n[{"action": broken\n```', 'global')).toEqual({ found: false, items: [] });
    expect(parseWriterReply(fence(WRITER_FENCE, { nope: 1 }), 'global')).toEqual({ found: false, items: [] });
    expect(parseWriterReply(fence(WRITER_FENCE, []), 'global')).toEqual({ found: true, items: [] });
    expect(parseWriterReply(fence(WRITER_FENCE, { items: [] }), 'global')).toEqual({ found: true, items: [] });
    // Well-formed but every item invalid: still a valid reply with zero usable items.
    expect(parseWriterReply(fence(WRITER_FENCE, [{ action: 'create' }]), 'global')).toEqual({ found: true, items: [] });
    const ok = parseWriterReply(fence(WRITER_FENCE, [{ action: 'create', name: 'n', preference: 'p', scope: 'project', reason: 'r' }]), 'ws');
    expect(ok.found).toBe(true);
    expect(ok.items).toHaveLength(1);
  });

  it('proactiveGuidance lets the interview ask several questions', () => {
    const yes = proactiveGuidance(true);
    expect(yes).toContain('Unless the user asked you to ask several questions, ask at most one such question per reply');
    expect(INTERVIEW_MESSAGE).toContain('5 to 8 short questions');
    expect(proactiveGuidance(false)).not.toContain('at most one');
  });

  it('writerRunMessage summarizes a run', () => {
    expect(writerRunMessage({ status: 'skipped', reason: 'no_approved_llm', proposals: 0 })).toBe('No Learning LLM approved');
    expect(writerRunMessage({ status: 'skipped', reason: 'nothing_to_do', proposals: 0 })).toBe('Nothing to process');
    expect(writerRunMessage({ status: 'completed', proposals: 1 })).toBe('1 proposal added');
    expect(writerRunMessage({ status: 'completed', proposals: 3 })).toBe('3 proposals added');
    expect(writerRunMessage({ status: 'completed', proposals: 0 })).toBe('0 proposals added');
  });

  it('parseLearnCommand reads only a leading /learn', () => {
    expect(parseLearnCommand('/learn Keep it short')).toBe('Keep it short');
    expect(parseLearnCommand('  /LEARN\n multi\nline ')).toBe('multi\nline');
    expect(parseLearnCommand('/learn')).toBe('');
    expect(parseLearnCommand('/learning stuff')).toBeNull();
    expect(parseLearnCommand('please /learn this')).toBeNull();
  });

  it('learnSkillName is a short capitalised lead', () => {
    expect(learnSkillName('keep answers short.')).toBe('Keep answers short');
    expect(learnSkillName('**')).toBe('Learned preference');
    expect(learnSkillName('a '.repeat(100)).length).toBeLessThanOrEqual(48);
  });

  it('proactiveGuidance points agents at /learn', () => {
    expect(proactiveGuidance(true)).toContain('/learn');
    expect(proactiveGuidance(false)).toContain('/learn');
  });
});
