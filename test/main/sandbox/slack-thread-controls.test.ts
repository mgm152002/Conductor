import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentModelCatalog, RunOptions } from '@shared/agent-models';
import type { AgentQuestionAnswers, AgentQuestionRequest, Task } from '@shared/domain';
import {
  SlackAgentBridge,
  parseSlackDelegateCommand,
  parseSlackModelCommand,
  parseSlackQuestionAnswer,
  parseSlackQueueCommand,
  parseSlackSteerCommand,
  type SlackNotificationTarget,
} from '../../../src/main/sandbox/slack-agent-bridge';
import type { SlackBot, SlackMessage } from '../../../src/main/sandbox/slack-bot';
import {
  markdownToSlackMrkdwn,
  translateTablesForSlack,
} from '../../../src/main/sandbox/slack-reply';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

let msgSeq = 1;
function slackMsg(text: string, threadId = '1700000000.000100'): SlackMessage {
  const id = `1700000${String(msgSeq++).padStart(3, '0')}.000100`;
  return { id, threadId, channelId: 'C1', userId: 'U1', botId: '', text, at: new Date().toISOString() };
}

function makeTask(id: string, parentTaskId?: string): Task {
  const now = new Date().toISOString();
  return {
    id,
    workspaceId: 'ws-1',
    objective: 'test',
    acceptanceCriteria: [],
    contextRefs: [],
    state: 'RUNNING',
    threadId: parentTaskId ?? id,
    ...(parentTaskId !== undefined ? { parentTaskId } : {}),
    createdAt: now,
    updatedAt: now,
  } as Task;
}

const CATALOGS: Record<string, AgentModelCatalog> = {
  'claude-code': {
    agentId: 'claude-code',
    source: 'builtin',
    efforts: ['low', 'medium', 'high', 'max'],
    models: [
      { id: 'haiku', label: 'Haiku', tier: 'economy', efforts: ['low', 'medium', 'high'] },
      { id: 'sonnet', label: 'Sonnet', tier: 'balanced', isDefault: true, efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'opus', label: 'Opus', tier: 'premium', efforts: ['low', 'medium', 'high', 'max'] },
    ],
  },
  codex: {
    agentId: 'codex',
    source: 'cli',
    efforts: ['low', 'medium', 'high'],
    models: [
      { id: 'gpt-5.4', label: 'GPT-5.4', tier: 'premium', isDefault: true, efforts: ['low', 'medium', 'high'] },
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', tier: 'economy', efforts: ['low', 'medium'] },
    ],
  },
};

function setupBridge() {
  const dir = mkdtempSync(join(tmpdir(), 'slack-ctrl-'));
  dirs.push(dir);
  const sent: Array<{ text: string; threadTs?: string }> = [];
  const replies: Array<{ text: string; threadTs?: string }> = [];
  const localCalls: Array<{
    id: string;
    objective: string;
    parentTaskId?: string;
    agentId?: string;
    runOptions?: RunOptions;
  }> = [];
  const cloudCalls: Array<{
    id: string;
    hostId: string;
    objective: string;
    parentTaskId?: string;
    agentId?: string;
    sandboxAgentId?: string;
    runOptions?: RunOptions;
  }> = [];
  const cancelled: string[] = [];
  const answeredQuestions: Array<{ id: string; answers: AgentQuestionAnswers }> = [];
  const notificationTargets = new Map<string, SlackNotificationTarget>();
  let taskCounter = 1;
  let sendCounter = 1;

  const slack = {
    status: () => ({ configured: true, socketMode: true, listening: true }),
    isOwner: () => true,
    onMessage: () => () => {},
    send: vi.fn(async (text: string, _taskId?: string, opts?: { threadTs?: string }) => {
      const ts = opts?.threadTs ?? `1700009${String(sendCounter++).padStart(3, '0')}.000100`;
      sent.push({ text, ...(opts?.threadTs !== undefined ? { threadTs: opts.threadTs } : {}) });
      return { ts, threadTs: ts, summary: `Posted in ${ts}` };
    }),
    sendReply: vi.fn(async (text: string, _blocks?: unknown, opts?: { threadTs?: string }) => {
      replies.push({ text, ...(opts?.threadTs !== undefined ? { threadTs: opts.threadTs } : {}) });
      return { ts: '1.0' };
    }),
    recent: vi.fn(async () => []),
    repliesInThread: vi.fn(async () => []),
  } as unknown as SlackBot;

  const bridge = new SlackAgentBridge({
    file: join(dir, 'threads.json'),
    slack,
    agents: {
      list: () => [
        { id: 'agent-coder', name: 'Coder', description: 'Writes code' },
        { id: 'agent-qa', name: 'QA', description: 'Runs tests' },
      ],
      startingCli: (agentId) => (agentId === 'agent-qa' ? 'claude-code' : 'codex'),
      bindThread: vi.fn(),
    },
    listClis: () => [
      { id: 'codex', name: 'Codex', available: true },
      { id: 'claude-code', name: 'Claude Code', available: true },
    ],
    workspaceId: () => 'ws-1',
    cancelTask: vi.fn(async (taskId: string) => {
      cancelled.push(taskId);
      await bridge.taskSettled({ id: taskId, state: 'CANCELLED' });
    }),
    cloud: {
      listHosts: () => [
        { id: 'host-gcp', name: 'GCP1', url: 'https://gcp1.example.com' },
        { id: 'host-aws', name: 'AWS-East', url: 'https://aws.example.com' },
      ],
      createDelegatedTask: vi.fn(async (hostId, input) => {
        const id = `cloud-task-${taskCounter++}`;
        cloudCalls.push({
          id,
          hostId,
          objective: input.objective,
          ...(input.parentTaskId !== undefined ? { parentTaskId: input.parentTaskId } : {}),
          ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
          ...(input.sandboxAgentId !== undefined ? { sandboxAgentId: input.sandboxAgentId } : {}),
          ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
        });
        return makeTask(id, input.parentTaskId);
      }),
      onThreadDelegated: vi.fn(),
    },
    models: {
      getCatalog: async (cliId) => CATALOGS[cliId] ?? { agentId: cliId, models: [], efforts: [], source: 'none' },
      listClisForAgent: (agentId) => (agentId === 'agent-coder' ? ['codex', 'claude-code'] : ['claude-code']),
    },
    resolveNotificationThread: (threadTs) => notificationTargets.get(threadTs),
    questions: {
      answer: vi.fn((id: string, answers: AgentQuestionAnswers) => {
        answeredQuestions.push({ id, answers });
        return true;
      }),
      resolveAgent: (taskId) => (taskId === 'desktop-qa-task' ? { kind: 'sandbox', id: 'agent-qa', name: 'QA' } : undefined),
    },
  });

  bridge.setTaskCreator(async (input) => {
    const id = `local-task-${taskCounter++}`;
    localCalls.push({
      id,
      objective: input.objective,
      ...(input.parentTaskId !== undefined ? { parentTaskId: input.parentTaskId } : {}),
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
    });
    const task = makeTask(id, input.parentTaskId);
    input.onCreated?.(task);
    return task;
  });
  bridge.setReplyReader((taskId) => ({ text: `Reply for ${taskId}` }));

  return { bridge, sent, replies, localCalls, cloudCalls, cancelled, answeredQuestions, notificationTargets };
}

describe('Slack command parsers', () => {
  it('parses /delegate commands', () => {
    expect(parseSlackDelegateCommand('/delegate')).toEqual({ action: 'status' });
    expect(parseSlackDelegateCommand('<@U1> /delegate status')).toEqual({ action: 'status' });
    expect(parseSlackDelegateCommand('/delegate off')).toEqual({ action: 'off' });
    expect(parseSlackDelegateCommand('/delegate local')).toEqual({ action: 'off' });
    expect(parseSlackDelegateCommand('/delegate GCP1')).toEqual({ action: 'set', host: 'GCP1' });
    expect(parseSlackDelegateCommand('/delegate GCP1: run full test suite')).toEqual({
      action: 'set',
      host: 'GCP1',
      prompt: 'run full test suite',
    });
    expect(parseSlackDelegateCommand('please delegate this to someone')).toBeNull();
  });

  it('parses /steer and /queue commands', () => {
    expect(parseSlackSteerCommand('/steer focus on auth tests')).toEqual({ prompt: 'focus on auth tests' });
    expect(parseSlackSteerCommand('/steer')).toEqual({ prompt: '' });
    expect(parseSlackSteerCommand('steer the boat')).toBeNull();

    expect(parseSlackQueueCommand('/queue')).toEqual({ action: 'list' });
    expect(parseSlackQueueCommand('/queue clear')).toEqual({ action: 'clear' });
    expect(parseSlackQueueCommand('/queue also update docs')).toEqual({ action: 'enqueue', prompt: 'also update docs' });
  });

  it('parses /model commands with optional CLI, effort, and inline prompt', () => {
    expect(parseSlackModelCommand('/model')).toEqual({ action: 'list' });
    expect(parseSlackModelCommand('/models')).toEqual({ action: 'list' });
    expect(parseSlackModelCommand('/model auto')).toEqual({ action: 'reset' });
    expect(parseSlackModelCommand('/model opus high')).toEqual({ action: 'set', query: 'opus', effort: 'high' });
    expect(parseSlackModelCommand('/model claude-code/sonnet medium')).toEqual({
      action: 'set',
      cliHint: 'claude-code',
      query: 'sonnet',
      effort: 'medium',
    });
    expect(parseSlackModelCommand('/model opus high: explain this diff')).toEqual({
      action: 'set',
      query: 'opus',
      effort: 'high',
      prompt: 'explain this diff',
    });
  });
});

describe('SlackAgentBridge default queue and /steer behaviour', () => {
  it('queues follow-up messages FIFO while a thread task is running and dispatches them as each turn settles', async () => {
    const { bridge, sent, replies, localCalls } = setupBridge();
    const thread = '1700000100.000100';

    await bridge.handleMessage(slackMsg('first task', thread));
    expect(localCalls).toHaveLength(1);
    expect(localCalls[0]!.objective).toBe('first task');

    // Second and third messages while task 1 is still active should queue, not run concurrently
    await bridge.handleMessage(slackMsg('second task', thread));
    await bridge.handleMessage(slackMsg('third task', thread));
    expect(localCalls).toHaveLength(1);
    expect(bridge.queuedCount(thread)).toBe(2);
    expect(sent.some((m) => m.text.includes('Queued for *Coder* (#1 in queue)'))).toBe(true);
    expect(sent.some((m) => m.text.includes('Queued for *Coder* (#2 in queue)'))).toBe(true);

    // Inspect queue with /queue
    await bridge.handleMessage(slackMsg('/queue', thread));
    expect(sent.at(-1)!.text).toContain('Queued (2)');
    expect(sent.at(-1)!.text).toContain('second task');

    // Settle task 1 -> posts reply and dispatches task 2 chained to task 1
    await bridge.taskSettled({ id: 'local-task-1', state: 'COMPLETED' });
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain('Reply for local-task-1');
    expect(localCalls).toHaveLength(2);
    expect(localCalls[1]!.objective).toBe('second task');
    expect(localCalls[1]!.parentTaskId).toBe('local-task-1');
    expect(bridge.queuedCount(thread)).toBe(1);

    // Settle task 2 -> dispatches task 3 chained to task 2
    await bridge.taskSettled({ id: 'local-task-2', state: 'COMPLETED' });
    expect(localCalls).toHaveLength(3);
    expect(localCalls[2]!.objective).toBe('third task');
    expect(localCalls[2]!.parentTaskId).toBe('local-task-2');
    expect(bridge.queuedCount(thread)).toBe(0);
  });

  it('interrupts active run on /steer and jumps ahead of normal queued messages', async () => {
    const { bridge, sent, localCalls, cancelled } = setupBridge();
    const thread = '1700000200.000100';

    await bridge.handleMessage(slackMsg('long running task', thread));
    await bridge.handleMessage(slackMsg('normal queued follow-up', thread));
    expect(localCalls).toHaveLength(1);
    expect(bridge.queuedCount(thread)).toBe(1);

    // /steer cancels task 1 and runs immediately ahead of the normal queued follow-up
    await bridge.handleMessage(slackMsg('/steer urgent pivot', thread));
    expect(cancelled).toEqual(['local-task-1']);
    expect(localCalls).toHaveLength(2);
    expect(localCalls[1]!.objective).toBe('urgent pivot');
    expect(localCalls[1]!.parentTaskId).toBe('local-task-1');
    // Should not spam "ended with status: cancelled" when steering
    expect(sent.some((m) => m.text.includes('ended with status: cancelled'))).toBe(false);
    expect(bridge.queuedCount(thread)).toBe(1);

    // Once steered task completes, the normal queued follow-up runs next
    await bridge.taskSettled({ id: 'local-task-2', state: 'COMPLETED' });
    expect(localCalls).toHaveLength(3);
    expect(localCalls[2]!.objective).toBe('normal queued follow-up');
    expect(localCalls[2]!.parentTaskId).toBe('local-task-2');
  });

  it('clears queued messages on /queue clear and runs /steer directly when idle', async () => {
    const { bridge, sent, localCalls } = setupBridge();
    const thread = '1700000300.000100';

    await bridge.handleMessage(slackMsg('/steer start right away', thread));
    expect(localCalls).toHaveLength(1);
    expect(localCalls[0]!.objective).toBe('start right away');

    await bridge.handleMessage(slackMsg('queued 1', thread));
    await bridge.handleMessage(slackMsg('queued 2', thread));
    expect(bridge.queuedCount(thread)).toBe(2);

    await bridge.handleMessage(slackMsg('/queue clear', thread));
    expect(bridge.queuedCount(thread)).toBe(0);
    expect(sent.at(-1)!.text).toContain('Cleared 2 queued messages');
  });
});

describe('SlackAgentBridge Cloud /delegate in the same Slack thread', () => {
  it('delegates a Slack thread to a Cloud host, supports queuing and /steer on Cloud, and switches back to local on /delegate off', async () => {
    const { bridge, sent, localCalls, cloudCalls, cancelled } = setupBridge();
    const thread = '1700000400.000100';

    await bridge.handleMessage(slackMsg('/delegate', thread));
    expect(sent.at(-1)!.text).toContain('*Local*');
    expect(sent.at(-1)!.text).toContain('GCP1');

    // Delegate thread to GCP1
    await bridge.handleMessage(slackMsg('/delegate GCP1', thread));
    expect(sent.at(-1)!.text).toContain('Delegated this thread to *Cloud · GCP1*');
    expect(bridge.getThreadBinding(thread)?.cloudHostId).toBe('host-gcp');

    // Send prompt -> runs on Cloud
    await bridge.handleMessage(slackMsg('build release', thread));
    expect(localCalls).toHaveLength(0);
    expect(cloudCalls).toHaveLength(1);
    expect(cloudCalls[0]!.hostId).toBe('host-gcp');
    expect(cloudCalls[0]!.objective).toBe('build release');
    expect(cloudCalls[0]!.sandboxAgentId).toBe('agent-coder');

    // Steer while Cloud task is running -> cancels Cloud task and starts steered task on Cloud
    await bridge.handleMessage(slackMsg('/steer build beta instead', thread));
    expect(cancelled).toEqual(['cloud-task-1']);
    expect(cloudCalls).toHaveLength(2);
    expect(cloudCalls[1]!.hostId).toBe('host-gcp');
    expect(cloudCalls[1]!.objective).toBe('build beta instead');
    expect(cloudCalls[1]!.parentTaskId).toBe('cloud-task-1');

    // Settle Cloud task and switch back to local
    await bridge.taskSettled({ id: 'cloud-task-2', state: 'COMPLETED' });
    await bridge.handleMessage(slackMsg('/delegate off', thread));
    expect(bridge.getThreadBinding(thread)?.cloudHostId).toBeUndefined();

    // Next message runs locally
    await bridge.handleMessage(slackMsg('local follow-up', thread));
    expect(localCalls).toHaveLength(1);
    expect(localCalls[0]!.objective).toBe('local follow-up');
    expect(localCalls[0]!.parentTaskId).toBe('cloud-task-2');
  });

  it('supports inline prompt with /delegate <host>: <prompt>', async () => {
    const { bridge, cloudCalls } = setupBridge();
    const thread = '1700000450.000100';

    await bridge.handleMessage(slackMsg('/delegate AWS-East: run benchmarks', thread));
    expect(cloudCalls).toHaveLength(1);
    expect(cloudCalls[0]!.hostId).toBe('host-aws');
    expect(cloudCalls[0]!.objective).toBe('run benchmarks');
  });
});

describe('SlackAgentBridge per-thread /model selection', () => {
  it('lists models, selects model + effort per agent thread, and isolates selections across threads', async () => {
    const { bridge, sent, localCalls } = setupBridge();
    const threadA = '1700000500.000100';
    const threadB = '1700000600.000100';

    // List models in thread A
    await bridge.handleMessage(slackMsg('/model', threadA));
    expect(sent.at(-1)!.text).toContain('gpt-5.4');
    expect(sent.at(-1)!.text).toContain('opus');

    // Pick opus high in thread A (auto-matches claude-code for Coder)
    await bridge.handleMessage(slackMsg('/model opus high', threadA));
    expect(sent.at(-1)!.text).toContain('`opus`');
    expect(sent.at(-1)!.text).toContain('effort `high`');
    expect(sent.at(-1)!.text).toContain('*claude-code*');

    // Pick gpt-5.4-mini low in thread B
    await bridge.handleMessage(slackMsg('/model gpt-5.4-mini low', threadB));
    expect(sent.at(-1)!.text).toContain('`gpt-5.4-mini`');
    expect(sent.at(-1)!.text).toContain('*codex*');

    // Send prompts in each thread and verify runOptions + CLI
    await bridge.handleMessage(slackMsg('architect this feature', threadA));
    await bridge.handleMessage(slackMsg('quick typo fix', threadB));

    expect(localCalls).toHaveLength(2);
    expect(localCalls[0]!.agentId).toBe('claude-code');
    expect(localCalls[0]!.runOptions).toEqual({
      main: { model: 'opus', effort: 'high' },
      mainAgentId: 'claude-code',
    });
    expect(localCalls[1]!.agentId).toBe('codex');
    expect(localCalls[1]!.runOptions).toEqual({
      main: { model: 'gpt-5.4-mini', effort: 'low' },
      mainAgentId: 'codex',
    });

    // Reset thread A back to auto
    await bridge.taskSettled({ id: 'local-task-1', state: 'COMPLETED' });
    await bridge.handleMessage(slackMsg('/model auto', threadA));
    await bridge.handleMessage(slackMsg('follow-up on auto', threadA));
    expect(localCalls[2]!.agentId).toBe('codex');
    expect(localCalls[2]!.runOptions).toBeUndefined();
  });

  it('rejects unsupported effort levels and clears model override when switching agents in a thread', async () => {
    const { bridge, sent, localCalls } = setupBridge();
    const thread = '1700000700.000100';

    await bridge.handleMessage(slackMsg('/model gpt-5.4-mini max', thread));
    expect(sent.at(-1)!.text).toContain('does not support effort `max`');
    expect(bridge.getThreadBinding(thread)?.model).toBeUndefined();

    // Set valid codex model, run once, then switch to @QA
    await bridge.handleMessage(slackMsg('/model gpt-5.4 high', thread));
    await bridge.handleMessage(slackMsg('initial work', thread));
    await bridge.taskSettled({ id: 'local-task-1', state: 'COMPLETED' });

    await bridge.handleMessage(slackMsg('@QA verify the change', thread));
    expect(localCalls[1]!.agentId).toBe('claude-code');
    expect(localCalls[1]!.runOptions).toBeUndefined();
    expect(bridge.getThreadBinding(thread)?.model).toBeUndefined();
  });

  it('shows all commands, configured Cloud hosts, and examples on /help', async () => {
    const { bridge, sent, localCalls } = setupBridge();
    const thread = '1700000800.000100';

    await bridge.handleMessage(slackMsg('<@U12345> /help', thread));
    expect(localCalls).toHaveLength(0);
    expect(sent).toHaveLength(1);
    const help = sent[0]!.text;
    expect(help).toContain('/help');
    expect(help).toContain('/delegate');
    expect(help).toContain('/model');
    expect(help).toContain('/steer');
    expect(help).toContain('/queue');
    expect(help).toContain('GCP1');
    expect(help).toContain('*Examples:*');
    expect(help).toContain('@Conductor /delegate GCP1: Coder:');
  });
});

describe('SlackAgentBridge replying to agent notifications and questions', () => {
  it('parses single-choice, multi-select, free-text, and multi-question Slack replies', () => {
    const single = [{
      id: 'q1',
      question: 'Which env?',
      options: [
        { id: 'staging', label: 'Staging' },
        { id: 'prod', label: 'Production' },
      ],
    }];
    expect(parseSlackQuestionAnswer('2', single)).toEqual({ q1: ['prod'] });
    expect(parseSlackQuestionAnswer('staging', single)).toEqual({ q1: ['staging'] });
    expect(parseSlackQuestionAnswer('custom-env', single)).toEqual({ q1: ['custom-env'] });

    const multi = [{
      id: 'q1',
      question: 'Which checks?',
      multiSelect: true,
      options: [
        { id: 'lint', label: 'Lint' },
        { id: 'unit', label: 'Unit tests' },
        { id: 'e2e', label: 'E2E' },
      ],
    }];
    expect(parseSlackQuestionAnswer('1, 3', multi)).toEqual({ q1: ['lint', 'e2e'] });

    const twoQs = [
      { id: 'a', question: 'Branch?', options: [{ id: 'main', label: 'Main' }, { id: 'dev', label: 'Dev' }] },
      { id: 'b', question: 'Notes?' },
    ];
    expect(parseSlackQuestionAnswer('1: 2\n2: ship after QA', twoQs)).toEqual({
      a: ['dev'],
      b: ['ship after QA'],
    });
  });

  it('routes replies to registered or lazily-resolved agent notification threads back to the same agent and task', async () => {
    const { bridge, localCalls, notificationTargets } = setupBridge();

    // 1. Registered live via registerNotificationThread (from sandbox agent slack_send)
    const notifThread1 = '1700001000.000100';
    bridge.registerNotificationThread({
      threadTs: notifThread1,
      taskId: 'notif-task-qa-1',
      agentKind: 'sandbox',
      agentId: 'agent-qa',
      agentName: 'QA',
    });
    await bridge.handleMessage(slackMsg('please re-run the failing spec', notifThread1));
    expect(localCalls).toHaveLength(1);
    expect(localCalls[0]!.parentTaskId).toBe('notif-task-qa-1');
    expect(localCalls[0]!.agentId).toBe('claude-code');
    expect(localCalls[0]!.objective).toBe('please re-run the failing spec');

    // 2. Lazily resolved via resolveNotificationThread (e.g. notification posted before restart)
    const notifThread2 = '1700001100.000100';
    notificationTargets.set(notifThread2, {
      taskId: 'notif-task-qa-2',
      agentKind: 'sandbox',
      agentId: 'agent-qa',
      agentName: 'QA',
    });
    await bridge.handleMessage(slackMsg('share the full log', notifThread2));
    expect(localCalls).toHaveLength(2);
    expect(localCalls[1]!.parentTaskId).toBe('notif-task-qa-2');
    expect(localCalls[1]!.agentId).toBe('claude-code');
  });

  it('forwards mid-run agent questions to the active Slack thread and delivers the user reply as the answer', async () => {
    const { bridge, sent, localCalls, answeredQuestions } = setupBridge();
    const thread = '1700001200.000100';

    await bridge.handleMessage(slackMsg('@QA deploy preview', thread));
    expect(localCalls).toHaveLength(1);

    const req: AgentQuestionRequest = {
      id: 'q-req-1',
      taskId: 'local-task-1',
      agent: 'claude-code',
      status: 'pending',
      createdAt: new Date().toISOString(),
      questions: [{
        id: 'env',
        header: 'Target',
        question: 'Which environment should I deploy to?',
        options: [
          { id: 'staging', label: 'Staging', description: 'Safe preview' },
          { id: 'prod', label: 'Production' },
        ],
      }],
    };
    await bridge.questionRequested(req);
    expect(sent.at(-1)!.threadTs).toBe(thread);
    expect(sent.at(-1)!.text).toContain('*QA* has a question');
    expect(sent.at(-1)!.text).toContain('1. *Staging*');

    // User replies "1" in the same thread -> answers the question instead of queuing a new task
    await bridge.handleMessage(slackMsg('1', thread));
    expect(answeredQuestions).toEqual([{ id: 'q-req-1', answers: { env: ['staging'] } }]);
    expect(localCalls).toHaveLength(1);
    expect(bridge.queuedCount(thread)).toBe(0);
    expect(sent.at(-1)!.text).toContain('Answered *QA* (Staging) — resuming');
  });

  it('posts desktop-originated agent questions to Slack and lets the user answer in the created thread', async () => {
    const { bridge, sent, answeredQuestions } = setupBridge();

    const req: AgentQuestionRequest = {
      id: 'q-req-desktop',
      taskId: 'desktop-qa-task',
      agent: 'claude-code',
      status: 'pending',
      createdAt: new Date().toISOString(),
      questions: [{ id: 'confirm', question: 'Should I wipe the test database?' }],
    };
    await bridge.questionRequested(req);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('*QA* has a question');

    const createdThreadTs = '1700009001.000100';
    await bridge.handleMessage(slackMsg('yes, go ahead', createdThreadTs));
    expect(answeredQuestions).toEqual([{ id: 'q-req-desktop', answers: { confirm: ['yes, go ahead'] } }]);
    expect(sent.at(-1)!.text).toContain('Answered *QA* (yes, go ahead) — resuming');
  });
});

describe('SlackAgentBridge loading indicator and response streaming', () => {
  it('adds a loading reaction, streams partial output in-place, and finalizes via updateReply when done', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'slack-stream-'));
    dirs.push(dir);
    const updates: Array<{ ts: string; text: string }> = [];
    const finalUpdates: Array<{ ts: string; body: string; threadTs?: string }> = [];
    const addedReactions: Array<{ ts: string; name: string }> = [];
    const removedReactions: Array<{ ts: string; name: string }> = [];
    let streamedText = '';

    const slack = {
      status: () => ({ configured: true, socketMode: true, listening: true }),
      isOwner: () => true,
      onMessage: () => () => {},
      send: vi.fn(async (_text: string, _taskId?: string, opts?: { threadTs?: string }) => ({
        ts: 'status-msg-1',
        threadTs: opts?.threadTs ?? 'status-msg-1',
        summary: 'Posted',
      })),
      sendReply: vi.fn(async () => ({ ts: 'reply-1', threadTs: 't1', summary: 'Posted' })),
      update: vi.fn(async (ts: string, text: string) => {
        updates.push({ ts, text });
      }),
      updateReply: vi.fn(async (ts: string, body: string, opts?: { threadTs?: string }) => {
        finalUpdates.push({ ts, body, ...(opts?.threadTs !== undefined ? { threadTs: opts.threadTs } : {}) });
        return { ts, threadTs: opts?.threadTs ?? ts, summary: 'Updated' };
      }),
      addReaction: vi.fn(async (ts: string, name: string) => {
        addedReactions.push({ ts, name });
      }),
      removeReaction: vi.fn(async (ts: string, name: string) => {
        removedReactions.push({ ts, name });
      }),
      recent: vi.fn(async () => []),
      repliesInThread: vi.fn(async () => []),
    } as unknown as SlackBot;

    const bridge = new SlackAgentBridge({
      file: join(dir, 'threads.json'),
      slack,
      agents: {
        list: () => [{ id: 'agent-coder', name: 'Coder', description: 'Writes code' }],
        startingCli: () => 'codex',
        bindThread: vi.fn(),
      },
      workspaceId: () => 'ws-1',
      streamThrottleMs: 20,
      loadingHeartbeatMs: 40,
    });
    bridge.setTaskCreator(async (input) => {
      const task = makeTask('stream-task-1', input.parentTaskId);
      input.onCreated?.(task);
      return task;
    });
    bridge.setReplyReader(() => ({ text: streamedText }));

    const msg = slackMsg('write a summary', '1700002000.000100');
    await bridge.handleMessage(msg);

    // Loading reaction added on trigger message
    expect(addedReactions).toEqual([{ ts: msg.id, name: 'hourglass_flowing_sand' }]);

    // Activity update before text arrives
    bridge.taskProgress('stream-task-1', 'tool_call');
    await new Promise((r) => setTimeout(r, 35));
    expect(updates.some((u) => u.ts === 'status-msg-1' && u.text.includes('running tools'))).toBe(true);

    // Stream first chunk of assistant text
    streamedText = 'First paragraph of the answer';
    bridge.taskProgress('stream-task-1', 'progress');
    await new Promise((r) => setTimeout(r, 35));
    expect(updates.some((u) => u.ts === 'status-msg-1' && u.text.includes('First paragraph of the answer ▍'))).toBe(true);

    // Stream second chunk
    streamedText = 'First paragraph of the answer\n\nSecond paragraph!';
    bridge.taskProgress('stream-task-1', 'progress');
    await new Promise((r) => setTimeout(r, 35));
    expect(updates.some((u) => u.ts === 'status-msg-1' && u.text.includes('Second paragraph! ▍'))).toBe(true);

    // Settle -> removes reaction and finalizes in-place via updateReply
    await bridge.taskSettled({ id: 'stream-task-1', state: 'COMPLETED' });
    expect(removedReactions).toEqual([{ ts: msg.id, name: 'hourglass_flowing_sand' }]);
    expect(finalUpdates).toHaveLength(1);
    expect(finalUpdates[0]!.ts).toBe('status-msg-1');
    expect(finalUpdates[0]!.body).toContain('Second paragraph!');
    bridge.stop();
  });
});

describe('Deterministic Markdown-to-Slack table translation', () => {
  it('translates link-heavy tables into scannable Slack bullet rows with clickable links', () => {
    const input = [
      '| Company | Internship link | Location |',
      '|---|---|---|',
      '| Synopsys | [Technical Engineering Intern](https://synopsys.avature.net/careers/JobDetail/19910) | Austin, TX |',
      '| Microsoft | [Software Engineer Intern, CoreAI](https://apply.careers.microsoft.com/careers/job/1970393557114913) | San Francisco, CA · Redmond, WA · New York, NY |',
    ].join('\n');

    const translated = translateTablesForSlack(input);
    expect(translated).not.toContain('|---|---|---|');
    expect(translated).toContain('**Company · Internship link · Location**');
    expect(translated).toContain('- **Synopsys** — [Technical Engineering Intern](https://synopsys.avature.net/careers/JobDetail/19910) · Austin, TX');
    expect(translated).toContain('- **Microsoft** — [Software Engineer Intern, CoreAI](https://apply.careers.microsoft.com/careers/job/1970393557114913) · San Francisco, CA · Redmond, WA · New York, NY');

    const mrkdwn = markdownToSlackMrkdwn(input);
    expect(mrkdwn).toContain('*Company · Internship link · Location*');
    expect(mrkdwn).toContain('• *Synopsys* — <https://synopsys.avature.net/careers/JobDetail/19910|Technical Engineering Intern> · Austin, TX');
  });

  it('translates compact plain-text tables into aligned monospace code blocks and leaves fenced code untouched', () => {
    const input = [
      '| Metric | Value |',
      '| --- | --- |',
      '| Passed | 21 |',
      '| Failed | 0 |',
      '',
      '```markdown',
      '| Keep | Raw |',
      '| --- | --- |',
      '| Inside | Fence |',
      '```',
    ].join('\n');

    const translated = translateTablesForSlack(input);
    expect(translated).toContain('```\nMetric | Value\n-------+------\nPassed | 21\nFailed | 0\n```');
    expect(translated).toContain('```markdown\n| Keep | Raw |\n| --- | --- |\n| Inside | Fence |\n```');
  });

  it('includes column labels for 4+ column structured tables', () => {
    const input = [
      '| Company | Role | Location | Pay |',
      '|---|---|---|---|',
      '| Smartsheet | [SWE Intern](https://example.com/1) | Bellevue, WA | $40/hr |',
    ].join('\n');

    const translated = translateTablesForSlack(input);
    expect(translated).toContain('- **Smartsheet** — Role: [SWE Intern](https://example.com/1) · Location: Bellevue, WA · Pay: $40/hr');
  });
});

describe('Sleep-proof Cloud Slack reply handoff & send-only mode', () => {
  it('skips incoming message handling in sendOnly mode while still streaming attached remote replies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'slack-sendonly-'));
    dirs.push(dir);
    const updates: Array<{ ts: string; text: string }> = [];
    const finalUpdates: Array<{ ts: string; body: string }> = [];

    const slack = {
      status: () => ({ configured: true, sendOnly: true, socketMode: false, listening: false }),
      isOwner: () => true,
      onMessage: () => () => {},
      send: vi.fn(async () => ({ ts: '1.0', threadTs: '1.0', summary: 'ok' })),
      sendReply: vi.fn(async () => ({ ts: '1.0', threadTs: '1.0', summary: 'ok' })),
      update: vi.fn(async (ts: string, text: string) => { updates.push({ ts, text }); }),
      updateReply: vi.fn(async (ts: string, body: string) => {
        finalUpdates.push({ ts, body });
        return { ts, threadTs: 't-1', summary: 'ok' };
      }),
      removeReaction: vi.fn(async () => undefined),
      recent: vi.fn(async () => []),
      repliesInThread: vi.fn(async () => []),
    } as unknown as SlackBot;

    const createTask = vi.fn();
    const bridge = new SlackAgentBridge({
      file: join(dir, 'threads.json'),
      slack,
      agents: { list: () => [{ id: 'a1', name: 'Web researcher', description: '' }], startingCli: () => 'codex', bindThread: vi.fn() },
      workspaceId: () => 'ws-1',
      streamThrottleMs: 10,
      loadingHeartbeatMs: 0,
    });
    bridge.setTaskCreator(createTask);
    let replyText = 'Streaming from Cloud while laptop sleeps';
    bridge.setReplyReader(() => ({ text: replyText }));

    // Incoming Slack message is ignored in sendOnly mode (no duplicate listener!)
    await bridge.handleMessage(slackMsg('hello', '1700003000.000100'));
    expect(createTask).not.toHaveBeenCalled();

    // Attached remote Slack reply streams and finalizes directly from Cloud
    bridge.attachRemoteSlackReply('cloud-task-99', {
      threadTs: '1700003000.000100',
      statusMessageTs: '1700003001.000100',
      triggerMessageTs: '1700003000.000100',
      agentName: 'Web researcher',
    });
    bridge.taskProgress('cloud-task-99', 'progress');
    await new Promise((r) => setTimeout(r, 25));
    expect(updates.some((u) => u.ts === '1700003001.000100' && u.text.includes('Streaming from Cloud while laptop sleeps'))).toBe(true);

    replyText = 'Final Cloud answer';
    await bridge.taskSettled({ id: 'cloud-task-99', state: 'COMPLETED' });
    expect(finalUpdates).toEqual([{ ts: '1700003001.000100', body: '**Web researcher:**\n\nFinal Cloud answer' }]);
    bridge.stop();
  });

  it('hands off slackReply metadata to Cloud host and avoids double-posting on laptop when cloudHandlesSlack is true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'slack-handoff-'));
    dirs.push(dir);
    const sendReply = vi.fn(async () => ({ ts: '1.0', threadTs: '1.0', summary: 'ok' }));
    const updateReply = vi.fn(async () => ({ ts: '1.0', threadTs: '1.0', summary: 'ok' }));
    const cloudInputs: Array<Record<string, unknown>> = [];

    const slack = {
      status: () => ({ configured: true, socketMode: true, listening: true }),
      isOwner: () => true,
      onMessage: () => () => {},
      send: vi.fn(async (_text: string, _taskId?: string, opts?: { threadTs?: string }) => ({
        ts: 'status-ts-1',
        threadTs: opts?.threadTs ?? 'status-ts-1',
        summary: 'ok',
      })),
      sendReply,
      update: vi.fn(async () => undefined),
      updateReply,
      addReaction: vi.fn(async () => undefined),
      removeReaction: vi.fn(async () => undefined),
      recent: vi.fn(async () => []),
      repliesInThread: vi.fn(async () => []),
    } as unknown as SlackBot;

    const bridge = new SlackAgentBridge({
      file: join(dir, 'threads.json'),
      slack,
      agents: { list: () => [{ id: 'a1', name: 'Web researcher', description: '' }], startingCli: () => 'codex', bindThread: vi.fn() },
      workspaceId: () => 'ws-1',
      cloud: {
        listHosts: () => [{ id: 'host-gcp', name: 'GCP1' }],
        hasSlackHandoff: async () => true,
        createDelegatedTask: vi.fn(async (_hostId, input) => {
          cloudInputs.push(input as unknown as Record<string, unknown>);
          return makeTask('delegated-1', input.parentTaskId);
        }),
      },
    });
    bridge.setReplyReader(() => ({ text: 'Should be posted by Cloud, not laptop' }));

    const thread = '1700004000.000100';
    await bridge.handleMessage(slackMsg('/delegate GCP1: find internships', thread));
    expect(cloudInputs).toHaveLength(1);
    expect(cloudInputs[0]!['slackReply']).toEqual({
      threadTs: thread,
      statusMessageTs: 'status-ts-1',
      triggerMessageTs: expect.any(String),
      agentName: 'Web researcher',
    });

    // When the mirrored local task settles on the laptop, laptop does NOT double-post to Slack
    await bridge.taskSettled({ id: 'delegated-1', state: 'COMPLETED' });
    expect(updateReply).not.toHaveBeenCalled();
    expect(sendReply).not.toHaveBeenCalled();
    bridge.stop();
  });
});
