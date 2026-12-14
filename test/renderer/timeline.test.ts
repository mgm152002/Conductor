import { describe, expect, it } from 'vitest';
import type { Task, TaskEvent } from '../../src/shared/domain';
import type { TaskDetails } from '../../src/shared/task-view';
import { betweenTurnHandoff, buildChatMessageTimeline, buildTimeline, formatWorkLabel, hasRunningWork, latestActivity, messageShowsCurrentHandoff, recentActivities, turnRun } from '../../src/renderer/lib/timeline';
import type { ChatMessage } from '../../src/shared/chat-contract';

const task: Task = { id: 't', workspaceId: 'w', objective: 'Add a test', state: 'COMPLETED', acceptanceCriteria: ['response: nonempty'], contextRefs: [], createdAt: '2026-10-24T00:00:00Z', updatedAt: '2026-10-24T00:00:00Z' };
let n = 0;
const stdout = (line: unknown): TaskEvent => ({ id: `e${n++}`, taskId: 't', kind: 'stream', payload: { kind: 'stdout', data: typeof line === 'string' ? line : JSON.stringify(line) }, createdAt: `2026-10-24T00:00:${String(n).padStart(2, '0')}Z` });
const log = (payload: Record<string, unknown>): TaskEvent => ({ id: `l${n++}`, taskId: 't', kind: 'log', payload, createdAt: `2026-10-24T00:00:${String(n).padStart(2, '0')}Z` });
const streamLog = (data: Record<string, unknown>): TaskEvent => ({ id: `s${n++}`, taskId: 't', kind: 'stream', payload: { kind: 'log', data }, createdAt: `2026-10-24T00:00:${String(n).padStart(2, '0')}Z` });
const details = (events: TaskEvent[]): TaskDetails => ({ task, steps: [], events, artifacts: [], attachments: [], approvals: [], verification: null });

describe('chat timeline', () => {
  it('keeps persisted attachment metadata on the user turn after details reload', () => {
    const attachment = {
      id: 'attachment-1', name: 'notes.md', kind: 'markdown' as const,
      mimeType: 'text/markdown', sizeBytes: 42, sha256: 'a'.repeat(64),
      createdAt: '2026-10-24T00:00:00Z',
    };
    const items = buildTimeline(task, { ...details([]), attachments: [attachment] });
    expect(items[0]).toMatchObject({ kind: 'user', attachments: [attachment] });
  });

  it('turns Codex JSONL into work entries and a reply, merging started/completed items', () => {
    const items = buildTimeline(task, details([
      stdout({ type: 'thread.started' }),
      stdout({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: "bash -lc 'ls'", status: 'in_progress' } }),
      stdout({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: "bash -lc 'ls'", aggregated_output: 'a.ts', exit_code: 0, status: 'completed' } }),
      stdout({ type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ path: 'a.test.ts', kind: 'add' }] } }),
      stdout({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Done.' } }),
    ]));
    expect(items.map((i) => i.kind)).toEqual(['user', 'work', 'assistant']);
    const work = items[1] as Extract<typeof items[number], { kind: 'work' }>;
    expect(work.entries).toHaveLength(2);
    expect(work.entries[0]).toMatchObject({ icon: 'terminal', label: 'ls', tone: 'success', detail: 'a.ts' });
    expect(work.entries[1]).toMatchObject({ icon: 'file', label: 'Edited a.test.ts' });
    expect(items[2]).toMatchObject({ text: 'Done.' });
  });

  it('shows what each Codex tool ran and produced, with file names not folder paths', () => {
    const items = buildTimeline(task, details([
      stdout({ type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ path: '/w/src/deep/a.ts', kind: 'update', diff: '@@ -1 +1 @@\n-old\n+new' }] } }),
      stdout({ type: 'item.completed', item: { id: 'm1', type: 'mcp_tool_call', server: 'github', tool: 'get_issue', status: 'completed', output: 'Issue #4: Bug' } }),
      stdout({ type: 'item.completed', item: { id: 'i1', type: 'image_view', path: '/w/photos/image.png' } }),
    ]));
    const work = items.find((i) => i.kind === 'work') as Extract<typeof items[number], { kind: 'work' }>;
    expect(work.entries[0]).toMatchObject({ label: 'Edited a.ts' });
    expect(work.entries[0]?.detail).toContain('update /w/src/deep/a.ts');
    expect(work.entries[0]?.detail).toContain('+new');
    expect(work.entries[1]).toMatchObject({ label: 'Called github.get_issue', detail: 'Issue #4: Bug' });
    expect(work.entries[2]).toMatchObject({ icon: 'read', label: 'Viewed image.png', detail: '/w/photos/image.png' });
  });

  it('turns a handoff activity into a handoff divider item, not a work row', () => {
    const message: ChatMessage = {
      id: 'm1', threadId: 't', role: 'assistant', content: 'Recovered.', status: 'complete',
      createdAt: '2026-10-24T00:00:00Z', attachments: [],
      activity: [{
        id: 'h1', kind: 'handoff', label: 'OpenCode → Codex', status: 'neutral', source: 'Codex',
        createdAt: '2026-10-24T00:00:00Z', contentOffset: 0,
        handoff: { fromAgentId: 'opencode', fromAgent: 'OpenCode', toAgentId: 'codex', toAgent: 'Codex', toModel: 'gpt-5', reason: 'quota exhausted' },
      }],
    };
    const items = buildChatMessageTimeline(message);
    expect(items.map((i) => i.kind)).toEqual(['handoff', 'assistant']);
    expect(items[0]).toMatchObject({ kind: 'handoff', fromAgent: 'OpenCode', toAgent: 'Codex', toModel: 'gpt-5', reason: 'quota exhausted' });
    // When that inline handoff ends at the reply's own agent/model, a caller
    // must not derive a second divider from the reply metadata.
    expect(messageShowsCurrentHandoff({ ...message, agentId: 'codex', model: 'gpt-5' })).toBe(true);
    expect(messageShowsCurrentHandoff({ ...message, agentId: 'opencode', model: 'gpt-5' })).toBe(false);
  });

  it('streams reply snapshots into one assistant item and dedupes the final reply', () => {
    const items = buildTimeline(task, details([
      log({ message: 'Hello', kind: 'reply', key: 'codex:reply:m1', status: 'running', source: 'Codex' }),
      log({ message: 'Hello world', kind: 'reply', key: 'codex:reply:m1', status: 'running', source: 'Codex' }),
      stdout({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Hello world' } }),
    ]));
    const replies = items.filter((i) => i.kind === 'assistant');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ text: 'Hello world' });
  });

  it('does not repeat a Codex reply whose final snapshot lands after item.completed', () => {
    // Recorded order from the Codex app-server adapter: the completed item,
    // then a forced final snapshot under the same key.
    const items = buildTimeline(task, details([
      log({ message: 'I created the repo.', kind: 'reply', key: 'codex:reply:m1', status: 'running', source: 'Codex' }),
      stdout({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'I created the repo. Push is pending.' } }),
      log({ message: 'I created the repo. Push is pending.', kind: 'reply', key: 'codex:reply:m1', status: 'neutral', source: 'Codex' }),
    ]));
    const replies = items.filter((i) => i.kind === 'assistant');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ text: 'I created the repo. Push is pending.' });
  });

  it('updates a running reasoning entry in place instead of stacking rows', () => {
    const items = buildTimeline(task, details([
      log({ message: 'Inspecting', kind: 'reasoning', key: 'acp:thought', status: 'running', source: 'OpenCode' }),
      log({ message: 'Inspecting the parser', kind: 'reasoning', key: 'acp:thought', status: 'neutral', source: 'OpenCode' }),
    ]));
    const work = items.find((i) => i.kind === 'work') as Extract<typeof items[number], { kind: 'work' }>;
    expect(work.entries).toHaveLength(1);
    expect(work.entries[0]).toMatchObject({ label: 'Inspecting the parser', tone: 'neutral' });
  });

  it('shows CLI tool calls carried as log stream events, merging start and completion by key', () => {
    const items = buildTimeline(task, details([
      streamLog({ message: 'Inspecting the renderer', kind: 'reasoning', key: 'acp:thought', status: 'running', source: 'OpenCode' }),
      streamLog({ message: 'read', kind: 'read', detail: 'src/renderer/lib/timeline.ts', key: 'call-1', status: 'running', source: 'OpenCode' }),
      streamLog({ key: 'call-1', status: 'completed', source: 'OpenCode' }),
      streamLog({ usage: { costUsd: 0.12, model: 'test-model' } }),
      streamLog({ message: 'Here is what I found', kind: 'reply', key: 'acp:reply', status: 'running', source: 'OpenCode' }),
      stdout('Here is what I found'),
    ]));
    const work = items.find((i) => i.kind === 'work') as Extract<typeof items[number], { kind: 'work' }>;
    expect(work.entries).toHaveLength(2);
    expect(work.entries[0]).toMatchObject({ label: 'Inspecting the renderer', icon: 'thinking', tone: 'running', source: 'OpenCode' });
    expect(work.entries[1]).toMatchObject({ label: 'read', detail: 'src/renderer/lib/timeline.ts', icon: 'read', tone: 'success', source: 'OpenCode' });
    expect(latestActivity(items)).toMatchObject({ label: 'read', tone: 'success' });
    expect(recentActivities(items, 5).map((entry) => entry.label)).toEqual(['Inspecting the renderer', 'read']);
    const replies = items.filter((i) => i.kind === 'assistant');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ text: 'Here is what I found' });
  });

  it.each([
    ['completed', 'Sandbox ready', 'success'],
    ['failed', 'The sandbox could not start: Docker is unavailable', 'error'],
  ])('settles the sandbox startup row after intervening agent activity (%s)', (status, message, tone) => {
    const key = 'sandbox-start:step-1';
    const items = buildTimeline(task, details([
      log({ message: 'Starting the sandbox', kind: 'tool', key, status: 'running', source: 'Sandbox Tester' }),
      streamLog({ message: 'I’ll check disk usage.', kind: 'reply', status: 'running' }),
      streamLog({ message: 'Checking sandbox status', kind: 'tool', key: 'call-1', status: 'completed' }),
      log({ message, kind: 'tool', key, status, source: 'Sandbox Tester' }),
    ]));
    expect(items.map((item) => item.kind)).toEqual(['user', 'work', 'assistant', 'work']);
    const entries = items.flatMap((item) => item.kind === 'work' ? item.entries : []);
    expect(entries.filter((entry) => entry.key === key)).toMatchObject([{ label: message, tone }]);
  });

  it('keeps ACP prose segments in place around tool calls instead of collapsing them into one reply', () => {
    const items = buildTimeline(task, details([
      log({ message: 'First I will inspect the code.', kind: 'reply', key: 'acp:reply', status: 'running', source: 'OpenCode' }),
      stdout('First I will inspect the code.'),
      log({ message: 'read', kind: 'read', detail: 'src/a.ts', key: 'call-1', status: 'running', source: 'OpenCode' }),
      log({ key: 'call-1', status: 'completed', source: 'OpenCode' }),
      log({ message: 'Found the bug. Fixing it now.', kind: 'reply', key: 'acp:reply', status: 'running', source: 'OpenCode' }),
      stdout('Found the bug. Fixing it now.'),
      log({ message: 'edit', kind: 'edit', detail: 'src/a.ts', key: 'call-2', status: 'completed', source: 'OpenCode' }),
      log({ message: 'All fixed.', kind: 'reply', key: 'acp:reply', status: 'neutral', source: 'OpenCode' }),
    ]));
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'work', 'assistant', 'work', 'assistant']);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    const replies = items.filter((i) => i.kind === 'assistant').map((i) => (i as { text: string }).text);
    expect(replies).toEqual(['First I will inspect the code.', 'Found the bug. Fixing it now.', 'All fixed.']);
  });

  it('starts a new reasoning row for a later thought segment instead of rewriting the earlier one', () => {
    const items = buildTimeline(task, details([
      log({ message: 'Inspecting the parser', kind: 'reasoning', key: 'acp:thought', status: 'neutral', source: 'OpenCode' }),
      log({ message: 'read', kind: 'read', key: 'call-1', status: 'completed', source: 'OpenCode' }),
      log({ message: 'Planning the edit', kind: 'reasoning', key: 'acp:thought', status: 'neutral', source: 'OpenCode' }),
    ]));
    const labels = items.flatMap((i) => (i.kind === 'work' ? i.entries.map((e) => e.label) : []));
    expect(labels).toEqual(['Inspecting the parser', 'read', 'Planning the edit']);
  });

  it('interleaves chat prose and activity by recorded content offset', () => {
    const message: ChatMessage = {
      id: 'm1', threadId: 'c1', role: 'assistant', status: 'complete', createdAt: '2026-10-24T00:00:00Z', attachments: [],
      content: 'Checking first. All finished.',
      activity: [{ id: 'a1', key: 'call-1', label: 'read', kind: 'read', status: 'completed', createdAt: '2026-10-24T00:00:01Z', contentOffset: 'Checking first.'.length }],
    };
    const items = buildChatMessageTimeline(message);
    expect(items.map((i) => i.kind)).toEqual(['assistant', 'work', 'assistant']);
    expect(items[0]).toMatchObject({ text: 'Checking first.' });
    expect(items[2]).toMatchObject({ text: 'All finished.' });
  });

  it('shows Codex item notices as neutral, not errors', () => {
    const items = buildTimeline(task, details([stdout({ type: 'item.completed', item: { id: 'n', type: 'error', message: 'Ignoring unknown feature' } })]));
    expect(items.map((i) => i.kind)).toEqual(['user', 'work']);
    expect((items[1] as Extract<typeof items[number], { kind: 'work' }>).entries[0]).toMatchObject({ tone: 'neutral', notice: true });
  });

  it('marks errors before a retry as earlier attempts and surfaces stderr when there is no reply', () => {
    const failed = { ...task, state: 'FAILED' as const };
    const items = buildTimeline(failed, { ...details([
      { id: 'e1', taskId: 't', kind: 'error', payload: { error: 'unroutable' }, createdAt: '2026-10-24T00:00:01Z' },
      { id: 'r', taskId: 't', kind: 'transition', payload: { from: 'BLOCKED', to: 'PLANNING', reason: 'retry' }, createdAt: '2026-10-24T00:00:02Z' },
      { id: 's', taskId: 't', kind: 'stream', payload: { kind: 'stderr', data: 'tool permission auto-denied' }, createdAt: '2026-10-24T00:00:03Z' },
    ]), task: failed });
    const errors = items.filter((i): i is Extract<typeof i, { kind: 'error' }> => i.kind === 'error');
    expect(errors[0]).toMatchObject({ text: 'unroutable', stale: true });
    expect(errors[1]!.text).toContain('tool permission auto-denied');
    expect(errors[1]!.stale).toBeUndefined();
  });

  it('treats plain stdout as reply prose and stderr as collapsed diagnostics', () => {
    const items = buildTimeline(task, details([
      stdout('Line one'), stdout('Line two'),
      { id: 'err', taskId: 't', kind: 'stream', payload: { kind: 'stderr', data: 'warning: x' }, createdAt: '2026-10-24T00:01:00Z' },
    ]));
    expect(items[1]).toMatchObject({ kind: 'assistant', text: 'Line one\nLine two' });
    expect(items[2]).toMatchObject({ kind: 'diagnostics', text: 'warning: x' });
  });

  it('renders an agent switch as a friendly notice, outside the work log', () => {
    const items = buildTimeline(task, details([
      stdout('Working on it'),
      { id: 'f', taskId: 't', kind: 'log', payload: { message: 'OpenCode is out of capacity, so Codex CLI is taking over this step.', agentFallback: true }, createdAt: '2026-10-24T00:00:01Z' },
      stdout('Finished'),
    ]));
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'notice', 'assistant']);
    expect(items[2]).toMatchObject({
      kind: 'notice',
      text: 'OpenCode is out of capacity, so Codex CLI is taking over this step.',
    });
  });

  it('renders structured agent/model switches as handoff dividers, like chat threads', () => {
    const items = buildTimeline(task, details([
      stdout('Working on it'),
      {
        id: 'm', taskId: 't', kind: 'log', createdAt: '2026-10-24T00:00:01Z',
        payload: {
          message: 'Retrying OpenCode with its fallback model.', modelFallback: true, agentId: 'opencode', model: 'deepseek-v4',
          handoff: { fromAgentId: 'opencode', fromAgent: 'OpenCode', fromModel: 'muse', toAgentId: 'opencode', toAgent: 'OpenCode', toModel: 'deepseek-v4', reason: 'OpenCode is out of capacity' },
        },
      },
      {
        id: 'f', taskId: 't', kind: 'log', createdAt: '2026-10-24T00:00:02Z',
        payload: {
          message: 'OpenCode is out of capacity, so Codex CLI is taking over this step.', agentFallback: true,
          handoff: { fromAgentId: 'opencode', fromAgent: 'OpenCode', toAgentId: 'codex', toAgent: 'Codex CLI', reason: 'OpenCode is out of capacity' },
        },
      },
      stdout('Finished'),
    ]));
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'handoff', 'handoff', 'assistant']);
    expect(items[2]).toMatchObject({ kind: 'handoff', fromModel: 'muse', toAgentId: 'opencode', toModel: 'deepseek-v4' });
    expect(items[3]).toMatchObject({ kind: 'handoff', fromAgent: 'OpenCode', toAgentId: 'codex', toAgent: 'Codex CLI' });
  });

  it('derives a between-turn handoff when the user switched CLI or model, like chat threads', () => {
    const name = (id: string): string => ({ opencode: 'OpenCode', codex: 'Codex CLI' })[id] ?? id;
    const switched = betweenTurnHandoff('h1',
      { agentId: 'opencode', model: 'opencode/muse' },
      { agentId: 'opencode', model: 'opencode/deepseek-v4' },
      name, [], '2026-10-24T00:01:00Z');
    expect(switched).toMatchObject({
      kind: 'handoff', fromAgent: 'OpenCode', fromModel: 'opencode/muse',
      toAgentId: 'opencode', toModel: 'opencode/deepseek-v4', reason: 'You switched CLI or model',
    });
    // No change, or a switch already shown inline while the turn ran: no divider.
    expect(betweenTurnHandoff('h2', { agentId: 'opencode' }, { agentId: 'opencode' }, name, [], '2026-10-24T00:01:00Z')).toBeNull();
    expect(betweenTurnHandoff('h3', { agentId: 'opencode' }, { agentId: 'codex' }, name,
      [{ kind: 'handoff', id: 'x', toAgentId: 'codex', toAgent: 'Codex CLI', at: '2026-10-24T00:00:30Z' }], '2026-10-24T00:01:00Z')).toBeNull();
    // turnRun reads the single step's agent/model and ignores plan turns.
    expect(turnRun({ ...details([]), steps: [{ id: 's', taskId: 't', ordinal: 0, description: 'd', dependsOn: [], status: 'succeeded', assignedAdapterId: 'opencode', run: { model: 'opencode/muse', source: 'composer' } }] }))
      .toEqual({ agentId: 'opencode', model: 'opencode/muse' });
    expect(turnRun(details([]))).toBeUndefined();
  });

  it('surfaces error events and agent failures as errors', () => {
    const items = buildTimeline(task, details([
      { id: 'x', taskId: 't', kind: 'error', payload: { error: 'No agent available' }, createdAt: '2026-10-24T00:01:00Z' },
      stdout({ type: 'turn.failed', error: { message: 'rate limited' } }),
    ]));
    expect(items.filter((i) => i.kind === 'error').map((i) => (i as { text: string }).text)).toEqual(['No agent available', 'rate limited']);
  });

  it('merges a keyed tool completion after an assistant reply and keeps its source and detail', () => {
    const items = buildTimeline(task, details([
      log({ message: 'Bash', kind: 'execute', detail: 'npm test', key: 'tool-1', status: 'running', source: 'Claude Code' }),
      stdout('Running the suite'),
      log({ message: 'Bash', key: 'tool-1', status: 'completed', source: 'Claude Code' }),
      log({ message: 'The tests pass.\nEverything is green.', kind: 'reasoning', source: 'Claude Code' }),
      stdout('All done.'),
    ]));

    expect(items.map((item) => item.kind)).toEqual(['user', 'work', 'assistant', 'work', 'assistant']);
    const start = (items[1] as Extract<typeof items[number], { kind: 'work' }>).entries[0]!;
    expect(start).toMatchObject({ label: 'Bash', detail: 'npm test', tone: 'success', icon: 'terminal', source: 'Claude Code' });
    expect((items[3] as Extract<typeof items[number], { kind: 'work' }>).entries[0]).toMatchObject({
      label: 'The tests pass.', detail: 'The tests pass.\nEverything is green.', icon: 'thinking', source: 'Claude Code',
    });
    expect((items[4] as Extract<typeof items[number], { kind: 'assistant' }>).text).toBe('All done.');
  });

  it('reports the latest real activity, skipping diagnostic notices', () => {
    const items = buildTimeline(task, details([
      log({ message: 'Read src/a.ts', kind: 'read', status: 'completed', source: 'OpenCode' }),
      stdout({ type: 'item.completed', item: { id: 'n', type: 'error', message: 'Ignoring unknown feature' } }),
    ]));

    expect(latestActivity(items)).toMatchObject({ label: 'Read src/a.ts', icon: 'read', source: 'OpenCode' });
  });

  it('keeps a continuous tail of recent activity instead of one line', () => {
    const items = buildTimeline(task, details([
      log({ message: 'Read src/a.ts', kind: 'read', status: 'completed', source: 'OpenCode' }),
      stdout('Planning the change'),
      log({ message: 'Bash', kind: 'execute', detail: 'npm test', key: 'tool-1', status: 'running', source: 'OpenCode' }),
      stdout({ type: 'item.completed', item: { id: 'n', type: 'error', message: 'Ignoring unknown feature' } }),
      log({ message: 'Edited src/b.ts', kind: 'edit', status: 'completed', source: 'OpenCode' }),
    ]));

    expect(recentActivities(items, 3).map((entry) => entry.label)).toEqual([
      'Read src/a.ts',
      'Bash',
      'Edited src/b.ts',
    ]);
    expect(recentActivities(items, 1).map((entry) => entry.label)).toEqual(['Edited src/b.ts']);
    expect(recentActivities(items, 0)).toEqual([]);
  });
});

it('keeps tool screenshots with their activity between streamed replies',()=>{
  const hash='f'.repeat(64);
  const items=buildTimeline(task,details([
    stdout({type:'item.completed',item:{id:'a',type:'agent_message',text:'Checking the page.'}}),
    stdout({type:'item.started',item:{id:'b',type:'mcp_tool_call',tool:'screenshot'}}),
    stdout({type:'item.completed',item:{id:'b',type:'mcp_tool_call',tool:'screenshot',screenshots:[hash,'bad']}}),
    streamLog({key:'c',message:'Inspect preview',kind:'read',status:'running'}),
    streamLog({key:'c',screenshots:[hash],status:'completed'}),
    stdout({type:'item.completed',item:{id:'d',type:'agent_message',text:'Finished.'}}),
  ]));
  expect(items.map(i=>i.kind)).toEqual(['user','assistant','work','assistant']);
  expect(items[2]).toMatchObject({entries:[{screenshots:[hash]},{screenshots:[hash]}]});
});

describe('tool call loading labels', () => {
  it('splits tool verbs and subjects with progressive verbs while running', () => {
    expect(formatWorkLabel({ icon: 'terminal', label: 'Run find', tone: 'running' })).toEqual({ verb: 'Running', subject: 'find' });
    expect(formatWorkLabel({ icon: 'terminal', label: 'find', tone: 'running' })).toEqual({ verb: 'Running', subject: 'find' });
    expect(formatWorkLabel({ icon: 'terminal', label: 'find', tone: 'success' })).toEqual({ verb: 'Ran', subject: 'find' });
    expect(formatWorkLabel({ icon: 'read', label: 'Read ChatView.tsx', tone: 'running' })).toEqual({ verb: 'Reading', subject: 'ChatView.tsx' });
    expect(formatWorkLabel({ icon: 'read', label: 'Read ChatView.tsx', tone: 'success' })).toEqual({ verb: 'Read', subject: 'ChatView.tsx' });
    expect(formatWorkLabel({ icon: 'search', label: 'Search WorkingIndicator', tone: 'running' })).toEqual({ verb: 'Searching', subject: 'WorkingIndicator' });
    expect(formatWorkLabel({ icon: 'file', label: 'Edit timeline.ts', tone: 'running' })).toEqual({ verb: 'Editing', subject: 'timeline.ts' });
    expect(formatWorkLabel({ icon: 'tool', label: 'Called github.get_issue', tone: 'running' })).toEqual({ verb: 'Calling', subject: 'github.get_issue' });
    expect(formatWorkLabel({ icon: 'tool', label: 'Starting the sandbox', tone: 'running' })).toEqual({ verb: 'Starting', subject: 'the sandbox' });
    expect(formatWorkLabel({ icon: 'thinking', label: 'Discovery reveals the helper.', tone: 'neutral' })).toEqual({ subject: 'Discovery reveals the helper.' });
  });

  it('detects when the tail of the timeline is an actively running tool call', () => {
    const runningItems = buildTimeline(task, details([
      log({ message: 'Run find', kind: 'execute', key: 't1', status: 'running' }),
    ]));
    expect(hasRunningWork(runningItems)).toBe(true);

    const finishedItems = buildTimeline(task, details([
      log({ message: 'Run find', kind: 'execute', key: 't1', status: 'running' }),
      log({ key: 't1', status: 'completed' }),
    ]));
    expect(hasRunningWork(finishedItems)).toBe(false);
  });
});
