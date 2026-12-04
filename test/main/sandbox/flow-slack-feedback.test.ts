import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractJsonObject, safeParseFeedbackDecision, type FeedbackDefinition } from '../../../src/main/sandbox/flow-feedback';
import { SlackBot } from '../../../src/main/sandbox/slack-bot';
import { SlackAgentBridge, resolveSlackAgentTarget } from '../../../src/main/sandbox/slack-agent-bridge';
import { AgentFlowService } from '../../../src/main/sandbox/flow-service';
import { SqliteStore } from '@main/db/store';

const tempDirs: string[] = [];
function tempFile(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'conductor-slack-test-'));
  tempDirs.push(dir);
  return join(dir, name);
}
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('flow-feedback strong typing and JSON extraction', () => {
  const def: FeedbackDefinition = {
    name: 'Release Review',
    nodes: [
      { id: 'draft', kind: 'agent', agentId: 'a1', prompt: 'Draft post', x: 0, y: 0 },
      { id: 'review', kind: 'review', agentId: '', cli: 'claude', prompt: '', x: 0, y: 100 },
      { id: 'publish', kind: 'agent', agentId: 'a2', prompt: 'Publish', x: 0, y: 200 },
    ],
    edges: [
      { from: 'draft', to: 'review' },
      { from: 'review', to: 'publish' },
    ],
  };

  it('extracts valid JSON even when wrapped in leading/trailing prose', () => {
    const raw = 'I didn’t see any blockers, so here is the decision:\n{"route":{"type":"decision","next":["publish"]},"feedback":{"summary":"Approved by reviewer","instructions":["Proceed to publish"]}}\nHope that helps!';
    expect(extractJsonObject(raw)).toContain('"publish"');
    const parsed = safeParseFeedbackDecision(raw, def, 'review');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.decision.route.next).toEqual(['publish']);
      expect(parsed.decision.feedback.summary).toBe('Approved by reviewer');
    }
  });

  it('returns a typed error instead of throwing on plain-text non-JSON replies', () => {
    const parsed = safeParseFeedbackDecision('I didn’t see any email to route.', def, 'review');
    expect(parsed).toEqual({ ok: false, error: 'Feedback agent did not return a JSON object.' });
  });

  it('enforces Zod schema strictly and rejects unknown target nodes', () => {
    const bad = safeParseFeedbackDecision('{"route":{"type":"decision","next":["nonexistent"]},"feedback":{"summary":"x","instructions":["y"]}}', def, 'review');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('outgoing steps or one earlier agent step');
  });
});

describe('SlackBot client', () => {
  it('connects with bot token + channel, posts in a thread, and ignores bot messages', async () => {
    const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const fakeFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      calls.push({ url, ...(body !== undefined ? { body } : {}) });
      if (url.endsWith('/auth.test')) return new Response(JSON.stringify({ ok: true, user_id: 'U_BOT', team: 'Acme' }));
      if (url.endsWith('/chat.postMessage')) {
        const ts = body?.['thread_ts'] !== undefined ? '1700000001.000200' : '1700000000.000100';
        return new Response(JSON.stringify({ ok: true, ts }));
      }
      if (url.includes('/conversations.replies')) {
        return new Response(JSON.stringify({
          ok: true,
          messages: [
            { ts: '1700000000.000100', thread_ts: '1700000000.000100', user: 'U_BOT', bot_id: 'B1', text: 'Draft ready' },
            { ts: '1700000002.000300', thread_ts: '1700000000.000100', user: 'U_OWNER', text: 'Looks good, approve!' },
          ],
        }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }) as unknown as typeof fetch;

    const slack = new SlackBot({ file: tempFile('slackbot.json'), fetch: fakeFetch });
    const status = await slack.connect({ botToken: 'xoxb-123456-abcdef', channelId: 'C0123456789' });
    expect(status).toMatchObject({ configured: true, channelId: 'C0123456789', team: 'Acme', botUserId: 'U_BOT' });

    const first = await slack.send('Draft ready for review', 'task-1');
    expect(first.threadTs).toBe('1700000000.000100');

    const second = await slack.send('Agent 2 follow-up', 'task-2', { threadTs: first.threadTs });
    expect(second.threadTs).toBe('1700000000.000100');
    expect(calls.at(-1)?.body?.['thread_ts']).toBe('1700000000.000100');

    const replies = await slack.repliesInThread(first.threadTs);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.text).toBe('Looks good, approve!');
  });
});

describe('AgentFlowService Slack thread continuity, feedback retry, and review confirmation', () => {
  it('retries invalid JSON feedback, sends confirmation in the same Slack thread, and shares threadId across agents', async () => {
    const store = new SqliteStore(':memory:');
    store.migrate();
    const posted: Array<{ text: string; thread_ts?: string }> = [];
    const fakeFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      if (url.endsWith('/auth.test')) return new Response(JSON.stringify({ ok: true, user_id: 'U_BOT', team: 'Acme' }));
      if (url.endsWith('/chat.postMessage')) {
        posted.push({ text: String(body?.['text'] ?? ''), ...(typeof body?.['thread_ts'] === 'string' ? { thread_ts: body['thread_ts'] } : {}) });
        return new Response(JSON.stringify({ ok: true, ts: body?.['thread_ts'] !== undefined ? '1700000005.000100' : '1700000000.000100' }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }) as unknown as typeof fetch;

    const slack = new SlackBot({ file: tempFile('slackbot.json'), fetch: fakeFetch });
    await slack.connect({ botToken: 'xoxb-123456-abcdef', channelId: 'C0123456789' });

    const agent1Id = '11111111-1111-4111-8111-111111111111';
    const agent2Id = '22222222-2222-4222-8222-222222222222';
    const createdTasks: Array<{ id: string; objective: string }> = [];
    let taskCounter = 0;

    const flows = new AgentFlowService({
      store,
      slack,
      agents: {
        get: (id) => (id === agent1Id ? { id, name: 'Writer' } : id === agent2Id ? { id, name: 'Publisher' } : undefined),
        list: () => [{ id: agent1Id, name: 'Writer', description: '' }, { id: agent2Id, name: 'Publisher', description: '' }],
        startingCli: () => 'claude',
        bindThread: () => undefined,
      },
      workspaceId: () => 'ws-1',
    });

    flows.setTaskCreator(async ({ objective, onCreated }) => {
      taskCounter += 1;
      const task = { id: `task-${taskCounter}`, objective } as unknown as import('../../../src/shared/domain').Task;
      createdTasks.push({ id: task.id, objective });
      onCreated?.(task);
      return task;
    });
    flows.setReplyReader(() => 'Done');

    // First feedback router call returns prose ("I didn't see..."), second retry returns valid JSON.
    let routerCalls = 0;
    flows.setFeedbackRouter(async () => {
      routerCalls += 1;
      if (routerCalls === 1) return 'I didn’t see any issues, looks great!';
      return JSON.stringify({
        route: { type: 'decision', next: ['publish'] },
        feedback: { summary: 'Approved for publishing', instructions: ['Publish the final draft'] },
      });
    });

    const flow = flows.save({
      name: 'Blog Pipeline',
      input: 'Launch post',
      nodes: [
        { id: 'draft', kind: 'agent', agentId: agent1Id, prompt: 'Write draft and post to Slack', x: 0, y: 0 },
        { id: 'review', kind: 'review', channel: 'slack', cli: 'claude', agentId: '', prompt: '', x: 0, y: 120 },
        { id: 'publish', kind: 'agent', agentId: agent2Id, prompt: 'Publish and notify in Slack', x: 0, y: 240 },
      ],
      edges: [
        { from: 'draft', to: 'review' },
        { from: 'review', to: 'publish' },
      ],
      schedule: null,
    });

    await flows.run(flow.id, 'manual');
    // Agent 1 (task-1) posts to Slack and records the run's thread_ts.
    const firstMsg = await slack.send('Draft is ready for your review', 'task-1');
    flows.recordRunThread('task-1', { slackThreadTs: firstMsg.threadTs });
    await flows.taskSettled({ id: 'task-1', state: 'COMPLETED' });

    // User replies in that Slack thread.
    await slack.repliesInThread; // type-checked
    await flows.slackArrived({
      id: '1700000002.000200',
      threadId: firstMsg.threadTs,
      channelId: 'C0123456789',
      userId: 'U_USER',
      botId: '',
      text: 'Looks great, go ahead and publish!',
      at: new Date(Date.now() + 1000).toISOString(),
    });

    // Router retried once and succeeded.
    expect(routerCalls).toBe(2);
    // Review step posted a confirmation inside the EXACT same Slack thread.
    expect(posted.some((m) => m.thread_ts === firstMsg.threadTs && m.text.includes('Review feedback received'))).toBe(true);
    // Agent 2 (task-2) started and shares the EXACT same workflow run threadId!
    expect(createdTasks).toHaveLength(2);
    expect(createdTasks[1]?.objective).toContain(firstMsg.threadTs);
    expect(flows.runThreadForTask('task-2')?.slackThreadTs).toBe(firstMsg.threadTs);
    store.close();
  });
});

describe('SlackAgentBridge (interact with any agent via Slack)', () => {
  const sandboxAgents = [
    { id: 'agent-1', name: 'Researcher', description: 'Finds info' },
    { id: 'agent-2', name: 'Coder', description: 'Writes code' },
  ];
  const clis = [
    { id: 'claude', name: 'Claude Code', available: true },
    { id: 'codex', name: 'Codex', available: true },
  ];

  it('resolves @AgentName, AgentName:, CLI names, and thread fallback cleanly', () => {
    expect(resolveSlackAgentTarget('@Coder fix the tests', sandboxAgents, clis)).toMatchObject({
      kind: 'sandbox', id: 'agent-2', name: 'Coder', prompt: 'fix the tests', explicit: true,
    });
    expect(resolveSlackAgentTarget('<@U0CPTBET73N> Researcher: summarize AI news', sandboxAgents, clis)).toMatchObject({
      kind: 'sandbox', id: 'agent-1', name: 'Researcher', prompt: 'summarize AI news', explicit: true,
    });
    expect(resolveSlackAgentTarget('@claude explain this diff', sandboxAgents, clis)).toMatchObject({
      kind: 'cli', id: 'claude', name: 'Claude Code', prompt: 'explain this diff', explicit: true,
    });
    expect(resolveSlackAgentTarget('follow up question', sandboxAgents, clis, { kind: 'sandbox', id: 'agent-2', name: 'Coder' })).toMatchObject({
      kind: 'sandbox', id: 'agent-2', prompt: 'follow up question', explicit: false,
    });
  });

  it('routes Slack messages to any agent, keeps thread continuity, and skips workflow threads', async () => {
    const posted: Array<{ text: string; thread_ts?: string }> = [];
    const fakeFetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      if (url.endsWith('/auth.test')) return new Response(JSON.stringify({ ok: true, user_id: 'U_BOT', team: 'Acme' }));
      if (url.endsWith('/chat.postMessage')) {
        posted.push({ text: String(body?.['text'] ?? ''), ...(typeof body?.['thread_ts'] === 'string' ? { thread_ts: body['thread_ts'] } : {}) });
        return new Response(JSON.stringify({ ok: true, ts: '1700000099.000100' }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }) as unknown as typeof fetch;

    const slack = new SlackBot({ file: tempFile('slackbot.json'), fetch: fakeFetch });
    await slack.connect({ botToken: 'xoxb-123456-abcdef', channelId: 'C0123456789' });

    const created: Array<{ id: string; parentTaskId?: string; objective: string; agentId?: string }> = [];
    const bound: Array<{ threadId: string; agentId: string }> = [];
    let counter = 0;

    const bridge = new SlackAgentBridge({
      file: tempFile('slack-threads.json'),
      slack,
      agents: {
        list: () => sandboxAgents,
        startingCli: () => 'claude',
        bindThread: (threadId, agentId) => { bound.push({ threadId, agentId }); },
      },
      listClis: () => clis,
      workspaceId: () => 'ws-1',
      isWorkflowThread: (ts) => ts === '1700000000.999999',
    });

    bridge.setTaskCreator(async ({ objective, parentTaskId, agentId, onCreated }) => {
      counter += 1;
      const task = { id: `t-${counter}`, threadId: parentTaskId ?? `t-${counter}` } as unknown as import('../../../src/shared/domain').Task;
      created.push({ id: task.id, ...(parentTaskId !== undefined ? { parentTaskId } : {}), objective, ...(agentId !== undefined ? { agentId } : {}) });
      onCreated?.(task);
      return task;
    });
    bridge.setReplyReader((taskId) => `Answer for ${taskId}`);

    // Workflow thread is ignored by the agent chat bridge.
    await bridge.handleMessage({ id: '1700000001.000100', threadId: '1700000000.999999', channelId: 'C0123456789', userId: 'U_USER', botId: '', text: 'approve', at: new Date().toISOString() });
    expect(created).toHaveLength(0);

    // First message starts Coder in Slack thread 1700000010.000100.
    await bridge.handleMessage({ id: '1700000010.000100', threadId: '1700000010.000100', channelId: 'C0123456789', userId: 'U_USER', botId: '', text: '@Coder build a parser', at: new Date().toISOString() });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ id: 't-1', objective: 'build a parser' });
    expect(bound).toEqual([{ threadId: 't-1', agentId: 'agent-2' }]);

    await bridge.taskSettled({ id: 't-1', state: 'COMPLETED' });
    expect(posted.some((m) => m.thread_ts === '1700000010.000100' && m.text.includes('Answer for t-1'))).toBe(true);

    // Follow-up in the same Slack thread continues the same Conductor thread (parentTaskId = t-1).
    await bridge.handleMessage({ id: '1700000011.000100', threadId: '1700000010.000100', channelId: 'C0123456789', userId: 'U_USER', botId: '', text: 'now add tests', at: new Date().toISOString() });
    expect(created).toHaveLength(2);
    expect(created[1]).toMatchObject({ id: 't-2', parentTaskId: 't-1', objective: 'now add tests' });
  });
});
