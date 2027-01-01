// @vitest-environment happy-dom
import { act, createElement, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { AgentFlow, FlowRun, FlowRunNode } from '@shared/agent-flows';
import type { SandboxAgent } from '@shared/sandbox-agents';
import { FlowEditor } from '../../src/renderer/components/agents/FlowEditor';
import { FlowHistory } from '../../src/renderer/components/agents/FlowHistory';
import { latestAttempt } from '../../src/renderer/lib/flow-run-progress';

const step = (nodeId: string, status: FlowRunNode['status'], batchIndex?: number): FlowRunNode => ({
  nodeId, stepId: 'tailor', status, attempt: batchIndex ?? 1, taskId: null, output: '', note: '',
  ...(batchIndex === undefined ? {} : { batchIndex, batchTotal: 3 }),
});

const run = (nodes: FlowRunNode[]): FlowRun => ({
  id: 'run', flowId: 'flow', trigger: 'watch', status: 'running', input: '',
  startedAt: '2026-12-18T16:42:15Z', pausedAt: null, finishedAt: null, nodes,
});

describe('flow editor step progress', () => {
  it('shows the reached batch while later copies are queued', () => {
    const first = step('tailor', 'running', 1);
    const second = step('tailor-2', 'waiting', 2);
    const third = step('tailor-3', 'waiting', 3);

    expect(latestAttempt(run([first, second, third]), 'tailor')).toBe(first);
    expect(latestAttempt(run([{ ...first, status: 'done' }, second, third]), 'tailor')?.status).toBe('done');

    const activeSecond = { ...second, status: 'running' } as const;
    expect(latestAttempt(run([{ ...first, status: 'done' }, activeSecond, third]), 'tailor')).toBe(activeSecond);
  });

  it('shows a pending rewind in the reached batch without selecting an older batch afterward', () => {
    const first = step('tailor', 'done', 1);
    const second = step('tailor-2', 'waiting', 2);
    const third = step('tailor-3', 'waiting', 3);
    const rewind = step('tailor-1-rewind', 'waiting', 1);

    expect(latestAttempt(run([first, second, third, rewind]), 'tailor')).toBe(rewind);
    const activeSecond = { ...second, status: 'running' } as const;
    expect(latestAttempt(run([first, activeSecond, third, { ...rewind, status: 'done' }]), 'tailor')).toBe(activeSecond);
  });

  it('shows the latest attempt in an unbatched flow', () => {
    const rewind = step('tailor-rewind', 'waiting');
    expect(latestAttempt(run([step('tailor', 'done'), rewind]), 'tailor')).toBe(rewind);
  });

  it('refreshes the editor and collapsed history as an active watcher run advances', async () => {
    const now = '2026-12-18T16:42:15Z';
    const agent: SandboxAgent = {
      id: 'tailor-agent', name: 'Resume Tailor', description: '', instructions: '', clis: [], models: {},
      tools: [], approval: 'risky', color: '', icon: '', createdAt: now, updatedAt: now,
    };
    const flow: AgentFlow = {
      id: 'flow', name: 'Internships', input: '', schedule: null, paused: false, lastRunAt: null, nextRunAt: null,
      createdAt: now, updatedAt: now,
      nodes: [
        { id: 'tailor', agentId: agent.id, prompt: 'Tailor resumes', x: 0, y: 0 },
        { id: 'review', kind: 'review', agentId: '', prompt: '', x: 260, y: 0 },
      ],
      edges: [{ from: 'tailor', to: 'review' }],
    };
    const working = run([step('tailor', 'done', 1), step('tailor-2', 'running', 2), step('tailor-3', 'waiting', 3)]);
    const review: FlowRunNode = {
      ...step('review-2', 'running', 2), stepId: 'review', note: 'Waiting for your reply on Slack.',
    };
    let current: FlowRun | undefined;
    const status = async () => ({ configured: false });
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('conductor', {
      flows: {
        runs: async () => current === undefined ? [] : [current],
        watcherStates: async () => [],
        history: async () => current === undefined ? [] : [{
          ...current, flowName: flow.name, labels: { 'tailor-2': agent.name, 'review-2': 'Review my reply' },
        }],
      },
      agents: { list: async () => [] }, mail: { status }, slack: { status },
    });
    const container = document.createElement('div');
    const root = createRoot(container);
    const editorStatus = () => container.querySelector('[role="status"]')?.textContent ?? '';
    const historyActivity = () => container.querySelector('[aria-label="History under test"] button[aria-expanded="false"]')?.textContent ?? '';

    try {
      await act(async () => {
        root.render(createElement(Fragment, null,
          createElement(FlowEditor, { flow, agents: [agent], onSaved: vi.fn(), onDeleted: vi.fn(), onOpenHistory: vi.fn() }),
          createElement('section', { 'aria-label': 'History under test' },
            createElement(FlowHistory, { onOpenFlow: vi.fn(), onBack: vi.fn() }),
          ),
        ));
      });
      expect(container.textContent).toContain('No runs yet');

      current = working;
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(editorStatus()).toContain('Batch 2 of 3 · Resume Tailor');
      expect(historyActivity()).toContain('Batch 2 of 3 · Resume Tailor');
      expect(container.querySelector('[data-node-id="tailor"]')?.textContent).toContain('Working');

      current = run([step('tailor', 'done', 1), step('tailor-2', 'done', 2), step('tailor-3', 'waiting', 3), review]);
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(editorStatus()).toContain('Batch 2 of 3 · Waiting for your reply on Slack.');
      expect(historyActivity()).toContain('Batch 2 of 3 · Waiting for your reply on Slack.');
    } finally {
      await act(async () => { root.unmount(); });
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
