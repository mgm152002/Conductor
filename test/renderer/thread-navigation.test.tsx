// @vitest-environment happy-dom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GENERAL_WORKSPACE_ID, type Task } from '@shared/domain';
import { useThreadNavigation } from '../../src/renderer/hooks/useThreadNavigation';
import { useThreadLoaders } from '../../src/renderer/hooks/useThreadLoaders';
import { useTaskStore, useUiStore, useWorkspaceStore } from '../../src/renderer/stores';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: 'current' });
  useUiStore.getState().setDraft(false);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  useTaskStore.getState().clear();
  vi.unstubAllGlobals();
});

async function navigators() {
  let sidebar!: ReturnType<typeof useThreadNavigation>;
  let palette!: ReturnType<typeof useThreadNavigation>;
  function Probe() {
    const first = useThreadNavigation();
    const second = useThreadNavigation();
    useLayoutEffect(() => { sidebar = first; palette = second; });
    return null;
  }
  await act(async () => { root.render(<MemoryRouter><Probe /></MemoryRouter>); });
  return { sidebar, palette };
}

it('keeps the latest thread when a slower project switch resolves last', async () => {
  const slow = deferred<void>();
  const select = vi.fn((id: string) => id === 'slow' ? slow.promise : Promise.resolve());
  vi.stubGlobal('conductor', { workspace: { select } });
  const { sidebar, palette } = await navigators();
  await act(async () => {
    const first = sidebar.openThread({ workspaceId: 'slow', id: 'old' });
    await palette.openThread({ workspaceId: 'fast', id: 'wanted' });
    slow.resolve();
    await first;
  });
  expect(useTaskStore.getState().focusedTaskId).toBe('wanted');
  expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('fast');
});

it('shares a pending project selection and lets a new draft supersede both clicks', async () => {
  const slow = deferred<void>();
  const select = vi.fn((id: string) => id === 'slow' ? slow.promise : Promise.resolve());
  vi.stubGlobal('conductor', { workspace: { select } });
  const { sidebar, palette } = await navigators();
  await act(async () => {
    const first = sidebar.openThread({ workspaceId: 'slow', id: 'first' });
    const second = sidebar.openThread({ workspaceId: 'slow', id: 'second' });
    await palette.newThread();
    slow.resolve();
    await Promise.all([first, second]);
  });
  expect(select.mock.calls).toEqual([['slow'], ['current']]);
  expect(useWorkspaceStore.getState().activeWorkspaceId).toBe('current');
  expect(useUiStore.getState().draft).toBe(true);
  expect(useTaskStore.getState().focusedTaskId).toBeNull();
});

it('loads only new project histories and ignores replies for removed projects', async () => {
  const slow = deferred<Task[]>();
  const list = vi.fn(({ workspaceId }: { workspaceId: string }) => workspaceId === 'a' ? slow.promise : Promise.resolve([]));
  vi.stubGlobal('conductor', {
    task: { list }, chat: { listSpaces: async () => [] },
    sandboxAgents: {
      workspace: async () => 'hidden', list: async () => [], threads: async () => ({}),
      groups: async () => ({ groups: [], groupThreads: {} }),
    },
  });
  const project = { id: 'a', name: 'Example', rootPath: '/a', createdAt: '2026-12-01', updatedAt: '2026-12-01' };
  useWorkspaceStore.getState().setWorkspaces([project]);
  function Probe() { useThreadLoaders(); return null; }
  await act(async () => { root.render(<Probe />); });
  await act(async () => { useWorkspaceStore.getState().upsert({ ...project, id: 'b' }); });
  await act(async () => { useWorkspaceStore.getState().remove('a'); });
  await act(async () => {
    slow.resolve([{
      id: 'stale', workspaceId: 'a', objective: 'Old task', state: 'COMPLETED',
      acceptanceCriteria: [], contextRefs: [], createdAt: project.createdAt, updatedAt: project.updatedAt,
    }]);
  });
  expect(list.mock.calls.map(([input]) => input.workspaceId).sort()).toEqual([GENERAL_WORKSPACE_ID, 'a', 'b', 'hidden'].sort());
  expect(useTaskStore.getState().tasks).toEqual({});
});
