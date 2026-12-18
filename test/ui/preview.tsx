// Browser-only fixture: synthetic IPC data, no access to a real workspace or
// agents. Run: npx vite --config test/ui/vite.config.ts
// Open /test/ui/index.html?width=1000&draft=1 to check composer wrapping.
import { automationFixtures } from './automation-fixtures';
import { createRoot } from 'react-dom/client';
import { markOnboardingCompleted } from '../../src/renderer/lib/onboarding';
import { App } from '../../src/renderer/App';
import { useTaskStore, useUiStore, useWorkspaceStore } from '../../src/renderer/stores';
import type { Task, TaskEvent, Workspace } from '../../src/shared/domain';
import type { TaskDetails } from '../../src/shared/task-view';
import type { ChatConversation, ChatThread } from '../../src/shared/chat-contract';
import '../../src/renderer/index.css';

const params = new URLSearchParams(location.search);
if (!params.has('onboarding')) markOnboardingCompleted();
const width = Number(params.get('width'));
if (width > 0) document.getElementById('root')!.style.width = `${width}px`;
const height = Number(params.get('height'));
if (height > 0) document.getElementById('root')!.style.height = `${height}px`;
const createdAt = new Date().toISOString();
const running = params.has('running');
const project: Workspace = { id: 'ui-project', name: 'Conductor project with a very long name', rootPath: '/ui-fixture', createdAt, updatedAt: createdAt };
const task: Task = {
  id: 'ui-task', workspaceId: project.id, objective: 'Build the memory and workflow experience', state: running ? 'RUNNING' : 'COMPLETED',
  acceptanceCriteria: ['Memory is searchable by meaning', 'Plan controls fit in a narrow window'], contextRefs: [], createdAt, updatedAt: createdAt,
  lastAdapterId: 'claude-code', prNumber: 42, prUrl: 'https://github.com/example/conductor/pull/42', prState: 'open',
};
const events: TaskEvent[] = running ? [
  { id: 'event-1', taskId: task.id, kind: 'log', createdAt, payload: { message: 'Read src/renderer/components/chat/PlanDock.tsx', kind: 'read', status: 'completed', source: 'Codex' } },
  { id: 'event-2', taskId: task.id, kind: 'log', createdAt, payload: { message: 'Bash', kind: 'execute', detail: 'npm test -- plan-dock', key: 'tool-1', status: 'running', source: 'Codex' } },
  { id: 'event-3', taskId: task.id, kind: 'log', createdAt, payload: { message: 'Edited src/renderer/components/workspace/FilesRegion.tsx', kind: 'edit', status: 'completed', source: 'Claude Code' } },
] : [];
// `fallback=1` records a quota fallback on the second plan task (Codex → Claude Code).
if (params.has('fallback')) {
  events.push({ id: 'event-fallback', taskId: task.id, stepId: 'second', kind: 'log', createdAt, payload: {
    message: 'Codex is out of capacity, so Claude Code is taking over this step.', phase: 'execution', agentFallback: true,
    handoff: { fromAgentId: 'codex', fromAgent: 'Codex', fromModel: 'gpt-6.1-sol', toAgentId: 'claude-code', toAgent: 'Claude Code', toModel: 'sonnet', reason: 'Codex is out of capacity: weekly limit reached' },
  } });
}
const details: TaskDetails = {
  task, events, approvals: [], artifacts: [], verification: null,
  steps: [
    { id: 'first', taskId: task.id, ordinal: 0, description: 'Implement memory retrieval with a long identifier ' + 'memory_scope_'.repeat(18), status: 'succeeded', dependsOn: [], assignedAdapterId: 'codex' },
    { id: 'second', taskId: task.id, ordinal: 1, description: 'Verify the Plan layout', status: running ? 'running' : 'succeeded', dependsOn: ['first'], assignedAdapterId: 'claude-code' },
  ],
  plan: {
    plannerAdapterId: 'codex', status: 'ready', docsDir: '/ui-fixture/.conductor/plans/ui-task',
    waves: [{ id: 0, tasks: ['1.1'] }, { id: 1, tasks: ['1.2'] }], steps: { '1.1': 'first', '1.2': 'second' },
    plan: {
      title: 'Memory and workflow experience', introduction: '', requirements: [],
      groups: [{ id: '1', title: 'Implementation', tasks: [
        { id: '1.1', title: 'Implement memory retrieval', details: ['Use Mem0 for semantic memory.'], requirements: [], dependsOn: [], agent: 'codex', difficulty: 'complex' },
        { id: '1.2', title: 'Verify the Plan layout', details: [], requirements: [], dependsOn: ['1.1'], agent: 'claude-code', difficulty: 'simple' },
      ] }],
    },
  },
};
const sampleAgents = {
  codex: { name: 'Codex', model: 'gpt-5.4' },
  'claude-code': { name: 'Claude Code', model: 'claude-sonnet-4-6' },
  kiro: { name: 'Kiro', model: 'auto' },
  opencode: { name: 'OpenCode', model: 'openai/gpt-5.4' },
  antigravity: { name: 'Antigravity', model: 'gemini-3-pro' },
};
const agents = Object.entries(sampleAgents).map(([id, { name }]) => ({ id, name, available: true, remote: false }));
const showcase = params.get('showcase') === '1';
const minutesAgo = (minutes: number): string => new Date(Date.parse(createdAt) - minutes * 60_000).toISOString();
const showcaseProjects = ['Conductor', 'Conductor Cloud', 'Agent SDK', 'Docs'].map((name, index): Workspace => ({
  id: `workspace-${index}`, name, rootPath: `/ui-fixture/${name.toLowerCase().replaceAll(' ', '-')}`,
  createdAt: minutesAgo(30_000), updatedAt: minutesAgo(index * 18),
}));
const summary = [
  'Added **keyboard navigation** to the thread list. You can now move between threads without leaving the keyboard.',
  '',
  '- Use **↑** and **↓** to move through visible threads.',
  '- Press **Enter** to open a thread or **Esc** to return to the composer.',
  '',
  'I also made sure typing in Search never moves the selection.',
  '',
  '| Test suite | Result |',
  '| --- | ---: |',
  '| Thread navigation | 12 passed |',
  '| Keyboard shortcuts | 8 passed |',
  '| Composer focus | 5 passed |',
].join('\n');

const branches = new Map<string, string>();
function sampleThread(projectIndex: number, age: number, branch: string, provider: keyof typeof sampleAgents,
  title: string, objective: string, reply?: string): TaskDetails {
  const id = branch.split('/').at(-1)!;
  branches.set(id, branch);
  const startedAt = minutesAgo(age + 2);
  const updatedAt = minutesAgo(age);
  const task: Task = {
    id, workspaceId: showcaseProjects[projectIndex]!.id, title, objective,
    state: reply ? 'COMPLETED' : 'RUNNING', acceptanceCriteria: [], contextRefs: [],
    createdAt: startedAt, updatedAt, lastAdapterId: provider,
  };
  const stepId = `${id}-step`;
  return {
    task, artifacts: [], attachments: [], approvals: [], verification: null, plan: null,
    steps: [{
      taskId: id, id: stepId, startedAt, ...(reply ? { endedAt: updatedAt } : {}),
      ordinal: 0, description: title, dependsOn: [], status: reply ? 'succeeded' : 'running',
      assignedAdapterId: provider,
      run: { model: sampleAgents[provider].model, effort: 'high', source: 'composer' },
    }],
    events: reply ? [{
      id: `${id}-reply`, taskId: id, stepId, kind: 'log', createdAt: updatedAt,
      payload: { kind: 'reply', message: reply, status: 'completed', source: sampleAgents[provider].name },
    }] : [],
  };
}

const examples = showcase ? [
  sampleThread(0, 3, 'feat/thread-navigation', 'codex', 'Keyboard navigation',
    'Add keyboard navigation to the thread list and run the related tests.', summary),
  sampleThread(1, 12, 'fix/host-reconnect', 'claude-code', 'Reconnect remote hosts',
    'Retry the connection when a cloud host wakes from sleep.', 'Added capped retries and a reconnect action for offline hosts.'),
  sampleThread(0, 35, 'feat/draft-recovery', 'kiro', 'Restore unsent drafts',
    'Keep unsent drafts when switching projects.', 'Drafts are now saved per project and restored when you switch back.'),
  sampleThread(2, 64, 'feat/tool-events', 'opencode', 'Stream tool events',
    'Expose tool progress to SDK clients.', 'The SDK now reports tool start, progress and completion events.'),
  sampleThread(3, 125, 'docs/cloud-setup', 'antigravity', 'Cloud setup guide',
    'Write a quickstart for cloud delegation.', 'Added a setup guide with a sample project and connection checks.'),
  sampleThread(0, 217, 'fix/diff-scroll', 'codex', 'Keep diff scroll position',
    'Remember the scroll position when reopening a file diff.', 'Each file diff now remembers its scroll position.'),
  sampleThread(1, 360, 'feat/usage-export', 'kiro', 'Export usage by project',
    'Add a CSV export to the usage report.', 'The new export includes each project’s token counts and cost.'),
  sampleThread(0, 0, 'test/worktree-cleanup', 'claude-code', 'Check worktree cleanup',
    'Run the worktree cleanup tests against a temporary repository.'),
] : [];

const projects = params.has('no-projects') ? [] : showcase ? showcaseProjects : [project];
const records = showcase ? examples : [details];
const tasks = projects.length ? records.map((record) => record.task) : [];
const recordFor = (id: string) => records.find((record) => record.task.id === id) ?? records[0]!;

const listeners = new Map<string, Set<(payload: unknown) => void>>();
const rawChats = JSON.parse(localStorage.getItem('ui-casual-chats') ?? '{}') as Record<string, ChatConversation>;
const chats: Record<string, ChatConversation> = Object.fromEntries(Object.entries(rawChats).map(([id, chat]) => [
  id,
  { ...chat, messages: chat.messages.map((message) => ({ ...message, attachments: message.attachments ?? [] })) },
]));
const publish = (snapshot: ChatConversation): void => {
  localStorage.setItem('ui-casual-chats', JSON.stringify(chats));
  for (const listener of listeners.get('chat.updated') ?? []) listener(structuredClone(snapshot));
};
// Anything the fixture does not model rejects, so a screen shows its own
// error or empty state instead of crashing the whole preview.
const unmodelled = (path: string) => async (): Promise<never> => { throw new Error(`${path} is not available in the UI fixture`); };
const withFallback = <T extends object>(target: T, path: string): T => new Proxy(target, {
  get(object, key) {
    const value = (object as Record<string | symbol, unknown>)[key];
    if (typeof key === 'symbol') return value;
    if (value === undefined) return path === 'conductor' ? withFallback({}, `${path}.${key}`) : unmodelled(`${path}.${key}`);
    return typeof value === 'object' && value !== null && path === 'conductor' ? withFallback(value, `${path}.${key}`) : value;
  },
});
window.conductor = withFallback({
  ...automationFixtures(showcase, createdAt),
  on: (event: string, listener: (payload: unknown) => void) => {
    const group = listeners.get(event) ?? new Set(); group.add(listener); listeners.set(event, group);
    return () => { group.delete(listener); };
  },
  chat: {
    list: async (): Promise<ChatThread[]> => Object.values(chats).map((chat) => chat.thread),
    get: async (id: string) => structuredClone(chats[id]!),
    send: async (input: { threadId?: string; spaceId?: string; content: string; agentId?: string }) => {
      const id = input.threadId ?? crypto.randomUUID();
      const now = new Date().toISOString();
      const chat = chats[id] ?? { thread: { id, title: input.content.slice(0, 60), agentId: input.agentId ?? 'codex', createdAt: now, updatedAt: now, spaceId: input.spaceId ?? null }, messages: [] };
      chats[id] = chat;
      chat.thread.updatedAt = now;
      chat.messages.push({ id: crypto.randomUUID(), threadId: id, role: 'user', content: input.content, status: 'complete', createdAt: now, attachments: [] });
      const reply = { id: crypto.randomUUID(), threadId: id, role: 'assistant' as const, content: '', status: 'streaming' as 'streaming' | 'complete', createdAt: now, attachments: [] };
      chat.messages.push(reply);
      publish(chat);
      setTimeout(() => {
        reply.content = chat.messages.length > 2 ? 'Of course. We can keep exploring that idea together.' : 'Absolutely — what would you like to talk about? We can explore ideas, answer questions, or just have a conversation.';
        reply.status = 'complete'; chat.thread.updatedAt = new Date().toISOString(); publish(chat);
      }, 150);
      return structuredClone(chat);
    },
    cancel: async () => {},
    delete: async () => ({ deleted: true, messages: 0 }),
    rename: async (id: string, title: string) => {
      const chat = chats[id]!;
      chat.thread.title = title;
      publish(chat);
      return structuredClone(chat.thread);
    },
    mem0Health: async () => ({ reachable: true, detail: 'Fixture memory service', checkedAt: new Date().toISOString() }),
    listSpaces: async () => [],
    createSpace: async (name: string) => ({ id: crypto.randomUUID(), name, createdAt, updatedAt: createdAt, threadCount: 0 }),
    renameSpace: async (id: string, name: string) => ({ id, name, createdAt, updatedAt: createdAt, threadCount: 0 }),
    deleteSpace: async () => {},
    setThreadSpace: async (id: string, spaceId: string | null) => {
      const chat = chats[id]!;
      chat.thread.spaceId = spaceId;
      publish(chat);
      return structuredClone(chat.thread);
    },
  },
  github: {
    status: async () => ({ workspaceId: project.id, repo: { owner: 'example', name: 'conductor', fullName: 'example/conductor' }, connected: true, login: 'fixture-user', autoPr: true }),
    connect: async () => ({ workspaceId: project.id, repo: { owner: 'example', name: 'conductor', fullName: 'example/conductor' }, connected: true, login: 'fixture-user', autoPr: true }),
    disconnect: async () => ({ workspaceId: project.id, repo: { owner: 'example', name: 'conductor', fullName: 'example/conductor' }, connected: false, autoPr: false }),
    setAutoPr: async () => ({ workspaceId: project.id, repo: { owner: 'example', name: 'conductor', fullName: 'example/conductor' }, connected: true, login: 'fixture-user', autoPr: true }),
    setBaseBranch: async () => ({ workspaceId: project.id, repo: { owner: 'example', name: 'conductor', fullName: 'example/conductor' }, connected: true, login: 'fixture-user', autoPr: true }),
    listPrs: async () => showcase ? [] : [{ id: 'pr-1', workspaceId: project.id, threadKey: task.id, number: 42, url: task.prUrl!, title: task.objective, branch: 'conductor/ui-task', state: 'open' as const, threadTitle: task.objective, createdAt, updatedAt: createdAt }],
    refreshPrs: async () => showcase ? [] : [{ id: 'pr-1', workspaceId: project.id, threadKey: task.id, number: 42, url: task.prUrl!, title: task.objective, branch: 'conductor/ui-task', state: 'open' as const, threadTitle: task.objective, createdAt, updatedAt: createdAt }],
    createPr: async () => ({ status: 'no-changes' as const, branch: 'conductor/ui-task' }),
    openPr: async () => {},
  },
  settings: { get: async () => undefined, set: async () => {} },
  memory: { search: async () => [] },
  resume: { snapshot: async () => ({ generatedAt: createdAt, items: [] }) },
  connectors: { list: async () => [] },
  remote: { list: async () => [] },
  cliCatalog: { list: async () => [], rescan: async () => [] },
  desk: { servers: async () => [] },
  theme: { get: async () => 'light' },
  workspace: {
    list: async () => projects,
    active: async () => projects[0]?.id ?? null,
    select: async () => {},
    changes: async (workspaceId: string, taskId?: string) => showcase ? {
      isRepository: true, worktree: true, baseBranch: 'main',
      branch: branches.get(taskId ?? tasks.find((item) => item.workspaceId === workspaceId)?.id ?? '') ?? 'main',
      files: taskId === tasks[0]?.id ? [
        { path: 'src/renderer/components/Sidebar.tsx', status: 'modified', additions: 38, deletions: 11 },
        { path: 'test/renderer/keyboard-navigation.test.tsx', status: 'added', additions: 64, deletions: 0 },
      ] : [],
    } : ({
      isRepository: true,
      files: [
        { path: 'src/renderer/components/chat/PlanDock.tsx', status: 'added' as const, additions: 132, deletions: 0 },
        { path: 'src/renderer/components/workspace/FilesRegion.tsx', status: 'added' as const, additions: 178, deletions: 0 },
        { path: 'src/renderer/App.tsx', status: 'modified' as const, additions: 4, deletions: 2 },
      ],
    }),
    fileDiff: async ({ path }: { path: string }) => ({
      path,
      truncated: false,
      patch: `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,4 @@\n import { createRoot } from 'react-dom/client';\n-import { markOnboardingCompleted } from '../../src/renderer/lib/onboarding';
import { App } from '../../src/renderer/App';\n+import { markOnboardingCompleted } from '../../src/renderer/lib/onboarding';
import { App } from '../../src/renderer/App';\n+import { FilesRegion } from '../../src/renderer/components/workspace/FilesRegion';\n`,
    }),
  },
  task: {
    list: async ({ workspaceId }: { workspaceId?: string } = {}) => showcase
      ? tasks.filter((item) => !workspaceId || item.workspaceId === workspaceId) : [task],
    listActive: async () => showcase ? tasks.filter((item) => item.state === 'RUNNING') : [],
    get: async (id: string) => recordFor(id).task,
    details: async (id: string) => recordFor(id),
    thread: async (id: string) => [recordFor(id).task],
    renameThread: async (id: string, title: string) => ({ ...recordFor(id).task, title }),
    queueList: async () => [], queueCancel: async () => {},
  },
  approval: { list: async () => [], resolve: async () => {} },
  question: { list: async () => [], answer: async () => {} },
  agents: {
    list: async () => agents,
    models: async (agentId: string) => ({ agentId, models: [{ id: 'test-model', label: 'A model with an unusually long descriptive name', tier: 'balanced' }], efforts: ['low', 'medium', 'high', 'xhigh'], source: 'cli' }),
  },
  permissions: { getProfile: async () => 'assisted_execution' },
  dataControl: { listConsents: async () => agents.map((agent) => ({ provider: agent.id })) },
  suggestions: { list: async () => [], rules: async () => [] },
  learning: {
    stats: async () => [], proposals: async () => [],
    status: async () => ({ running: false, config: { mode: 'manual', enabled: false } }),
  },
  skills: { list: async () => [], listBindings: async () => [], listUsages: async () => [] },
  registry: { listAdapters: async () => [] },
  workingStyle: { config: async () => ({ proactiveMode: false }), proposals: async () => [], skills: async () => [] },
  usage: {
    summary: async ({ range }: { range: string }) => ({
      range, clients: [], byAgent: [], byProject: [], byModel: [], daily: [],
      totals: { key: 'total', label: 'Total', sessions: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 },
    }),
  },
  sandboxAgents: (() => {
    const agents = params.has('no-agents') ? [] : [
      { id: 'agent-1', name: 'Web researcher', description: 'Researches a topic on the web and writes up what it found, with sources.', instructions: 'Cite sources.', clis: ['claude-code', 'codex', 'opencode'], tools: ['browser', 'documents', 'files'], approval: 'risky', color: '#4a6fe8', createdAt, updatedAt: createdAt },
      { id: 'agent-2', name: 'QA tester', description: 'Clicks through a web app like a user and reports what breaks.', instructions: '', clis: ['codex', 'claude-code'], tools: ['browser', 'shell'], approval: 'all', color: '#2a9763', createdAt, updatedAt: createdAt },
    ];
    const groups = params.has('no-agents') ? [] : [{ id: 'group-1', name: 'Launch crew', agentIds: ['agent-1', 'agent-2'], createdAt, updatedAt: createdAt }];
    return {
      list: async () => agents,
      threads: async () => showcase ? {} : ({ [task.id]: 'agent-1' }),
      groups: async () => ({ groups, groupThreads: {} }),
      groupMessages: async () => [{ id: 'm1', text: 'What should we check before launch?', createdAt, replies: { 'agent-1': task.id } }],
      createGroup: async (input: object) => ({ ...input, id: 'group-new', createdAt, updatedAt: createdAt }),
      removeGroup: async () => {}, sendGroup: async () => ({ id: 'm2', text: 'x', createdAt, replies: {} }),
      create: async (input: object) => ({ ...input, id: 'agent-new', createdAt, updatedAt: createdAt }), update: async (input: object) => input, remove: async () => {},
    };
  })(),
  sandbox: {
    status: async () => ({
      docker: 'ready', image: params.has('no-image') ? 'missing' : 'present', imageRef: 'ghcr.io/agent-infra/sandbox:1.11.0',
      memory: { total: 4.1 * 1024 ** 3, used: 2.3 * 1024 ** 3 },
      running: params.has('no-image') ? [] : [{ agentId: 'agent-1', agentName: 'Web researcher', startedAt: createdAt, state: 'ready' }],
    }),
    pull: async () => ({ docker: 'ready', image: 'pulling', pullProgress: 0.42, imageRef: 'ghcr.io/agent-infra/sandbox:1.11.0', running: [] }),
    stop: async () => {}, openViewer: async () => {},
  },
  mcp: {
    list: async () => [],
    marketplace: async () => [],
    cli: (() => {
      const clis = (['claude-code', 'codex', 'opencode', 'antigravity', 'kiro'] as const).map((id) => ({
        id, name: { 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', kiro: 'Kiro' }[id], installed: true, configPath: `~/.${id}`,
      }));
      const overview = {
        autoSync: false, clis,
        servers: [
          { key: 'github', name: 'github', transport: 'stdio', endpoint: 'npx -y @modelcontextprotocol/server-github', envNames: ['GITHUB_TOKEN'], headerNames: [], portable: true,
            presence: { 'claude-code': { state: 'installed', entry: {} }, codex: { state: 'installed', entry: {} }, opencode: { state: 'installed', entry: {} }, antigravity: { state: 'missing' }, kiro: { state: 'excluded' } } },
          { key: 'atlassian', name: 'atlassian', transport: 'http', endpoint: 'https://mcp.atlassian.com/v1/sse', envNames: [], headerNames: [], portable: true,
            presence: { 'claude-code': { state: 'installed', entry: {} }, codex: { state: 'installed', entry: {} }, opencode: { state: 'installed', entry: {} }, antigravity: { state: 'installed', entry: {} }, kiro: { state: 'installed', entry: {} } } },
          { key: 'computer-use', name: 'computer-use', transport: 'stdio', endpoint: './Computer Use.app/client mcp', envNames: [], headerNames: [], portable: false, note: 'Runs from a working directory only this CLI knows.',
            presence: { codex: { state: 'installed', entry: {} } } },
        ],
      };
      return { overview: async () => overview, sync: async () => ({ installed: [], failed: [] }), setAutoSync: async () => overview };
    })(),
  },
}, 'conductor') as unknown as typeof window.conductor;
useWorkspaceStore.setState({ workspaces: projects, activeWorkspaceId: projects[0]?.id ?? null });
useTaskStore.setState({ tasks: Object.fromEntries(tasks.map((item) => [item.id, item])), focusedTaskId: tasks[0]?.id ?? null });
useUiStore.setState({ draft: params.has('draft') });
createRoot(document.getElementById('root')!).render(<App />);
