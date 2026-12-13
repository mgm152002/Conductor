import { describe, expect, it } from 'vitest';
import { addContext, contextItem, expandContext, insertSpoken, savedContext } from '../../src/renderer/components/chat/drafting';
import { threadIdle, threadSections } from '../../src/renderer/lib/rewind';
import { promptLinkFrom, resolvePromptLink } from '../../src/renderer/hooks/usePromptLinks';
import type { Task, Workspace } from '@shared/domain';

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, workspaceId: 'w', objective: id, acceptanceCriteria: [], state: 'COMPLETED', contextRefs: [], threadId: 'a',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...extra,
});

describe('context chips', () => {
  it('normalises inserted items and drops empty ones', () => {
    const item = contextItem({ kind: 'terminal', label: '  Terminal \n zsh ', payload: ' ls -la \n', source: { terminal: 'abc', url: '' } }, 'id1');
    expect(item).toEqual({ id: 'id1', kind: 'terminal', label: 'Terminal zsh', payload: 'ls -la', source: { terminal: 'abc' } });
    expect(contextItem({ kind: 'file', label: 'x', payload: '   ' })).toBeNull();
    expect(contextItem({ kind: 'bogus' as never, label: 'x', payload: 'y' })).toBeNull();
    expect(contextItem({ kind: 'file', label: '', payload: '@a.ts' }, 'i')?.label).toBe('file');
  });

  it('expands to text ahead of the typed message at submit', () => {
    const items = [contextItem({ kind: 'file', label: 'a.ts', payload: '@src/a.ts' }, '1')!, contextItem({ kind: 'terminal', label: 't', payload: 'Terminal output:\n~~~\nerr\n~~~' }, '2')!];
    expect(expandContext('  Fix it ', items)).toBe('@src/a.ts\n\nTerminal output:\n~~~\nerr\n~~~\n\nFix it');
    expect(expandContext('Only text', [])).toBe('Only text');
    expect(expandContext('', items.slice(0, 1))).toBe('@src/a.ts');
  });

  it('adds the same context once', () => {
    const a = contextItem({ kind: 'file', label: 'a', payload: '@a' }, '1')!;
    expect(addContext([a], { ...a, id: '2' })).toHaveLength(1);
    expect(addContext([a], contextItem({ kind: 'file', label: 'b', payload: '@b' }, '3')!)).toHaveLength(2);
  });

  it('reads stored drafts defensively, including old drafts without chips', () => {
    expect(savedContext(undefined)).toEqual([]);
    expect(savedContext([{ id: '1', kind: 'file', label: 'a', payload: '@a' }, { id: 2 }, null, { id: '3', kind: 'x', label: 'l', payload: 'p' }]))
      .toEqual([{ id: '1', kind: 'file', label: 'a', payload: '@a' }]);
  });
});

describe('dictated text', () => {
  it('inserts at the cursor with spacing', () => {
    expect(insertSpoken('', 0, 0, 'hello')).toEqual({ text: 'hello', cursor: 5 });
    expect(insertSpoken('Fix the', 7, 7, 'build')).toEqual({ text: 'Fix the build', cursor: 13 });
    expect(insertSpoken('Fix  now', 4, 4, 'it')).toEqual({ text: 'Fix it now', cursor: 6 });
    expect(insertSpoken('a REPLACE b', 2, 9, 'x')).toEqual({ text: 'a x b', cursor: 3 });
  });
});

describe('edited threads', () => {
  it('folds each run of replaced turns where it happened', () => {
    const sections = threadSections([task('a'), task('b', { supersededBy: 'd' }), task('c', { supersededBy: 'd' }), task('d'), task('e')]);
    expect(sections.map((s) => (s.kind === 'turn' ? s.task.id : s.tasks.map((t) => t.id).join('+')))).toEqual(['a', 'b+c', 'd', 'e']);
    expect(sections[0]).toMatchObject({ kind: 'turn', index: 0, laterTurns: 2 });
    expect(sections[2]).toMatchObject({ kind: 'turn', index: 3, laterTurns: 1 });
  });

  it('allows edits only when nothing is working', () => {
    expect(threadIdle(task('a'))).toBe(true);
    expect(threadIdle(task('a', { state: 'RUNNING' }))).toBe(false);
    expect(threadIdle(task('a', { state: 'BLOCKED' }))).toBe(false);
  });
});

describe('prompt links in the renderer', () => {
  it('re-validates the payload from the main process', () => {
    expect(promptLinkFrom({ text: 'Hi', pr: 3 })).toEqual({ text: 'Hi', pr: 3 });
    expect(promptLinkFrom({ text: 'Hi', pr: '3' })).toBeNull();
    expect(promptLinkFrom({ text: '' })).toBeNull();
    expect(promptLinkFrom({ text: 'x', model: 'bad model' })).toBeNull();
    expect(promptLinkFrom('conductor://prompt?text=x')).toBeNull();
  });

  it('resolves the project by id or name and the agent/model pair', () => {
    const workspaces = [{ id: 'w1', name: 'Web' }, { id: 'w2', name: 'Api' }] as Workspace[];
    const agents = [{ id: 'codex', name: 'Codex', available: true, remote: false }, { id: 'claude', name: 'Claude', available: false, remote: false }];
    expect(resolvePromptLink({ text: 'x', project: 'web', model: 'codex/gpt-5' }, workspaces, agents)).toEqual({ workspace: workspaces[0], agentId: 'codex', model: 'gpt-5', notes: [] });
    expect(resolvePromptLink({ text: 'x', project: 'w2', model: 'codex' }, workspaces, agents)).toMatchObject({ workspace: workspaces[1], agentId: 'codex' });
    const missing = resolvePromptLink({ text: 'x', project: 'Nope', model: 'claude' }, workspaces, agents);
    expect(missing.workspace).toBeUndefined();
    expect(missing.agentId).toBeUndefined();
    expect(missing.notes).toHaveLength(2);
  });
});
