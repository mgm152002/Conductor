import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalBridge } from '@main/adapters/approval-bridge';
import { ClaudeCodeAdapter, claudeStreamingLaunch, claudeUserMessage } from '@main/adapters/claude-code-adapter';
import { CodexAppServerAdapter } from '@main/adapters/codex-app-server-adapter';
import type { CliEnvironment } from '@main/adapters/local-cli-adapter';
import { responseText } from '@main/adapters/objective-cli-adapter';
import type { AdapterStreamEvent } from '@shared/adapter';

// Mid-turn steering at the adapter level: Codex app-server `turn/steer` and
// Claude Code stream-json stdin, each against a stand-in CLI.

const capability = {
  id: 'objective.fulfill', title: 'Do the work',
  inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
  streaming: true, cancellable: true, resumable: false, requiredPermissions: [],
};

const dirs: string[] = [];
const bridges: ApprovalBridge[] = [];
afterEach(() => {
  for (const bridge of bridges.splice(0)) bridge.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

// Claude Code in `-p --input-format stream-json --replay-user-messages`
// mode: each stdin message is replayed, answered, and ends with a result; the
// process exits once stdin ends and every message is handled.
const CLAUDE = String.raw`
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n');
const argv = process.argv.slice(2);
out({ type: 'system', subtype: 'init', args: argv });
const queue = [];
let busy = false;
let ended = false;
const next = () => {
  if (busy) return;
  const message = queue.shift();
  if (message === undefined) { if (ended) process.exit(0); return; }
  busy = true;
  out(message);
  const text = message.message.content[0].text;
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reply to: ' + text.slice(0, 40) }] } });
  setTimeout(() => { out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }); busy = false; next(); }, 120);
};
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) { queue.push(JSON.parse(buffer.slice(0, at))); buffer = buffer.slice(at + 1); }
  next();
});
process.stdin.on('end', () => { ended = true; next(); });
`;

function claudeEnvironment(script: string, seen: { args?: readonly string[] }): CliEnvironment {
  return {
    pathEntries: ['/fake'], isExecutable: () => true, isPidAlive: () => true,
    spawn: (_executable, args, options) => {
      seen.args = args;
      return spawn(process.execPath, [script, ...args], {
        stdio: ['pipe', 'pipe', 'pipe'], cwd: options?.cwd,
        env: { ...process.env as Record<string, string>, ...(options?.env ?? {}) },
      }) as ChildProcessWithoutNullStreams;
    },
  };
}

function claudeAdapter(dir: string, seen: { args?: readonly string[] }): ClaudeCodeAdapter {
  const script = join(dir, 'claude.mjs');
  writeFileSync(script, CLAUDE);
  const bridge = new ApprovalBridge();
  bridges.push(bridge);
  return new ClaudeCodeAdapter({ id: 'claude-code', name: 'Claude Code', command: 'fake-claude', capabilities: [capability] },
    async () => 'accept', claudeEnvironment(script, seen), undefined, bridge);
}

/** Claude's assistant text blocks arrive as stdout. */
const claudeText = (events: AdapterStreamEvent[]): string[] => events.filter((e) => e.kind === 'stdout').map((e) => String(e.data));
const replies = (events: AdapterStreamEvent[]): string[] => events
  .filter((e) => e.kind === 'log' && (e.data as { kind?: string }).kind === 'reply')
  .map((e) => String((e.data as { message?: string }).message));

describe('Claude Code streaming input', () => {
  it('launches with stream-json input and wraps the prompt as a user message', () => {
    const launch = claudeStreamingLaunch({ args: ['-p'], cwd: '/w', stdin: 'Do it' });
    expect(launch.args).toEqual(['-p', '--input-format', 'stream-json', '--replay-user-messages']);
    expect(launch.keepStdinOpen).toBe(true);
    expect(JSON.parse(launch.stdin!)).toEqual({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Do it' }] } });
    expect(claudeUserMessage('x').endsWith('\n')).toBe(true);
    // A launch without a prompt on stdin is left alone.
    expect(claudeStreamingLaunch({ args: ['-p'], cwd: '/w' })).toEqual({ args: ['-p'], cwd: '/w' });
  });

  it('closes stdin after the turn when nothing was steered, so the run ends', async () => {
    const seen: { args?: readonly string[] } = {};
    const dir = tempDir('conductor-claude-steer-');
    const adapter = claudeAdapter(dir, seen);
    const handle = await adapter.start({ objective: 'Plain run', rootPath: dir, mode: 'trusted_automation', taskId: 't', stepId: 's' });
    const events: AdapterStreamEvent[] = [];
    for await (const event of adapter.stream(handle)) events.push(event);
    expect((await adapter.await(handle)).status).toBe('succeeded');
    expect(seen.args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--replay-user-messages']));
    expect(claudeText(events)).toEqual([expect.stringContaining('Reply to:')]);
    expect(adapter.canSteerInPlace(handle)).toBe(false);
    expect(await adapter.steerInPlace(handle, 'too late')).toBe(false);
  }, 20_000);

  it('writes a steer into the running session and keeps stdin open until Claude takes it', async () => {
    const dir = tempDir('conductor-claude-steer-');
    const adapter = claudeAdapter(dir, {});
    const handle = await adapter.start({ objective: 'Long run', rootPath: dir, mode: 'trusted_automation', taskId: 't', stepId: 's' });
    const events: AdapterStreamEvent[] = [];
    let steered: boolean | undefined;
    for await (const event of adapter.stream(handle)) {
      events.push(event);
      if (steered === undefined && claudeText(events).length === 1) {
        expect(adapter.canSteerInPlace(handle)).toBe(true);
        steered = await adapter.steerInPlace(handle, 'Change course: use the new API');
      }
    }
    expect(steered).toBe(true);
    expect((await adapter.await(handle)).status).toBe('succeeded');
    // The first turn's result arrived before Claude replayed the steer; stdin
    // stayed open, so the steer got its own answer before the process ended.
    expect(claudeText(events)).toHaveLength(2);
    expect(claudeText(events).at(-1)).toBe('Reply to: Change course: use the new API');
  }, 20_000);
});

// Codex app-server: answers the handshake, starts one turn, and finishes it
// with the steered text when `turn/steer` names the active turn.
const CODEX = String.raw`
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) { handle(JSON.parse(buffer.slice(0, at))); buffer = buffer.slice(at + 1); }
});
function handle(m) {
  switch (m.method) {
    case 'initialize': send({ id: m.id, result: {} }); break;
    case 'account/rateLimits/read': send({ id: m.id, error: { message: 'not here' } }); break;
    case 'thread/start': send({ id: m.id, result: { thread: { id: 'thread-1' }, model: 'gpt-test' } }); break;
    case 'turn/start':
      send({ id: m.id, result: { turn: { id: 'turn-1' } } });
      send({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'Working' } });
      break;
    case 'turn/steer': {
      if (m.params.expectedTurnId !== 'turn-1' || m.params.threadId !== 'thread-1') { send({ id: m.id, error: { message: 'no active turn' } }); break; }
      send({ id: m.id, result: { turnId: 'turn-1' } });
      const text = m.params.input[0].text;
      send({ method: 'item/completed', params: { item: { id: 'm2', type: 'agentMessage', text: 'Steered: ' + text } } });
      send({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } });
      break;
    }
    case 'turn/interrupt': send({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'interrupted' } } }); break;
    default: if (m.id !== undefined) send({ id: m.id, result: {} });
  }
}
`;

describe('Codex app-server turn/steer', () => {
  it('steers the active turn instead of interrupting it', async () => {
    const dir = tempDir('conductor-codex-steer-');
    const script = join(dir, 'app-server.mjs');
    writeFileSync(script, CODEX);
    const binary = join(dir, 'codex');
    writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(binary, 0o755);
    const adapter = new CodexAppServerAdapter({ id: 'codex', name: 'Codex', command: binary, capabilities: [capability] }, async () => 'decline');
    const handle = await adapter.start({ objective: 'Refactor', rootPath: dir, mode: 'read_only', models: { codex: 'gpt-test' } });
    const events: AdapterStreamEvent[] = [];
    let steered: boolean | undefined;
    for await (const event of adapter.stream(handle)) {
      events.push(event);
      if (steered === undefined && replies(events).length > 0) {
        expect(adapter.canSteerInPlace(handle)).toBe(true);
        steered = await adapter.steerInPlace(handle, 'Keep the API');
      }
    }
    expect(steered).toBe(true);
    expect((await adapter.await(handle)).status).toBe('succeeded');
    const stdout = events.filter((e) => e.kind === 'stdout').map((e) => responseText(String(e.data))).join('\n');
    expect(stdout).toContain('Steered: Keep the API');
    expect(adapter.canSteerInPlace(handle)).toBe(false);
    expect(await adapter.steerInPlace(handle, 'after the end')).toBe(false);
  }, 20_000);
});
