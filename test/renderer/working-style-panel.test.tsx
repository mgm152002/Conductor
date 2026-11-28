// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkingStylePanel } from '../../src/renderer/components/workspace/WorkingStylePanel';
import { ProactiveSettings } from '../../src/renderer/components/settings/ProactiveSettings';
import { AgentReply } from '../../src/renderer/components/agents/AgentReply';
import { useWorkspaceStore } from '../../src/renderer/stores/workspace-store';
import { useQuestionStore } from '../../src/renderer/stores/question-store';
import type { AgentQuestionRequest, Task } from '@shared/domain';
import type { SandboxAgent } from '@shared/sandbox-agents';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WS = '11111111-1111-4111-8111-111111111111';
const PID = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';

const proposal = {
  id: PID, action: 'create', name: 'Short replies', preference: 'Keep replies short', scope: 'global', scopeRef: '',
  origin: 'answer', reason: 'How much detail?', createdAt: new Date().toISOString(),
};
const skill = {
  skillId: SID, name: 'Ask first', preference: 'Ask before deleting files', scope: 'global', scopeRef: '',
  enabled: true, appliedCount: 14, origin: 'answer', approvedAt: new Date().toISOString(),
};

const ws = {
  config: vi.fn(), setProactive: vi.fn(), proposals: vi.fn(), skills: vi.fn(),
  approve: vi.fn(), reject: vi.fn(), edit: vi.fn(), setEnabled: vi.fn(), remove: vi.fn(),
};

let container: HTMLElement | null = null;
const roots: Root[] = [];
beforeEach(() => {
  for (const fn of Object.values(ws)) fn.mockReset();
  ws.config.mockResolvedValue({ proactiveMode: true, interviewStarted: true, learningLlm: true, pendingObservations: 0 });
  ws.proposals.mockResolvedValue([proposal]);
  ws.skills.mockResolvedValue([skill]);
  ws.approve.mockResolvedValue(skill);
  (globalThis as unknown as { window: { conductor: unknown } }).window.conductor = { workingStyle: ws };
  useWorkspaceStore.setState({ workspaces: [{ id: WS, name: 'conductor', rootPath: '/x', createdAt: '', updatedAt: '' }] });
});
afterEach(async () => {
  await act(async () => { roots.splice(0).forEach((root) => { root.unmount(); }); });
  vi.useRealTimers();
  container?.remove();
  container = null;
});

async function mount(node: React.ReactElement): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => { root.render(createElement(MemoryRouter, null, node)); });
  return container;
}
const btn = (el: HTMLElement, text: string): HTMLButtonElement =>
  [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

async function pickScope(el: HTMLElement, label: string, option: string): Promise<void> {
  const trigger = el.querySelector<HTMLButtonElement>(`button[aria-label="Scope for ${label}"][aria-haspopup="menu"]`)!;
  await act(async () => { trigger.click(); });
  const choice = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
    .find((item) => item.textContent?.trim() === option)!;
  await act(async () => { choice.click(); });
}

describe('WorkingStylePanel', () => {
  it('renders proposals and active skills', async () => {
    const el = await mount(createElement(WorkingStylePanel));
    expect(el.textContent).toContain('Proposed (1)');
    expect(el.textContent).toContain('Keep replies short');
    expect(el.textContent).toContain('From your answer');
    expect(el.textContent).toContain('Active (1)');
    expect(el.textContent).toContain('applied 14×');
  });

  it('approves with the chosen scope', async () => {
    const el = await mount(createElement(WorkingStylePanel));
    await pickScope(el, 'Short replies', 'conductor');
    await act(async () => { btn(el, 'Approve').click(); });
    expect(ws.approve).toHaveBeenCalledWith({ id: PID, edits: { scope: 'project', scopeRef: WS } });
  });

  it('links to project setup when Everywhere is the only available scope', async () => {
    useWorkspaceStore.setState({ workspaces: [] });
    const el = await mount(createElement(WorkingStylePanel));
    const scope = el.querySelector<HTMLButtonElement>('button[aria-label="Scope for Short replies"][aria-haspopup="menu"]');
    expect(scope?.disabled).toBe(true);
    expect(scope?.textContent).toBe('Everywhere');
    expect(el.querySelector('a[href="/settings/projects"]')?.textContent).toBe('Add a project');
    expect(btn(el, 'Start an interview')).toBeUndefined();
    expect(btn(el, 'Process answers now')).toBeUndefined();
  });

  it('shows new proposals while Learning is open', async () => {
    vi.useFakeTimers();
    ws.proposals.mockResolvedValue([]);
    const el = await mount(createElement(WorkingStylePanel));
    expect(el.textContent).not.toContain('Keep replies short');

    ws.proposals.mockResolvedValue([proposal]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(el.textContent).toContain('Keep replies short');
  });

  it('rejects a proposal', async () => {
    const el = await mount(createElement(WorkingStylePanel));
    await act(async () => { btn(el, 'Reject').click(); });
    expect(ws.reject).toHaveBeenCalledWith(PID);
  });

  it('turns a skill off', async () => {
    const el = await mount(createElement(WorkingStylePanel));
    await act(async () => { btn(el, 'Turn off').click(); });
    expect(ws.setEnabled).toHaveBeenCalledWith(SID, false);
  });

  it('re-scopes an active skill', async () => {
    ws.edit.mockResolvedValue(skill);
    const el = await mount(createElement(WorkingStylePanel));
    ws.skills.mockResolvedValueOnce([{ ...skill, scope: 'project', scopeRef: WS }]);
    await pickScope(el, 'Ask first', 'conductor');
    expect(ws.edit).toHaveBeenCalledWith({ skillId: SID, edits: { scope: 'project', scopeRef: WS } });
    await pickScope(el, 'Ask first', 'Everywhere');
    expect(ws.edit).toHaveBeenLastCalledWith({ skillId: SID, edits: { scope: 'global', scopeRef: '' } });
  });

  it('shows the no-LLM note when proactive mode is on without a learning LLM', async () => {
    ws.config.mockResolvedValue({ proactiveMode: true, interviewStarted: true, learningLlm: false });
    ws.proposals.mockResolvedValue([]);
    ws.skills.mockResolvedValue([]);
    const el = await mount(createElement(WorkingStylePanel));
    expect(el.textContent).toContain('Approve a Learning LLM to turn your answers into skills');
  });

  it('points to Settings when proactive mode is off and nothing exists', async () => {
    ws.config.mockResolvedValue({ proactiveMode: false, interviewStarted: false, learningLlm: false });
    ws.proposals.mockResolvedValue([]);
    ws.skills.mockResolvedValue([]);
    const el = await mount(createElement(WorkingStylePanel));
    expect(el.textContent).toContain('Turn on Proactive mode in Settings to start');
  });
});

describe('ProactiveSettings', () => {
  it('enables Proactive mode without leaving Settings', async () => {
    ws.config.mockResolvedValue({ proactiveMode: false, interviewStarted: false, learningLlm: false, pendingObservations: 0 });
    ws.setProactive.mockResolvedValue({ config: { proactiveMode: true, interviewStarted: false } });
    function SettingsRoute(): React.JSX.Element {
      const { pathname } = useLocation();
      return createElement('div', { 'data-path': pathname }, createElement(ProactiveSettings));
    }
    const el = await mount(createElement(SettingsRoute));
    const toggle = el.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => { toggle.click(); });
    expect(ws.setProactive).toHaveBeenCalledWith(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(el.querySelector('[data-path]')?.getAttribute('data-path')).toBe('/');
  });
});

it('lets the user answer an Agent mode preference question in its reply', async () => {
  const at = '2026-11-28T12:00:00Z';
  const task: Task = {
    id: 'active-task', workspaceId: WS, objective: 'Review this change', state: 'RUNNING',
    acceptanceCriteria: [], contextRefs: [], createdAt: at, updatedAt: at,
  };
  const agent: SandboxAgent = {
    id: 'reviewer', name: 'Reviewer', description: '', instructions: '', clis: ['codex'], models: {},
    tools: [], approval: 'risky', color: '', icon: '', createdAt: at, updatedAt: at,
  };
  const request: AgentQuestionRequest = {
    id: 'question', taskId: task.id, agent: 'Codex', status: 'pending', createdAt: at,
    questions: [{ id: 'detail', question: 'How detailed should reviews be?', options: [{ id: 'brief', label: 'Brief' }] }],
  };
  const answer = vi.fn(async () => undefined);
  Object.assign(window.conductor, {
    task: { details: async () => ({ task, steps: [], events: [], artifacts: [] }) },
    settings: { get: async () => false },
    question: { answer },
  });
  useQuestionStore.getState().setPending([{ ...request, id: 'unrelated', taskId: 'other-task' }, request]);
  try {
    const el = await mount(createElement(AgentReply, { agent, task, named: true }));
    const option = el.querySelector<HTMLButtonElement>('[role="radio"]');
    expect(option?.textContent).toBe('Brief');
    await act(async () => { option?.click(); });
    await act(async () => { btn(el, 'Send answer').click(); });
    expect(answer).toHaveBeenCalledWith({ id: request.id, answers: { detail: ['Brief'] } });
    expect(el.querySelector('[aria-label="Agent questions"]')).toBeNull();
  } finally {
    await act(async () => { useQuestionStore.getState().setPending([]); });
  }
});
