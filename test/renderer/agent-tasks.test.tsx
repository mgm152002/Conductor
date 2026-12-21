import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { normalizeAgentTasks } from '@shared/agent-tasks';
import type { Task, TaskEvent } from '@shared/domain';
import type { TaskDetails } from '@shared/task-view';
import type { ChatMessage } from '@shared/chat-contract';
import { buildChatMessageTimeline, buildTimeline } from '../../src/renderer/lib/timeline';
import { MessagesTimeline } from '../../src/renderer/components/chat/MessagesTimeline';

const baseTask: Task = {
  id: 'task-1',
  workspaceId: 'ws-1',
  objective: 'Release v0.16.27',
  state: 'COMPLETED',
  acceptanceCriteria: ['response: nonempty'],
  contextRefs: [],
  createdAt: '2026-12-20T00:00:00Z',
  updatedAt: '2026-12-20T00:01:00Z',
};

function makeDetails(events: TaskEvent[]): TaskDetails {
  return {
    task: baseTask,
    steps: [],
    events,
    artifacts: [],
    attachments: [],
    approvals: [],
    verification: null,
  };
}

describe('AgentTasksCard rendering and cross-agent normalization', () => {
  it('normalizes task lists from Antigravity, Claude Code, Codex, and ACP', () => {
    expect(normalizeAgentTasks([
      { title: 'A', status: 'done' },
      { content: 'B', status: 'in_progress' },
      { step: 'C', status: 'inProgress' },
      { text: 'D', completed: true },
      { subject: 'E', status: 'failed' },
      { title: 'F', status: 'skipped' },
    ])).toEqual([
      { title: 'A', status: 'completed' },
      { title: 'B', status: 'in_progress' },
      { title: 'C', status: 'in_progress' },
      { title: 'D', status: 'completed' },
      { title: 'E', status: 'failed' },
      { title: 'F', status: 'skipped' },
    ]);
  });

  it('updates a single tasks card in place in buildTimeline and renders it in MessagesTimeline', () => {
    const events: TaskEvent[] = [
      {
        id: 'e1',
        taskId: baseTask.id,
        kind: 'log',
        payload: {
          kind: 'plan',
          key: 'claude:tasks',
          source: 'Claude Code',
          message: 'Tasks · 0/2 done',
          tasks: [
            { id: '1', title: 'Audit adapter', status: 'in_progress' },
            { id: '2', title: 'Write tests', status: 'pending' },
          ],
        },
        createdAt: '2026-12-20T00:00:01Z',
      },
      {
        id: 'e2',
        taskId: baseTask.id,
        kind: 'log',
        payload: {
          kind: 'plan',
          key: 'claude:tasks',
          source: 'Claude Code',
          message: 'Tasks · 1/2 done',
          tasks: [
            { id: '1', title: 'Audit adapter', status: 'completed' },
            { id: '2', title: 'Write tests', status: 'in_progress' },
          ],
        },
        createdAt: '2026-12-20T00:00:05Z',
      },
    ];
    const items = buildTimeline(baseTask, makeDetails(events));
    const cards = items.filter((item) => item.kind === 'tasks');
    expect(cards).toHaveLength(1);

    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(MessagesTimeline, { items, live: true })));
    expect(html).toContain('aria-label="Agent tasks"');
    expect(html).toContain('Claude Code');
    expect(html).toContain('1/2 done');
    expect(html).toContain('Audit adapter');
    expect(html).toContain('Write tests');
    expect(html).toContain('In progress');
  });

  it('upgrades Codex todo_list items into a structured tasks card', () => {
    const events: TaskEvent[] = [
      {
        id: 'c1',
        taskId: baseTask.id,
        kind: 'stream',
        payload: {
          kind: 'stdout',
          data: JSON.stringify({
            type: 'item.completed',
            item: {
              id: 'todo-1',
              type: 'todo_list',
              items: [
                { text: 'Check lint', completed: true },
                { text: 'Build app', completed: false },
              ],
            },
          }),
        },
        createdAt: '2026-12-20T00:00:01Z',
      },
    ];
    const items = buildTimeline(baseTask, makeDetails(events));
    const card = items.find((item) => item.kind === 'tasks');
    expect(card).toBeDefined();
    expect(card?.kind === 'tasks' ? card.tasks : []).toEqual([
      { title: 'Check lint', status: 'completed' },
      { title: 'Build app', status: 'pending' },
    ]);
  });

  it('renders tasks in buildChatMessageTimeline for casual chat messages', () => {
    const msg: ChatMessage = {
      id: 'm1',
      threadId: 't1',
      role: 'assistant',
      content: 'Working on it.',
      status: 'complete',
      createdAt: '2026-12-20T00:00:00Z',
      attachments: [],
      activity: [
        {
          id: 'a1',
          key: 'agy:tasks',
          kind: 'plan',
          label: 'Tasks · 1/2 done',
          status: 'running',
          source: 'Antigravity',
          createdAt: '2026-12-20T00:00:00Z',
          tasks: [
            { title: 'Gather context', status: 'completed' },
            { title: 'Draft response', status: 'in_progress' },
          ],
        },
      ],
    };
    const items = buildChatMessageTimeline(msg);
    expect(items.some((item) => item.kind === 'tasks')).toBe(true);
  });
});
