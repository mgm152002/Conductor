// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '@shared/domain';
import { SideThread } from '../../src/renderer/components/desk/SideThread';
import { useTaskStore } from '../../src/renderer/stores';

vi.mock('../../src/renderer/hooks/useAgents', () => ({
  useAgents: () => [
    { id: 'antigravity', name: 'Antigravity CLI', available: true },
    { id: 'codex', name: 'Codex', available: true },
  ],
}));

vi.mock('../../src/renderer/hooks/useThreadNavigation', () => ({
  useThreadNavigation: () => ({ openThread: vi.fn() }),
}));

vi.mock('../../src/renderer/hooks/useTaskDetails', () => ({
  useTaskDetails: () => ({ details: null }),
}));

vi.mock('../../src/renderer/components/chat/PendingApprovalPanel', () => ({
  PendingApprovalPanel: () => null,
}));

vi.mock('../../src/renderer/components/chat/PendingQuestionPanel', () => ({
  PendingQuestionPanel: () => null,
}));

vi.mock('../../src/renderer/components/chat/MessagesTimeline', () => ({
  MessagesTimeline: () => null,
}));

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    workspaceId: 'ws-1',
    objective: `Task ${id}`,
    acceptanceCriteria: [],
    state: 'COMPLETED',
    contextRefs: [],
    threadId: id,
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
    ...overrides,
  };
}

describe('SideThread', () => {
  const createMock = vi.fn();
  const cancelMock = vi.fn();
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
      },
    });
    useTaskStore.setState({ tasks: {}, focusedTaskId: null });
    createMock.mockReset();
    cancelMock.mockReset();
    Object.defineProperty(window, 'conductor', {
      configurable: true,
      value: {
        task: {
          create: createMock,
          cancel: cancelMock,
        },
      },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('passes shareParentCheckout: true when starting a new /btw side thread and shows Stop while running', async () => {
    const parent = makeTask('parent-1', { state: 'RUNNING', objective: 'Main running task' });
    const createdSide = makeTask('side-1', {
      state: 'RUNNING',
      objective: 'What is the status?',
      parentTaskId: 'parent-1',
      threadId: 'side-1',
    });
    createMock.mockResolvedValue(createdSide);
    cancelMock.mockResolvedValue(undefined);
    useTaskStore.setState({ tasks: { [parent.id]: parent } });

    await act(async () => {
      root.render(<SideThread parent={parent} draft={{ text: 'What is the status?' }} />);
    });

    const input = container.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input?.value).toBe('What is the status?');

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(createMock).toHaveBeenCalledWith({
      objective: 'What is the status?',
      workspaceId: 'ws-1',
      forkFromTaskId: 'parent-1',
      shareParentCheckout: true,
    });

    const stopButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Stop'));
    expect(stopButton).toBeTruthy();

    await act(async () => {
      stopButton!.click();
    });
    expect(cancelMock).toHaveBeenCalledWith('side-1');
  });

  it('resets selection cleanly when parent switches to the selected side thread', async () => {
    const parent = makeTask('parent-1', { objective: 'Main thread' });
    const sideTask = makeTask('side-1', {
      state: 'RUNNING',
      objective: 'Side question',
      parentTaskId: 'parent-1',
      threadId: 'side-1',
    });
    createMock.mockResolvedValue(sideTask);
    useTaskStore.setState({ tasks: { [parent.id]: parent } });

    await act(async () => {
      root.render(<SideThread parent={parent} draft={{ text: 'Side question' }} />);
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Stop'))).toBe(true);

    // User opens the side thread as the main thread (parent becomes sideTask).
    await act(async () => {
      root.render(<SideThread parent={sideTask} draft={null} />);
    });

    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent?.includes('Stop'))).toBe(false);
    expect(container.querySelector<HTMLInputElement>('input[type="text"]')?.placeholder).toBe('Ask in side thread…');
  });
});
