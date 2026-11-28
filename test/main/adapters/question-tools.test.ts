import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeCodeAdapter } from '@main/adapters/claude-code-adapter';
import { AntigravityAdapter } from '@main/adapters/antigravity-adapter';
import { NO_ANSWER_TEXT, answerText, askThroughTool, parseToolQuestions } from '@main/adapters/question-tools';
import type { AgentQuestionPrompt, QuestionAsker } from '@main/adapters/tool-gate';

type Json = Record<string, unknown>;
type Handlers = { permissionPrompt?: (args: Json, signal: AbortSignal) => Promise<Json>; hook?: (payload: Json, signal: AbortSignal) => Promise<Json> };

// Claude Code (AskUserQuestion) and Antigravity (ask_question) ask the user
// through a tool call their print modes cannot answer. Conductor catches it
// at its gate, asks in the thread's question panel, and returns the answer
// as the tool result.

const claudeInput = {
  questions: [
    { question: 'Which language?', header: 'Language', multiSelect: false, options: [{ label: 'TypeScript', description: 'Typed JS' }, { label: 'Python' }] },
    { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'Tests' }, { label: 'CI' }] },
  ],
};

function fakeBridge(): { bridge: never; handlers: () => Handlers } {
  let captured: Handlers = {};
  const bridge = { open: async (handlers: Handlers) => { captured = handlers; return { baseUrl: 'http://127.0.0.1:9', dispose: () => {} }; } };
  return { bridge: bridge as never, handlers: () => captured };
}

function fakeLive(data: Json, gate: Json = {}): { live: never; logs: Json[]; cleanup: (() => void)[] } {
  const logs: Json[] = [];
  const cleanup: (() => void)[] = [];
  return { live: { data, gate, handle: { sessionId: 's1' }, events: { push: (_kind: string, payload: Json) => { logs.push(payload); } }, cleanup } as never, logs, cleanup };
}

const prepare = (adapter: object, live: never): Promise<{ args: string[] }> =>
  (adapter as { prepare(live: never): Promise<{ args: string[] }> }).prepare(live);

describe('parseToolQuestions', () => {
  it("reads Claude Code's AskUserQuestion input", () => {
    expect(parseToolQuestions(claudeInput)).toEqual([
      { id: 'q1', question: 'Which language?', header: 'Language', options: [{ id: 'TypeScript#0', label: 'TypeScript', description: 'Typed JS' }, { id: 'Python#1', label: 'Python' }] },
      { id: 'q2', question: 'Which extras?', header: 'Extras', options: [{ id: 'Tests#0', label: 'Tests' }, { id: 'CI#1', label: 'CI' }], multiSelect: true },
    ]);
  });

  it('accepts PascalCase keys, string options, and a single top-level question', () => {
    expect(parseToolQuestions({ Questions: [{ Question: 'Red or blue?', Options: ['Red', 'Blue'], IsMultiSelect: true }] }))
      .toEqual([{ id: 'q1', question: 'Red or blue?', options: [{ id: 'Red#0', label: 'Red' }, { id: 'Blue#1', label: 'Blue' }], multiSelect: true }]);
    expect(parseToolQuestions({ question: 'Your name?' })).toEqual([{ id: 'q1', question: 'Your name?' }]);
    expect(parseToolQuestions({ toolSummary: 'nothing' })).toEqual([]);
  });

  it('writes the answer as text the agent reads, by label', () => {
    const questions = parseToolQuestions(claudeInput);
    const text = answerText(questions, { q1: ['TypeScript'], q2: ['Tests', 'CI'] });
    expect(text).toContain('not a refusal');
    expect(text).toContain('- Which language?\n  Answer: TypeScript');
    expect(text).toContain('- Which extras?\n  Answer: Tests, CI');
    expect(answerText(questions, {})).toContain('Answer: (no answer)');
  });

  it('gives the no-answer text without a thread, a questioner, or an answer', async () => {
    const signal = new AbortController().signal;
    const ask: QuestionAsker = async () => null;
    expect((await askThroughTool(undefined, { taskId: 't', agent: 'A' }, claudeInput, signal)).text).toBe(NO_ANSWER_TEXT);
    expect((await askThroughTool(ask, { agent: 'A' }, claudeInput, signal)).text).toBe(NO_ANSWER_TEXT);
    expect((await askThroughTool(ask, { taskId: 't', agent: 'A' }, claudeInput, signal)).answered).toBe(false);
  });
});

describe('Claude Code AskUserQuestion', () => {
  const answers = { q1: ['Python'], q2: ['CI'] };

  it('lets a read-only conversation ask, through a bridge that declines every other tool', async () => {
    const { bridge, handlers } = fakeBridge();
    const asked: AgentQuestionPrompt[] = [];
    const questioner: QuestionAsker = async (prompt) => { asked.push(prompt); return answers; };
    const adapter = new ClaudeCodeAdapter({ id: 'claude-code', name: 'Claude Code', command: 'claude' } as never, async () => 'decline', undefined, undefined, bridge, questioner);
    const { live, logs } = fakeLive({ objective: 'x', rootPath: '/tmp/chat', mode: 'read_only', taskId: 'thread-1', stepId: 'msg-1', webAccess: true });
    const { args } = await prepare(adapter, live);

    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,WebSearch,WebFetch,AskUserQuestion');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default');
    expect(args).toContain('--permission-prompt-tool');
    expect(args).toEqual(expect.arrayContaining(['--allowedTools', 'WebSearch', 'WebFetch']));
    expect(args).not.toContain('Bash');

    const signal = new AbortController().signal;
    const result = await handlers().permissionPrompt!({ tool_name: 'AskUserQuestion', input: claudeInput }, signal);
    expect(asked[0]).toMatchObject({ taskId: 'thread-1', stepId: 'msg-1', agent: 'Claude Code', questions: [{ question: 'Which language?' }, { question: 'Which extras?' }] });
    expect(result.behavior).toBe('deny');
    expect(result.message).toContain('Answer: Python');
    expect(logs.some((l) => l.message === 'Claude Code asked a question: answered')).toBe(true);

    expect(await handlers().permissionPrompt!({ tool_name: 'Bash', input: { command: 'rm -rf /' } }, signal))
      .toEqual({ behavior: 'deny', message: 'This conversation is read-only in Conductor; that tool is not available.' });
  });

  it('keeps plain dontAsk for a read-only run with no thread to ask in', async () => {
    const adapter = new ClaudeCodeAdapter({ id: 'claude-code', name: 'Claude Code', command: 'claude' } as never, async () => 'decline', undefined, undefined, fakeBridge().bridge, async () => answers);
    const { args } = await prepare(adapter, fakeLive({ objective: 'x', rootPath: '/tmp/chat', mode: 'read_only' }).live);
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep');
  });

  it('answers questions in a gated task run without asking the tool gate', async () => {
    const { bridge, handlers } = fakeBridge();
    const decide = vi.fn();
    const adapter = new ClaudeCodeAdapter({ id: 'claude-code', name: 'Claude Code', command: 'claude' } as never, async () => 'accept', undefined, undefined, bridge, async () => answers);
    await prepare(adapter, fakeLive({ objective: 'x', rootPath: '/tmp/w', mode: 'assisted_execution', taskId: 't', stepId: 's' }, { decide }).live);
    const result = await handlers().permissionPrompt!({ tool_name: 'AskUserQuestion', input: claudeInput }, new AbortController().signal);
    expect(result.message).toContain('Answer: CI');
    expect(decide).not.toHaveBeenCalled();
  });
});

describe('Antigravity ask_question', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => { while (cleanups.length > 0) cleanups.pop()!(); });

  it("answers through the PreToolUse hook's deny reason, in read-only chat too", async () => {
    const { bridge, handlers } = fakeBridge();
    const asked: AgentQuestionPrompt[] = [];
    const adapter = new AntigravityAdapter({ id: 'antigravity', name: 'Antigravity', command: 'agy' } as never, async () => 'decline', undefined, undefined, bridge,
      async (prompt) => { asked.push(prompt); return { q1: ['Blue'] }; });
    const { live, cleanup } = fakeLive({ objective: 'x', rootPath: '/tmp/chat', mode: 'read_only', taskId: 'thread-2', stepId: 'msg-2' });
    await prepare(adapter, live);
    cleanups.push(...cleanup);
    const result = await handlers().hook!({ toolCall: { name: 'ask_question', args: { Questions: [{ Question: 'Red or blue?', Options: ['Red', 'Blue'] }] } } }, new AbortController().signal);
    expect(asked[0]).toMatchObject({ taskId: 'thread-2', agent: 'Antigravity', questions: [{ question: 'Red or blue?' }] });
    expect(result).toMatchObject({ decision: 'deny' });
    expect(result.reason).toContain('Answer: Blue');
  });

  it('tells the agent to ask in its reply when no one can answer', async () => {
    const { bridge, handlers } = fakeBridge();
    const adapter = new AntigravityAdapter({ id: 'antigravity', name: 'Antigravity', command: 'agy' } as never, async () => 'decline', undefined, undefined, bridge, async () => null);
    const { live, cleanup } = fakeLive({ objective: 'x', rootPath: '/tmp/w', mode: 'assisted_execution', taskId: 't' });
    await prepare(adapter, live);
    cleanups.push(...cleanup);
    expect(await handlers().hook!({ toolCall: { name: 'ask_question', args: { question: 'Proceed?' } } }, new AbortController().signal))
      .toEqual({ decision: 'deny', reason: NO_ANSWER_TEXT });
  });
});
