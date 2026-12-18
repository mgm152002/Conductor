// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { GENERAL_WORKSPACE_ID, type Task } from '@shared/domain';
import { Sidebar } from '../../src/renderer/components/Sidebar';
import { agentBrand } from '../../src/renderer/components/ui/BrandMarks';
import { usePreferences } from '../../src/renderer/stores/preferences';
import { useTaskStore } from '../../src/renderer/stores/task-store';

// Persist reads its storage once when the preferences module is imported.
vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

function turn(id: string, overrides: Partial<Task>): Task {
  return {
    id, workspaceId: GENERAL_WORKSPACE_ID, objective: id, state: 'COMPLETED',
    acceptanceCriteria: [], contextRefs: [], createdAt: '2026-12-01', updatedAt: '2026-12-01',
    ...overrides,
  };
}

it('keeps the same logo for additional Codex and Claude Code accounts', () => {
  expect(agentBrand('codex:abcd1234')).toBe('openai');
  expect(agentBrand('claude-code:abcd1234')).toBe('claudecode');
});

it.each([false, true])('shows each Work thread’s agent without opening it (twoLines=%s)', async (twoLines) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const details = vi.fn();
  vi.stubGlobal('conductor', { task: { details }, suggestions: { list: async () => [] }, on: () => () => {} });
  const container = document.createElement('div');
  const root = createRoot(container);
  const mark = (thread: string, name: string) => container.querySelector(`[data-thread="${thread}"] [title="${name}"]`);
  const followUp = turn('follow-up', { threadId: 'first', createdAt: '2026-12-02', updatedAt: '2026-12-02', state: 'RUNNING' });
  try {
    usePreferences.setState({ twoLines });
    useTaskStore.getState().setTasks([
      turn('first', { lastAdapterId: 'codex' }), followUp,
      turn('second', { lastAdapterId: 'kiro' }),
      turn('custom', { lastAdapterId: 'local-agent' }),
    ]);
    await act(async () => { root.render(<MemoryRouter initialEntries={['/work']}><Sidebar /></MemoryRouter>); });

    // A new turn keeps the most recent agent until its own assignment arrives.
    expect(mark('first', 'Codex')?.querySelector('svg path')).toBeTruthy();
    expect(mark('second', 'Kiro')?.querySelector('svg path')).toBeTruthy();
    expect(mark('custom', 'local-agent')?.textContent).toBe('L');

    await act(async () => { useTaskStore.getState().upsert({ ...followUp, lastAdapterId: 'claude-code' }); });
    expect(mark('first', 'Codex')).toBeNull();
    expect(mark('first', 'Claude Code')?.querySelector('svg path')).toBeTruthy();
    expect(mark('second', 'Kiro')?.querySelector('svg path')).toBeTruthy();
    expect(details).not.toHaveBeenCalled();
  } finally {
    await act(async () => { root.unmount(); });
    useTaskStore.getState().clear();
    usePreferences.setState({ twoLines: false });
    vi.unstubAllGlobals();
  }
});
