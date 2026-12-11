import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SlackAgentBridge,
  parseSlackWorkflowCommand,
  type SlackWorkflowEntry,
} from '../../../src/main/sandbox/slack-agent-bridge';
import type { SlackBot } from '../../../src/main/sandbox/slack-bot';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('parseSlackWorkflowCommand', () => {
  it('parses list and trigger commands with optional custom input', () => {
    expect(parseSlackWorkflowCommand('workflows')).toEqual({ action: 'list' });
    expect(parseSlackWorkflowCommand('flows')).toEqual({ action: 'list' });
    expect(parseSlackWorkflowCommand('list workflows')).toEqual({ action: 'list' });
    expect(parseSlackWorkflowCommand('list flows')).toEqual({ action: 'list' });
    expect(parseSlackWorkflowCommand('<@U12345> run Daily Release')).toEqual({ action: 'run', name: 'Daily Release' });
    expect(parseSlackWorkflowCommand('flow Daily Release: check PR #42')).toEqual({
      action: 'run',
      name: 'Daily Release',
      input: 'check PR #42',
      preferredKind: 'flow',
    });
    expect(parseSlackWorkflowCommand('/workflow CI Audit: focus on auth')).toEqual({
      action: 'run',
      name: 'CI Audit',
      input: 'focus on auth',
      preferredKind: 'workflow',
    });
    expect(parseSlackWorkflowCommand('hello how are you')).toBeNull();
  });
});

describe('SlackAgentBridge workflow triggering', () => {
  function setupBridge(entries: SlackWorkflowEntry[], trigger = vi.fn().mockResolvedValue({ runId: 'run-12345678', status: 'running' })) {
    const dir = mkdtempSync(join(tmpdir(), 'slack-wf-'));
    dirs.push(dir);
    const sent: Array<{ text: string; threadTs?: string }> = [];
    const slack = {
      status: () => ({ configured: true, socketMode: true, listening: true }),
      isOwner: () => true,
      onMessage: () => () => {},
      send: vi.fn(async (text: string, _blocks?: unknown, opts?: { threadTs?: string }) => {
        sent.push({ text, ...(opts?.threadTs !== undefined ? { threadTs: opts.threadTs } : {}) });
        return { ts: '1.0' };
      }),
      sendReply: vi.fn(async () => ({ ts: '1.0' })),
      recent: vi.fn(async () => []),
      repliesInThread: vi.fn(async () => []),
    } as unknown as SlackBot;

    const bridge = new SlackAgentBridge({
      file: join(dir, 'threads.json'),
      slack,
      agents: {
        list: () => [{ id: 'a1', name: 'Sandbox Tester', description: 'Diagnostic agent' }],
        startingCli: () => 'codex',
        bindThread: () => {},
      },
      workspaceId: () => 'ws-1',
      workflows: {
        list: () => entries,
        trigger,
      },
    });
    return { bridge, sent, trigger };
  }

  it('lists available flows and workflows on "workflows"', async () => {
    const { bridge, sent } = setupBridge([
      { id: 'f1', name: 'Daily Release', kind: 'flow', description: 'Run QA & release notes' },
      { id: 'w1', name: 'Nightly Audit', kind: 'workflow' },
    ]);
    await bridge.handleMessage({ id: '1700000001.000100', threadId: '1700000001.000100', channelId: 'C1', userId: 'U1', botId: '', text: 'workflows', at: new Date().toISOString() });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('Daily Release');
    expect(sent[0]!.text).toContain('Nightly Audit');
  });

  it('triggers a matching flow with custom input and reports Cloud host when delegated', async () => {
    const trigger = vi.fn().mockResolvedValue({ runId: 'abcdef123456', status: 'running', host: 'GCP1' });
    const { bridge, sent } = setupBridge([
      { id: 'f1', name: 'Daily Release', kind: 'flow' },
    ], trigger);
    await bridge.handleMessage({ id: '1700000002.000100', threadId: '1700000002.000100', channelId: 'C1', userId: 'U1', botId: '', text: 'run Daily Release: include changelog', at: new Date().toISOString() });
    expect(trigger).toHaveBeenCalledWith({ id: 'f1', name: 'Daily Release', kind: 'flow' }, 'include changelog');
    expect(sent[0]!.text).toContain('Started flow *Daily Release* on *Cloud · GCP1*');
  });

  it('replies with available names when no flow or workflow matches', async () => {
    const { bridge, sent, trigger } = setupBridge([
      { id: 'f1', name: 'Daily Release', kind: 'flow' },
    ]);
    await bridge.handleMessage({ id: '1700000003.000100', threadId: '1700000003.000100', channelId: 'C1', userId: 'U1', botId: '', text: 'run Unknown Flow', at: new Date().toISOString() });
    expect(trigger).not.toHaveBeenCalled();
    expect(sent[0]!.text).toContain('No flow or workflow matched *Unknown Flow*');
    expect(sent[0]!.text).toContain('Daily Release');
  });

  it('lists agents, CLIs, and workflows on "list agents"', async () => {
    const { bridge, sent } = setupBridge([
      { id: 'f1', name: 'Daily Release', kind: 'flow' },
    ]);
    await bridge.handleMessage({ id: '1700000004.000100', threadId: '1700000004.000100', channelId: 'C1', userId: 'U1', botId: '', text: '<@U12345> list agents', at: new Date().toISOString() });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('Sandbox Tester');
    expect(sent[0]!.text).toContain('Daily Release');
  });
});
