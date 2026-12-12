import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalBridge } from '@main/adapters/approval-bridge';
import { ClaudeCodeAdapter } from '@main/adapters/claude-code-adapter';
import type { CliEnvironment } from '@main/adapters/local-cli-adapter';
import { quotaFromEvent } from '@main/usage/quota';
import type { AdapterStreamEvent } from '@shared/adapter';

const capability = {
  id: 'code.agent.run', title: 'Do the work',
  inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
  streaming: true, cancellable: true, resumable: false, requiredPermissions: [],
};

// `--output-format stream-json --verbose` prints one event per line: thinking,
// tool use/results as they happen, assistant text, then the result envelope.
const AGENT = String.raw`
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n');
out({ type: 'system', subtype: 'init' });
out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.3, resetsAt: Math.floor(Date.now() / 1000) + 3600 } });
out({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Inspecting the workspace.' }] } });
out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'npm test' } }] } });
out({ type: 'assistant', message: { content: [{ type: 'text', text: 'All done.' }] } });
out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', is_error: false, content: [{ type: 'text', text: '3 passed' }] }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'All done.',
  usage: { input_tokens: 30, cache_creation_input_tokens: 10, cache_read_input_tokens: 60, output_tokens: 12 },
  modelUsage: { 'claude-test-model': {} } });
`;

const dirs: string[] = [];
const bridges: ApprovalBridge[] = [];
afterEach(() => {
  for (const bridge of bridges.splice(0)) bridge.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeEnvironment(script: string): CliEnvironment {
  return {
    pathEntries: ['/fake'],
    isExecutable: () => true,
    isPidAlive: () => true,
    spawn: (_executable, _args, options) => spawn(process.execPath, [script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: options?.cwd,
      env: { ...process.env as Record<string, string>, ...(options?.env ?? {}) },
    }) as ChildProcessWithoutNullStreams,
  };
}

describe('Claude Code stream-json activity', () => {
  it('streams thinking, tool activity and the reply without duplicating the final result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-claude-stream-'));
    dirs.push(dir);
    const script = join(dir, 'claude.mjs');
    writeFileSync(script, AGENT);
    const bridge = new ApprovalBridge();
    bridges.push(bridge);
    const adapter = new ClaudeCodeAdapter(
      { id: 'claude-code', name: 'Claude Code', command: 'fake-claude', capabilities: [capability] },
      async () => 'accept',
      fakeEnvironment(script),
      undefined,
      bridge,
    );

    const handle = await adapter.start({ objective: 'Run the tests', rootPath: dir, mode: 'trusted_automation', taskId: 't', stepId: 's' });
    const events: AdapterStreamEvent[] = [];
    for await (const event of adapter.stream(handle)) events.push(event);
    expect((await adapter.await(handle)).status).toBe('succeeded');

    const logs = events.filter((event) => event.kind === 'log').map((event) => event.data as {
      message?: string; kind?: string; detail?: string; key?: string; status?: string; source?: string;
    });
    expect(logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: 'Inspecting the workspace.', kind: 'reasoning', source: 'Claude Code' }),
      expect.objectContaining({ message: 'Run npm test', kind: 'execute', detail: 'npm test', key: 'tool-1', status: 'running', source: 'Claude Code' }),
      expect.objectContaining({ key: 'tool-1', detail: 'npm test\n\n3 passed', status: 'completed', source: 'Claude Code' }),
    ]));
    // The CLI's rate-limit event becomes a quota window for the Usage view.
    const quota = events.map((event) => quotaFromEvent(event)).find((q) => q !== undefined);
    expect(quota?.windows[0]).toMatchObject({ kind: 'session', usedPercent: 30 });
    const stdout = events.filter((event) => event.kind === 'stdout').map((event) => String(event.data));
    expect(stdout).toEqual(['All done.']);
  });

  it('streams partial text_delta and thinking_delta events incrementally via --include-partial-messages', async () => {
    const partialAgent = String.raw`
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n');
out({ type: 'system', subtype: 'init' });
out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Checking ' } } });
out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'files.' } } });
out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } });
out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } } });
setTimeout(() => {
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'world!' } } });
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } });
  out({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Checking files.' }, { type: 'text', text: 'Hello world!' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Hello world!' });
}, 70);
`;
    const dir = mkdtempSync(join(tmpdir(), 'conductor-claude-partial-'));
    dirs.push(dir);
    const script = join(dir, 'claude.mjs');
    writeFileSync(script, partialAgent);
    const bridge = new ApprovalBridge();
    bridges.push(bridge);
    let spawnedArgs: readonly string[] = [];
    const env = fakeEnvironment(script);
    const wrappedEnv: CliEnvironment = {
      ...env,
      spawn: (executable, args, options) => {
        spawnedArgs = args;
        return env.spawn(executable, args, options);
      },
    };
    const adapter = new ClaudeCodeAdapter(
      { id: 'claude-code', name: 'Claude Code', command: 'fake-claude', capabilities: [capability] },
      async () => 'accept',
      wrappedEnv,
      undefined,
      bridge,
    );

    const handle = await adapter.start({ objective: 'Say hello', rootPath: dir, mode: 'trusted_automation', taskId: 't', stepId: 's' });
    const events: AdapterStreamEvent[] = [];
    for await (const event of adapter.stream(handle)) events.push(event);
    expect((await adapter.await(handle)).status).toBe('succeeded');

    expect(spawnedArgs).toContain('--include-partial-messages');
    const replySnapshots = events
      .filter((e) => e.kind === 'log' && (e.data as { kind?: string })?.kind === 'reply')
      .map((e) => (e.data as { message?: string }).message);
    expect(replySnapshots.length).toBeGreaterThanOrEqual(2);
    expect(replySnapshots[0]).toBe('Hello ');
    expect(replySnapshots.at(-1)).toBe('Hello world!');
    const stdout = events.filter((e) => e.kind === 'stdout').map((e) => String(e.data));
    expect(stdout).toEqual(['Hello world!']);
  });
});

// Recorded shape of `claude -p` with a background Bash task: it ends one turn,
// keeps running until the task completes, then takes another turn itself.
const BACKGROUND_AGENT = String.raw`
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n');
out({ type: 'system', subtype: 'init' });
out({ type: 'system', subtype: 'task_started', task_id: 'b1', is_backgrounded: true, task_type: 'local_bash', description: 'Run the council' });
out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Started the council; waiting.' }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'Started the council; waiting.' });
setTimeout(() => {
  out({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'completed' } });
  out({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'SCORES: 98/100' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'SCORES: 98/100' });
}, 50);
`;

describe('Claude Code background tasks', () => {
  it('shows the background job and keeps the run going until Claude reports its result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-claude-bg-'));
    dirs.push(dir);
    const script = join(dir, 'claude.mjs');
    writeFileSync(script, BACKGROUND_AGENT);
    const bridge = new ApprovalBridge();
    bridges.push(bridge);
    const adapter = new ClaudeCodeAdapter(
      { id: 'claude-code', name: 'Claude Code', command: 'fake-claude', capabilities: [capability] },
      async () => 'accept', fakeEnvironment(script), undefined, bridge,
    );
    const handle = await adapter.start({ objective: 'Grade', rootPath: dir, mode: 'trusted_automation', taskId: 't', stepId: 's' });
    const events: AdapterStreamEvent[] = [];
    for await (const event of adapter.stream(handle)) events.push(event);
    expect((await adapter.await(handle)).status).toBe('succeeded');
    const logs = events.filter((e) => e.kind === 'log').map((e) => e.data as { message?: string; key?: string; status?: string });
    expect(logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: 'Background job: Run the council', key: 'background:b1', status: 'running' }),
      expect.objectContaining({ key: 'background:b1', status: 'completed' }),
    ]));
    expect(JSON.stringify(events)).toContain('SCORES: 98/100');
  });
});
