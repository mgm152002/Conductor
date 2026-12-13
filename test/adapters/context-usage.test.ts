import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpAgentAdapter } from '@main/adapters/acp-agent-adapter';
import { agyContextUsage } from '@main/adapters/antigravity-adapter';
import { ClaudeCodeAdapter, claudeContextUsed, claudeContextWindow } from '@main/adapters/claude-code-adapter';
import { ApprovalBridge } from '@main/adapters/approval-bridge';
import { codexContextUsage } from '@main/adapters/codex-app-server-adapter';
import type { CliEnvironment } from '@main/adapters/local-cli-adapter';
import { PricingCatalog } from '@main/usage/pricing';
import type { AdapterStreamEvent } from '@shared/adapter';
import { contextFromData, contextFromEvent, contextPercent, contextSample, knownContextWindow, latestContextUsage } from '@shared/context-usage';

// A stand-in ACP agent that reports context usage, then answers.
const AGENT = String.raw`
let buffer = '';
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's' } });
    else if (message.method === 'session/prompt') {
      send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'usage_update', used: 12000, size: 200000, cost: { amount: 1, currency: 'USD' } } } });
      send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } } });
      send({ id: message.id, result: { stopReason: 'end_turn' } });
    }
  }
});
`;

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fakeEnvironment(): CliEnvironment {
  return {
    pathEntries: ['/fake'], isExecutable: () => true, isPidAlive: () => true,
    spawn: (_executable, args, options) => spawn(process.execPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'], cwd: options?.cwd,
      env: { ...process.env as Record<string, string>, ...(options?.env ?? {}) },
    }) as ChildProcessWithoutNullStreams,
  };
}

describe('context usage from agent CLIs', () => {
  it('turns an ACP usage_update into a context event and ignores its cost', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-acp-ctx-'));
    dirs.push(dir);
    const script = join(dir, 'agent.mjs');
    writeFileSync(script, AGENT);
    const adapter = new AcpAgentAdapter(
      { id: 'opencode', name: 'OpenCode', command: 'fake-acp', capabilities: [{
        id: 'objective.fulfill.opencode', title: 'Work', inputSchema: {}, outputSchema: {},
        streaming: true, cancellable: true, resumable: false, requiredPermissions: [] }] },
      { args: [script], modelKey: 'opencode', loginHint: 'n/a' },
      async () => 'decline', fakeEnvironment(),
    );
    const handle = await adapter.start({ objective: 'hi', rootPath: dir, mode: 'read_only', taskId: 't', stepId: 's' });
    const events: AdapterStreamEvent[] = [];
    for await (const event of adapter.stream(handle)) events.push(event);
    expect((await adapter.await(handle)).status).toBe('succeeded');
    const contexts = events.filter((e) => e.kind === 'log').map((e) => contextFromData(e.data)).filter((c) => c !== undefined);
    expect(contexts).toEqual([{ usedTokens: 12000, windowTokens: 200000 }]);
    expect(JSON.stringify(events)).not.toContain('"cost"');
  }, 20_000);

  it('emits Claude context usage per main-thread request, ignores subagent events, and pairs the last one with the window from the result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-claude-ctx-'));
    dirs.push(dir);
    const script = join(dir, 'claude.mjs');
    writeFileSync(script, String.raw`
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n');
out({ type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 1000, output_tokens: 20 }, content: [{ type: 'text', text: 'Step one.' }] } });
out({ type: 'assistant', parent_tool_use_id: 'toolu_subagent_1', message: { usage: { input_tokens: 10, cache_read_input_tokens: 200, output_tokens: 15 }, content: [{ type: 'text', text: 'Subagent work.' }] } });
out({ type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 1000, output_tokens: 20 }, content: [{ type: 'text', text: ' Same request.' }] } });
out({ type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 3000, output_tokens: 40 }, content: [{ type: 'text', text: ' Done.' }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', usage: { input_tokens: 15, cache_read_input_tokens: 5000, output_tokens: 80 },
  modelUsage: { 'claude-test': { inputTokens: 15, outputTokens: 80, contextWindow: 200000 } } });
`);
    const bridge = new ApprovalBridge();
    const adapter = new ClaudeCodeAdapter(
      { id: 'claude-code', name: 'Claude Code', command: 'fake-claude', capabilities: [{
        id: 'code.agent.run', title: 'Work', inputSchema: {}, outputSchema: {},
        streaming: true, cancellable: true, resumable: false, requiredPermissions: [] }] },
      async () => 'accept',
      { ...fakeEnvironment(), spawn: (_e, _a, options) => spawn(process.execPath, [script], {
        stdio: ['pipe', 'pipe', 'pipe'], cwd: options?.cwd, env: { ...process.env as Record<string, string>, ...(options?.env ?? {}) },
      }) as ChildProcessWithoutNullStreams },
      undefined,
      bridge,
    );
    try {
      const handle = await adapter.start({ objective: 'go', rootPath: dir, mode: 'trusted_automation', taskId: 't', stepId: 's' });
      const events: AdapterStreamEvent[] = [];
      for await (const event of adapter.stream(handle)) events.push(event);
      expect((await adapter.await(handle)).status).toBe('succeeded');
      const contexts = events.filter((e) => e.kind === 'log').map((e) => contextFromData(e.data)).filter((c) => c !== undefined);
      expect(contexts).toEqual([{ usedTokens: 1025 }, { usedTokens: 3045 }, { usedTokens: 3045, windowTokens: 200000 }]);
    } finally { bridge.close(); }
  }, 20_000);

  it('reads Claude per-request usage and the model context window', () => {
    expect(claudeContextUsed({ usage: { input_tokens: 10, cache_creation_input_tokens: 500, cache_read_input_tokens: 20_000, output_tokens: 90 } })).toBe(20_600);
    expect(claudeContextUsed({ content: [] })).toBeUndefined();
    expect(claudeContextWindow({ modelUsage: {
      'claude-haiku': { inputTokens: 100, outputTokens: 10, contextWindow: 100_000 },
      'claude-sonnet': { inputTokens: 9000, outputTokens: 900, cacheReadInputTokens: 50_000, contextWindow: 200_000 },
    } })).toBe(200_000);
    expect(claudeContextWindow({})).toBeUndefined();
  });

  it('reads Codex token counts in the app-server and core event shapes', () => {
    expect(codexContextUsage({ tokenUsage: { total: { totalTokens: 900_000 }, last: { totalTokens: 41_000 }, modelContextWindow: 272_000 } }))
      .toEqual({ usedTokens: 41_000, windowTokens: 272_000 });
    expect(codexContextUsage({ tokenUsage: { last: { totalTokens: 41_000 }, modelContextWindow: null } })).toEqual({ usedTokens: 41_000 });
    expect(codexContextUsage({ msg: { type: 'token_count', info: { last_token_usage: { total_tokens: 7 }, model_context_window: 100 } } }))
      .toEqual({ usedTokens: 7, windowTokens: 100 });
    expect(codexContextUsage({ msg: { type: 'token_count', info: null } })).toBeUndefined();
  });

  it('extracts Antigravity context usage only from explicit context-occupancy fields', () => {
    expect(agyContextUsage({ context_tokens: 16_200 }, 'gemini-3-pro'))
      .toEqual({ usedTokens: 16_200, windowTokens: 1_000_000 });
    expect(agyContextUsage({ context_used: 5_500, context_window: 500_000 }, 'gemini-3-pro'))
      .toEqual({ usedTokens: 5_500, windowTokens: 500_000 });
    // Cumulative/per-step turn spend must not be reported as context-window occupancy.
    expect(agyContextUsage({ input_tokens: 15_000, output_tokens: 1_200, total_tokens: 16_200 }, 'gemini-3-pro'))
      .toBeUndefined();
    expect(agyContextUsage({ context_tokens: 0 }, 'gemini-3-pro')).toBeUndefined();
    expect(agyContextUsage(null, 'gemini-3-pro')).toBeUndefined();
  });

  it('does not treat cumulative reply.usage.totalTokens as context usage for ACP agents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-acp-fallback-ctx-'));
    dirs.push(dir);
    const script = join(dir, 'agent.mjs');
    writeFileSync(script, String.raw`
let buffer = '';
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    else if (message.method === 'session/new') send({ id: message.id, result: { sessionId: 's', models: { currentModelId: 'claude-sonnet-4-5', availableModels: [] } } });
    else if (message.method === 'session/prompt') {
      send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } } });
      send({ id: message.id, result: { stopReason: 'end_turn', usage: { inputTokens: 8000, outputTokens: 500, totalTokens: 8500 } } });
    }
  }
});
`);
    const adapter = new AcpAgentAdapter(
      { id: 'kiro', name: 'Kiro', command: 'fake-acp', capabilities: [{
        id: 'objective.fulfill.kiro', title: 'Work', inputSchema: {}, outputSchema: {},
        streaming: true, cancellable: true, resumable: false, requiredPermissions: [] }] },
      { args: [script], modelKey: 'kiro', loginHint: 'n/a' },
      async () => 'decline', fakeEnvironment(),
    );
    const handle = await adapter.start({ objective: 'hi', rootPath: dir, mode: 'read_only', taskId: 't', stepId: 's' });
    const events: AdapterStreamEvent[] = [];
    for await (const event of adapter.stream(handle)) events.push(event);
    expect((await adapter.await(handle)).status).toBe('succeeded');
    const contexts = events.filter((e) => e.kind === 'log').map((e) => contextFromData(e.data)).filter((c) => c !== undefined);
    expect(contexts).toEqual([]);
  }, 20_000);
});

describe('normalized context usage', () => {
  it('validates samples and computes the percentage only with a known window', () => {
    expect(contextSample(-1)).toBeUndefined();
    expect(contextSample('5')).toBeUndefined();
    expect(contextSample(5, 0)).toEqual({ usedTokens: 5 });
    expect(contextPercent({ usedTokens: 50, windowTokens: 200 })).toBe(25);
    expect(contextPercent({ usedTokens: 500, windowTokens: 200 })).toBe(100);
    expect(contextPercent({ usedTokens: 50 })).toBeUndefined();
  });

  it('prefers the newest live event and keeps an earlier window size', () => {
    const event = (data: unknown, at: string) => ({ kind: 'stream' as const, createdAt: at, payload: { kind: 'log', data, at } });
    expect(contextFromEvent(event({ message: 'x' }, 'a'))).toBeUndefined();
    const usage = latestContextUsage({
      context: { usedTokens: 10, windowTokens: 1000, adapterId: 'codex', at: 'a' },
      events: [event({ context: { usedTokens: 300 } }, 'b'), { kind: 'log', createdAt: 'c', payload: {} }],
    });
    expect(usage).toEqual({ usedTokens: 300, windowTokens: 1000, adapterId: 'codex', at: 'b' });
    expect(latestContextUsage({ events: [] })).toBeUndefined();
  });

  it('resolves model context windows from models.dev and built-in fallbacks', () => {
    const catalog = PricingCatalog.fromModelsDev({
      google: { models: { 'gemini-3-pro': { cost: { input: 2, output: 12 }, limit: { context: 1_048_576 } } } },
      anthropic: { models: { 'claude-sonnet-4-5-20250929': { cost: { input: 3, output: 15 }, limit: { context: 200_000 } } } },
    });
    expect(catalog?.contextWindowFor('gemini-3-pro', 'antigravity')).toBe(1_048_576);
    expect(catalog?.contextWindowFor('claude-sonnet-4-5', 'claude-code')).toBe(200_000);
    expect(knownContextWindow('gemini-4-neon', 'antigravity')).toBe(1_000_000);
    expect(knownContextWindow('claude-opus-4', 'claude-code')).toBe(200_000);
    expect(knownContextWindow(undefined, 'antigravity')).toBe(1_000_000);
  });
});
