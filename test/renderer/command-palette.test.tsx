// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Task } from '@shared/domain';
import { CommandPalette } from '../../src/renderer/components/CommandPalette';
import { useTaskStore, useUiStore, useWorkspaceStore } from '../../src/renderer/stores';

const search = vi.fn<(phrase: string) => Promise<{ tasks: Task[]; chats: string[] }>>();
const project = { id: 'workspace', name: 'Workspace', rootPath: '/project', createdAt: '2026-10-01', updatedAt: '2026-10-01' };
const task = (id: string, objective: string, day: number): Task => ({
  id, workspaceId: project.id, objective, acceptanceCriteria: [], contextRefs: [], state: 'COMPLETED',
  createdAt: `2026-10-${day}`, updatedAt: `2026-10-${day}`, lastAdapterId: 'kiro',
});

let root: Root;
let trigger: HTMLButtonElement;
let input: HTMLInputElement;
const selected = () => input.getAttribute('aria-activedescendant');

async function type(query: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function press(key: string, options?: KeyboardEventInit): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  });
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  search.mockReset().mockResolvedValue({ tasks: [], chats: [] });
  vi.stubGlobal('conductor', { desk: { search } });
  useWorkspaceStore.setState({ workspaces: [project], activeWorkspaceId: project.id });
  useTaskStore.setState({ tasks: { a: task('a', 'Project launch alpha', 11), b: task('b', 'Project launch beta', 10) }, focusedTaskId: null });
  useUiStore.setState({ paletteOpen: true });
  trigger = document.body.appendChild(document.createElement('button'));
  trigger.focus();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(<MemoryRouter><CommandPalette /></MemoryRouter>); });
  input = document.querySelector('input[role="combobox"]')!;
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('focuses search, wraps arrows, respects composition and restores the opener on Escape', async () => {
  expect(document.activeElement).toBe(input);
  await type('kiro');
  expect(selected()).toBe('command-thread:a');
  expect(document.querySelectorAll('[role="option"] [title="Kiro"] svg')).toHaveLength(2);
  await press('ArrowUp');
  expect(selected()).toBe('command-thread:b');
  await press('ArrowDown');
  expect(selected()).toBe('command-thread:a');
  await press('Enter', { isComposing: true });
  expect(useUiStore.getState().paletteOpen).toBe(true);
  await press('Escape');
  expect(document.activeElement).toBe(trigger);
});

it('keeps the chosen result when a more recent history match arrives', async () => {
  search.mockResolvedValue({ tasks: [task('c', 'Earlier message match', 12)], chats: [] });
  await type(' "Project launch" ');
  await press('ArrowDown');
  expect(selected()).toBe('command-thread:b');
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(search).toHaveBeenCalledWith('Project launch');
  expect(document.querySelector('[role="option"]')?.id).toBe('command-thread:c');
  expect(selected()).toBe('command-thread:b');
  await press('Enter');
  expect(useTaskStore.getState().focusedTaskId).toBe('b');
  expect(useUiStore.getState().paletteOpen).toBe(false);
});

it('waits for history before reporting no results and skips an overlong search', async () => {
  await type('missing-query');
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Searching');
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Nothing matches');
  await type('z'.repeat(300));
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(search).toHaveBeenCalledTimes(1);
  expect(selected()).toBeNull();
  await press('Enter');
  expect(document.activeElement).toBe(input);
});
