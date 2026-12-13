// @vitest-environment happy-dom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { DelegatedSubagent } from '@shared/delegation';
import type { Task } from '@shared/domain';
import SubagentsPanel from '../../src/renderer/components/desk/SubagentsPanel';
import { MessagesTimeline } from '../../src/renderer/components/chat/MessagesTimeline';
import { DelegationContext } from '../../src/renderer/lib/delegation-context';
import { SuggestionsInbox } from '../../src/renderer/components/suggestions/SuggestionsInbox';
import { useApprovalStore, useQuestionStore, useTaskStore, useThreadTierStore } from '../../src/renderer/stores';

const makeTask = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-1',
  workspaceId: 'ws-1',
  objective: 'Refactor authentication flow',
  acceptanceCriteria: [],
  state: 'COMPLETED',
  contextRefs: [],
  createdAt: '2026-10-26T10:00:00.000Z',
  updatedAt: '2026-10-26T10:01:00.000Z',
  ...overrides,
});

const makeSubagent = (overrides: Partial<DelegatedSubagent> = {}): DelegatedSubagent => ({
  id: 'sub_1',
  parentTaskId: 'task-1',
  parentThreadKey: 'task-1',
  childTaskId: 'child-task-1',
  childThreadKey: 'child-task-1',
  workspaceId: 'ws-1',
  title: 'Audit OAuth token refresh',
  role: 'research',
  prompt: 'Inspect the OAuth token refresh flow and report any race conditions.',
  agentId: 'codex',
  agentName: 'Codex',
  model: 'openai/gpt-5.4',
  isolation: 'worktree',
  mode: 'async',
  depth: 1,
  workState: 'working',
  taskState: 'RUNNING',
  pendingApprovals: 0,
  pendingQuestions: 0,
  activeChildren: 0,
  createdAt: new Date(Date.now() - 42_000).toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
});

describe('T3-style Subagent UI & Inbox behavior', () => {
  let host: HTMLDivElement;
  let root: Root;
  let activeParents: string[] = [];
  let childKeys: string[] = [];

  function mount(element: ReactElement): void {
    act(() => { root.render(element); });
  }

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    activeParents = [];
    childKeys = [];
    useTaskStore.getState().clear();
    useApprovalStore.getState().setPending([]);
    useQuestionStore.getState().setPending([]);
    useThreadTierStore.getState().reset();

    Object.defineProperty(window, 'conductor', {
      configurable: true,
      value: {
        on: () => () => undefined,
        task: {
          get: vi.fn(async (id: string) => makeTask({ id, state: 'RUNNING' })),
          details: vi.fn(async () => null),
        },
        suggestions: {
          list: vi.fn(async () => []),
          confirm: vi.fn(async () => undefined),
          dismiss: vi.fn(async () => undefined),
        },
        delegation: {
          list: vi.fn(async (threadKey: string) => ({ threadKey, children: [] })),
          childKeys: vi.fn(async () => childKeys),
          activeParentKeys: vi.fn(async () => activeParents),
          send: vi.fn(async () => makeSubagent()),
          cancel: vi.fn(async () => makeSubagent({ workState: 'cancelled', taskState: 'CANCELLED' })),
        },
      },
    });
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    host.remove();
  });

  it('renders SubagentsPanel with T3-style roster, live status, collapsible brief, and composer', () => {
    const runningChild = makeSubagent();
    const completedChild = makeSubagent({
      id: 'sub_2',
      childTaskId: 'child-task-2',
      childThreadKey: 'child-task-2',
      title: 'Write unit tests for refresh lock',
      role: 'test',
      agentId: 'claude-code',
      agentName: 'Claude Code',
      model: 'claude-sonnet-4-5',
      isolation: 'shared',
      workState: 'result_available',
      taskState: 'COMPLETED',
      completedAt: new Date(Date.now() - 10_000).toISOString(),
    });
    const onSelect = vi.fn();

    mount(
      <MemoryRouter>
        <SubagentsPanel selectedId="sub_1" onSelect={onSelect} onRefresh={vi.fn()}>
          {[runningChild, completedChild]}
        </SubagentsPanel>
      </MemoryRouter>,
    );

    expect(host.textContent).toContain('1 running');
    expect(host.textContent).toContain('Audit OAuth token refresh');
    expect(host.textContent).toContain('Write unit tests for refresh lock');
    expect(host.textContent).toContain('Codex · gpt-5.4');
    expect(host.querySelector('input[placeholder="Steer Audit OAuth token refresh…"]')).not.toBeNull();

    // Task brief disclosure expands on click
    const briefToggle = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Task brief'));
    expect(briefToggle).toBeDefined();
    expect(host.textContent).not.toContain('Inspect the OAuth token refresh flow');
    act(() => { briefToggle!.click(); });
    expect(host.textContent).toContain('Inspect the OAuth token refresh flow');

    // Clicking another subagent selects it
    const secondOption = Array.from(host.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('Write unit tests for refresh lock'),
    ) as HTMLElement | undefined;
    expect(secondOption).toBeDefined();
    act(() => { secondOption!.click(); });
    expect(onSelect).toHaveBeenCalledWith('sub_2');
  });

  it('renders live inline DelegationCard in MessagesTimeline and dispatches conductor:subagent on click', () => {
    const liveChild = makeSubagent();
    const map = new Map([[liveChild.id, liveChild]]);
    const received: string[] = [];
    const onEvent = (e: Event): void => { received.push((e as CustomEvent<string>).detail); };
    document.addEventListener('conductor:subagent', onEvent);

    mount(
      <DelegationContext.Provider value={map}>
        <MessagesTimeline
          live={false}
          items={[{
            kind: 'delegation',
            id: 'ev-1',
            delegationId: 'sub_1',
            childTaskId: 'child-task-1',
            childThreadKey: 'child-task-1',
            title: 'Audit OAuth token refresh',
            role: 'research',
            agentName: 'Codex',
            model: 'openai/gpt-5.4',
            isolation: 'worktree',
            mode: 'async',
            at: liveChild.createdAt,
          }]}
        />
      </DelegationContext.Provider>,
    );

    expect(host.textContent).toContain('Audit OAuth token refresh');
    expect(host.textContent).toContain('Working');
    expect(host.textContent).toContain('Codex · gpt-5.4');
    expect(host.textContent).toContain('worktree');

    const button = host.querySelector('button');
    expect(button).not.toBeNull();
    act(() => { button!.click(); });
    expect(received).toEqual(['sub_1']);
    document.removeEventListener('conductor:subagent', onEvent);
  });

  it('removes a thread from Inbox notifications when transitioning from COMPLETED to RUNNING', () => {
    useTaskStore.getState().setTasks([makeTask({ id: 'thread-1', state: 'COMPLETED' })]);

    mount(
      <MemoryRouter>
        <SuggestionsInbox />
      </MemoryRouter>,
    );

    // Initially COMPLETED -> appears in Inbox with badge (1)
    const inboxButton = host.querySelector('button[aria-label="Inbox (1)"]') as HTMLButtonElement | null;
    expect(inboxButton).not.toBeNull();
    act(() => { inboxButton!.click(); });
    expect(host.textContent).toContain('Refactor authentication flow');
    expect(host.textContent).toContain('Completed');

    // Thread transitions from COMPLETED -> RUNNING
    act(() => {
      useTaskStore.getState().upsert(makeTask({
        id: 'thread-1',
        state: 'RUNNING',
        updatedAt: '2026-10-26T10:02:00.000Z',
      }));
    });

    expect(host.querySelector('button[aria-label="Inbox"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Refactor authentication flow');
    expect(host.textContent).toContain('Nothing needs your attention.');
  });

  it('keeps a COMPLETED parent thread out of Inbox notifications while a subagent is running', async () => {
    activeParents = ['thread-1'];
    childKeys = ['child-1'];
    useTaskStore.getState().setTasks([
      makeTask({ id: 'thread-1', state: 'COMPLETED' }),
      makeTask({ id: 'child-1', state: 'RUNNING', objective: 'Subagent task' }),
    ]);

    mount(
      <MemoryRouter>
        <SuggestionsInbox />
      </MemoryRouter>,
    );

    await act(async () => { await Promise.resolve(); });

    expect(host.querySelector('button[aria-label="Inbox"]')).not.toBeNull();
  });
});
