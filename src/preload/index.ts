import type { AttachmentBridge } from '@shared/attachments';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
// Runtime values come from the Zod-free module so this sandboxed preload never
// transitively requires `zod` (which it cannot resolve). Types are erased at
// compile time, so type-only imports from ipc-contract are safe.
import {
  EVENT_CHANNELS,
  isEventChannel,
  type EventChannel,
} from '@shared/event-channels';
import type { IpcResult } from '@shared/ipc-contract';
import type { Appearance } from '@shared/ipc-contract';
import type {
  AdapterRecord,
  DataControlSettings,
  DataDeletionResult,
  DataDeletionTarget,
  ExternalFlowConsent,
  ResumeAction,
  ResumeActResult,
  ProjectDeletionResult,
  Task,
  ThreadDeletionResult,
  Workspace,
  ResumeSnapshot,
} from '@shared/domain';
import type { UsageRange, UsageSummary } from '@shared/usage';
import type { RunOptions } from '@shared/agent-models';
import type { KnowledgeBridge } from '@shared/knowledge-contract';
import type { AutomationBridge } from '@shared/automation-contract';
import type { ConnectorBridge, SystemBridge } from '@shared/connector-contract';
import type { IntegrationsBridge } from '@shared/integrations-contract';
import type { ArtifactPreview, ChangedFileDiff, TaskDetails, WorkspaceChanges } from '@shared/task-view';
import type { AgentQuestionAnswers, AgentQuestionRequest, ApprovalRequest, AuditEvent, PermissionProfile } from '@shared/domain';
import type { CatalogEntryView, InstallOutcome } from '@shared/catalog';
import type { ChatBridge, ChatConversation } from '@shared/chat-contract';
import type { QueuedMessage, QueuedMessageMode } from '@shared/message-queue';
import type { IconBridge } from '@shared/icon-contract';
import type { GitHubBridge } from '@shared/github-contract';
import type { UpdateBridge } from '@shared/update-contract';
import type { ArtifactImageData, GeneratedArtifactSpec, GeneratedFile } from '@shared/generated-artifacts';
import type { FileBytes, FilePreview } from '@shared/file-preview';
import type { RemoteConductorBridge } from '@shared/remote-conductor';

// The preload bridge exposes exactly one namespaced object, `window.conductor`.
// It is the only surface the sandboxed renderer can reach: typed `invoke`
// wrappers over the allowlisted channels, and a single `on` subscription for
// redacted main -> renderer events. No `require`, no Node handle, no raw
// ipcRenderer is ever exposed.

/**
 * Invoke a validated main-process channel. The main side always replies with
 * an `IpcResult`; this helper unwraps success and throws a plain Error on the
 * typed failure so renderer callers can use normal try/catch.
 */
async function invoke<T>(channel: string, payload?: unknown): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, payload)) as IpcResult<T>;
  if (result.ok) {
    return result.value;
  }
  const error = new Error(result.error.message);
  error.name = `IpcError:${result.error.code}`;
  throw error;
}

const memory: KnowledgeBridge['memory'] = {
  search: (input) => invoke('memory.search',input), create: (input) => invoke('memory.create',input),
  inspect: (id) => invoke('memory.inspect',{id}), correct: (input) => invoke('memory.correct',input), delete: (id) => invoke('memory.delete',{id}),
};
const context: KnowledgeBridge['context'] = {
  list: (input) => invoke('context.list',input), create: (input) => invoke('context.create',input),
  inspect: (id) => invoke('context.inspect',{id}), correct: (input) => invoke('context.correct',input), delete: (id) => invoke('context.delete',{id}),
};
const workflows: AutomationBridge['workflows'] = {
  list:()=>invoke('workflow.list'),get:(input)=>invoke('workflow.get',input), save:(input)=>invoke('workflow.save',input),
  versions:(workflowId)=>invoke('workflow.versions',{workflowId}), history:(workflowId)=>invoke('workflow.history',{workflowId}),
  start:(input)=>invoke('workflow.start',input),test:(input)=>invoke('workflow.test',input),
};
const skills: AutomationBridge['skills'] = {
  list:()=>invoke('skill.list'),get:(skillId)=>invoke('skill.get',{skillId}),save:(input)=>invoke('skill.save',input),
  versions:(skillId)=>invoke('skill.versions',{skillId}),version:(input)=>invoke('skill.version',input),
  rollback:(input)=>invoke('skill.rollback',input),export:(input)=>invoke('skill.export',input),
  listBindings:(input)=>invoke('skill.binding.list',input),saveBinding:(input)=>invoke('skill.binding.save',input),
  setBindingStatus:(input)=>invoke('skill.binding.setStatus',input),removeBinding:(input)=>invoke('skill.binding.remove',input),
  listUsages:(input)=>invoke('skill.usage.list',input),
};
const connectors: ConnectorBridge = {
  list: () => invoke('connector.list'),
  createFolder: (input) => invoke('connector.createFolder', input),
  createEmail: (input) => invoke('connector.createEmail', input),
  createCalendar: (input) => invoke('connector.createCalendar', input),
  createSlack: (input) => invoke('connector.createSlack', input),
  authorize: (id) => invoke('connector.authorize', { id }),
  sync: (input) => invoke('connector.sync', input),
  revoke: (id) => invoke('connector.revoke', { id }),
  delete: (id) => invoke('connector.delete', { id }),
  items: (input) => invoke('connector.items', input),
};
const system: SystemBridge = {
  pickDirectory: (input) => invoke('system.pickDirectory', input),
};
const integrations: IntegrationsBridge = {
  agents: { list: () => invoke('agents.list'), models: (agentId, refresh) => invoke('agents.models', { agentId, ...(refresh ? { refresh: true } : {}) }) },
  secrets: { list: () => invoke('secret.list'), delete: (id) => invoke('secret.delete', { id }), create: (input) => invoke('secret.create', input), update: (input) => invoke('secret.update', input) },
  sandboxAgents: {
    list: () => invoke('agents.sandbox.list'),
    create: (input) => invoke('agents.sandbox.create', input),
    update: (input) => invoke('agents.sandbox.update', input),
    remove: (id) => invoke('agents.sandbox.remove', { id }),
    threads: () => invoke('agents.sandbox.threads'),
    groups: () => invoke('agents.group.list'),
    workspace: () => invoke('agents.workspace'),
    createGroup: (input) => invoke('agents.group.create', input),
    removeGroup: (id) => invoke('agents.group.remove', { id }),
    groupMessages: (groupId) => invoke('agents.group.messages', { groupId }),
    sendGroup: (input) => invoke('agents.group.send', input),
  },
  flows: {
    list: () => invoke('flows.list'),
    save: (input) => invoke('flows.save', input),
    remove: (id) => invoke('flows.remove', { id }),
    run: (id, input) => invoke('flows.run', { id, ...(input !== undefined ? { input } : {}) }),
    runs: (flowId) => invoke('flows.runs', { flowId }),
    stopRun: (runId) => invoke('flows.stop', { runId }),
    history: () => invoke('flows.history'),
    draft: (description) => invoke('flows.draft', { description }),
  },
  mail: {
    status: () => invoke('mail.status'),
    connect: (input) => invoke('mail.connect', input),
    disconnect: () => invoke('mail.disconnect'),
  },
  slack: {
    status: () => invoke('slack.status'),
    connect: (input) => invoke('slack.connect', input),
    disconnect: () => invoke('slack.disconnect'),
  },
  threadTiers: {
    get: () => invoke('threadTiers.get'),
    put: (key, pref) => invoke('threadTiers.put', { key, pref }),
    adopt: (local) => invoke('threadTiers.adopt', local),
  },
  phone: {
    status: () => invoke('phone.status'),
    start: () => invoke('phone.start'),
    newCode: () => invoke('phone.newCode'),
    signOut: () => invoke('phone.signOut'),
    stop: () => invoke('phone.stop'),
  },
  deviceChrome: {
    status: () => invoke('deviceChrome.status'),
    profiles: () => invoke('deviceChrome.profiles'),
    refresh: () => invoke('deviceChrome.refresh'),
    show: (url) => invoke('deviceChrome.show', url !== undefined ? { url } : undefined),
  },
  sandbox: {
    status: () => invoke('sandbox.status'),
    pull: () => invoke('sandbox.pull'),
    stop: (agentId) => invoke('sandbox.stop', { agentId }),
    clearBrowser: (agentId) => invoke('sandbox.clearBrowser', { agentId }),
    openViewer: (agentId) => invoke('sandbox.viewer', { agentId }),
    openGroupViewer: (groupId) => invoke('sandbox.groupViewer', { groupId }),
    openFlowViewer: (flowId) => invoke('sandbox.flowViewer', { flowId }),
  },
  mcp: {
    list: () => invoke('mcp.list'), discover: () => invoke('mcp.discover'), add: (input) => invoke('mcp.add', input),
    approve: (id) => invoke('mcp.approve', { id }), disable: (id) => invoke('mcp.disable', { id }),
    remove: (id) => invoke('mcp.remove', { id }), checkHealth: (id) => invoke('mcp.checkHealth', { id }),
    invoke: (input) => invoke('mcp.invoke', input),
    marketplace: (search) => invoke('mcp.marketplace', search ? { search } : undefined),
    install: (entryId) => invoke('mcp.install', { entryId }),
    startOAuth: (id) => invoke('mcp.oauth.start', { id }),
    completeOAuth: (id) => invoke('mcp.oauth.complete', { id }),
    cancelOAuth: (id) => invoke('mcp.oauth.cancel', { id }),
    setSecret: (input) => invoke('mcp.setSecret', input),
    clearSecret: (input) => invoke('mcp.clearSecret', input),
    cli: {
      overview: (options) => invoke('mcp.cli.overview', options?.sync === true ? { sync: true } : undefined),
      sync: () => invoke('mcp.cli.sync'),
      setAutoSync: (enabled) => invoke('mcp.cli.setAutoSync', { enabled }),
      add: (input) => invoke('mcp.cli.add', input),
      install: (input) => invoke('mcp.cli.install', input),
      remove: (input) => invoke('mcp.cli.remove', input),
      removeEverywhere: (key) => invoke('mcp.cli.removeEverywhere', { key }),
    },
  },
  remote: {
    list: () => invoke('remote.list'), add: (input) => invoke('remote.add', input), remove: (id) => invoke('remote.remove', { id }),
    setEnabled: (input) => invoke('remote.setEnabled', input), test: (id) => invoke('remote.test', { id }),
  },
  suggestions: {
    list: () => invoke('suggestion.list'), confirm: (input) => invoke('suggestion.confirm', input),
    dismiss: (id) => invoke('suggestion.dismiss', { id }), rules: () => invoke('suggestion.rules'),
    removeRule: (actionKind) => invoke('suggestion.removeRule', { actionKind }),
  },
  learning: {
    proposals: () => invoke('learning.proposals'), approve: (id) => invoke('learning.approve', { id }),
    reject: (id) => invoke('learning.reject', { id }), stats: () => invoke('learning.stats'),
    status: () => invoke('learning.status'), setConfig: (input) => invoke('learning.setConfig', input),
    runNow: () => invoke('learning.runNow'),
    purgeRoutingApprovals: () => invoke('learning.purgeRoutingApprovals', { confirmed: true }),
  },
  workingStyle: {
    config: () => invoke('workingStyle.config'),
    setProactive: (enabled) => invoke('workingStyle.setProactive', { enabled }),
    startInterview: () => invoke('workingStyle.startInterview'),
    proposals: () => invoke('workingStyle.proposals'),
    skills: () => invoke('workingStyle.skills'),
    approve: (input) => invoke('workingStyle.approve', input),
    reject: (id) => invoke('workingStyle.reject', { id }),
    edit: (input) => invoke('workingStyle.edit', input),
    setEnabled: (skillId, enabled) => invoke('workingStyle.setEnabled', { skillId, enabled }),
    remove: (skillId) => invoke('workingStyle.remove', { skillId }),
    runNow: () => invoke('workingStyle.runNow'),
    learn: (text) => invoke('workingStyle.learn', { text }),
  },
};
const attachment: AttachmentBridge = {
  pick: () => invoke('attachment.pick'),
  ingest: (input) => invoke('attachment.ingestPaths', input),
  ingestBytes: (input) => invoke('attachment.ingestBytes', input),
  preview: (id) => invoke('attachment.preview', { id }),
  thumbnail: (id) => invoke('attachment.thumbnail', { id }),
  discard: (id) => invoke('attachment.discard', { id }),
};

const chat: ChatBridge = {
  list: () => invoke('chat.list'),
  get: (threadId) => invoke('chat.get', { threadId }),
  send: (input) => invoke('chat.send', input),
  cancel: (threadId) => invoke('chat.cancel', { threadId }),
  delete: (threadId) => invoke('chat.delete', { threadId }),
  rename: (threadId, title) => invoke('chat.rename', { threadId, title }),
  fork: (threadId, messageId) => invoke('chat.fork', { threadId, messageId }),
  listSpaces: () => invoke('chat.listSpaces'),
  createSpace: (name) => invoke('chat.createSpace', { name }),
  renameSpace: (spaceId, name) => invoke('chat.renameSpace', { spaceId, name }),
  deleteSpace: (spaceId) => invoke('chat.deleteSpace', { spaceId }),
  setThreadSpace: (threadId, spaceId) => invoke('chat.setThreadSpace', { threadId, spaceId }),
  setSpaceIcon: (spaceId, icon) => invoke('chat.setSpaceIcon', { spaceId, icon }),
  mem0Health: () => invoke('chat.mem0Health'),
  mem0Test: (input) => invoke('chat.mem0Test', input),
  mem0Configure: (input) => invoke('chat.mem0Configure', input),
};

const icon: IconBridge = {
  generate: (input) => invoke('icon.generate', input),
};

function on(channel: 'chat.updated', handler: (payload: ChatConversation) => void): () => void;
function on(channel: EventChannel, handler: (payload: unknown) => void): () => void;
function on(channel: EventChannel, handler: ((payload: ChatConversation) => void) | ((payload: unknown) => void)): () => void {
  if (!isEventChannel(channel)) throw new Error(`Unknown event channel: ${String(channel)}`);
  const listener = (_event: IpcRendererEvent, payload: unknown): void => { (handler as (payload: unknown) => void)(payload); };
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

/**
 * Query accepted by the usage overview bridge. `range` mirrors the shared
 * `UsageRange` union; the main process validates it against
 * `UsageSummaryRequest` and rejects unknown values.
 */
export interface UsageSummaryQuery {
  range: UsageRange;
  workspaceId?: string;
  /** Set only by a manual refresh so the main process probes CLIs first. */
  refreshLimits?: boolean;
}

const github: GitHubBridge = {
  status: (workspaceId) => invoke('github.status', { workspaceId }),
  connect: (input) => invoke('github.connect', input),
  disconnect: (workspaceId) => invoke('github.disconnect', { workspaceId }),
  setAutoPr: (input) => invoke('github.setAutoPr', input),
  setBaseBranch: (input) => invoke('github.setBaseBranch', input),
  listPrs: (workspaceId) => invoke('github.listPrs', { workspaceId }),
  refreshPrs: (workspaceId) => invoke('github.refreshPrs', { workspaceId }),
  createPr: (input) => invoke('github.createPr', input),
  openPr: (url) => invoke('github.openPr', { url }),
  listIssues: (input) => invoke('github.listIssues', input),
  issueContext: (input) => invoke('github.issueContext', input),
  linkIssue: (input) => invoke('github.linkIssue', input),
  openIssue: (input) => invoke('github.openIssue', input),
  getPr: (input) => invoke('github.getPr', input),
  mergePr: (input) => invoke('github.mergePr', input),
  commentPr: (input) => invoke('github.commentPr', input),
  reviewPr: (input) => invoke('github.reviewPr', input),
  setPrState: (input) => invoke('github.setPrState', input),
};

const updates: UpdateBridge = {
  check: () => invoke('update.check'),
  install: () => invoke('update.install'),
};

const conductor = {
  github,
  updates,
  chat,
  icon,
  attachment,
  memory, context, workflows, skills, connectors, system, ...integrations,
  permissions: {
    getProfile: ():Promise<PermissionProfile> => invoke('permission.getProfile'),
    setProfile: (profile:PermissionProfile):Promise<PermissionProfile> => invoke('permission.setProfile',{profile}),
  },
  audit: {list: (input?:{limit?:number}):Promise<AuditEvent[]> => invoke('audit.list',input)},
  workspace: {
    active: ():Promise<string|null> => invoke('workspace.active'),
    list: (): Promise<Workspace[]> => invoke('workspace.list'),
    create: (input: { name: string; rootPath: string }): Promise<Workspace> =>
      invoke('workspace.create', input),
    select: (id: string): Promise<void> => invoke('workspace.select', { id }),
    /** Set (or clear, with null) a project's custom icon data URL. */
    setIcon: (id: string, icon: string | null): Promise<Workspace> => invoke('workspace.setIcon', { id, icon }),
    /** Delete a project and everything Conductor stored for it (not its files). */
    delete: (id: string): Promise<ProjectDeletionResult> => invoke('workspace.delete', { id, confirmed: true }),
    /** Uncommitted files in the project (or thread worktree) working tree. */
    changes: (workspaceId: string, taskId?: string): Promise<WorkspaceChanges> => invoke('workspace.changes', { workspaceId, ...(taskId ? { taskId } : {}) }),
    /** Unified diff for one changed file, capped and redacted by the main process. */
    fileDiff: (input: { workspaceId: string; path: string; taskId?: string }): Promise<ChangedFileDiff> => invoke('workspace.fileDiff', input),
    /** The project's files (relative paths), for @-mentions. */
    files: (workspaceId: string): Promise<string[]> => invoke('workspace.files', { workspaceId }),
  },
  usage: {
    /**
     * Extended usage overview for the selected range. `UsageSummary.clients`
     * carries every attached CLI and its session, daily, and weekly `limits`;
     * the legacy totals and breakdowns stay on the same response.
     */
    summary: (input: UsageSummaryQuery): Promise<UsageSummary> =>
      invoke<UsageSummary>('usage.summary', input),
  },
  settings: {
    get: (key: string): Promise<unknown> => invoke('settings.get', { key }),
    set: (input: {
      key: string;
      value: unknown;
      scope: 'global' | 'workspace';
    }): Promise<void> => invoke('settings.set', input),
  },
  artifacts: {
    /** Render an agent's artifact spec (pdf/document/presentation) into a real downloadable file. */
    generate: (spec: GeneratedArtifactSpec, images?: Record<string, ArtifactImageData>): Promise<GeneratedFile> =>
      invoke('artifact.generate', { spec, ...(images !== undefined ? { images } : {}) }),
    /** Paint an HTML/SVG diagram in an offscreen window; resolves to PNG bytes. */
    rasterize: (html: string): Promise<ArtifactImageData> => invoke('artifact.rasterize', { html }),
    /** Render a file's bytes for the in-app viewer: PDF pages, Word/Markdown text, archive listing. */
    preview: (fileName: string, dataBase64: string): Promise<FilePreview> => invoke('artifact.preview', { fileName, dataBase64 }),
    /** Render a file on this Mac that a reply links to (home or temp folder only). */
    previewLocal: (path: string): Promise<FilePreview & { fileName: string }> => invoke('artifact.previewLocal', { path }),
  },
  task: {
    list: (input?:{workspaceId?:string;limit?:number}):Promise<Task[]> => invoke('task.list',input),
    details: (id:string):Promise<TaskDetails> => invoke('task.details',{id}),
    readArtifact: (input:{taskId:string;artifactId:string}):Promise<ArtifactPreview> => invoke('task.readArtifact',input),
    /** The bytes of a file a task produced, to view or download. */
    artifactFile: (input:{taskId:string;artifactId:string}):Promise<FileBytes> => invoke('task.artifactFile',input),
    retry: (id:string):Promise<void> => invoke('task.retry',{id}),
    thread: (threadId:string):Promise<Task[]> => invoke('task.thread',{threadId}),
    /** A thread as Markdown, to reference it from another conversation. */
    transcript: (threadId:string):Promise<{title:string;markdown:string}> => invoke('task.transcript',{threadId}),
    /** Delete a thread and everything stored for its messages (not project files). */
    deleteThread: (threadId:string):Promise<ThreadDeletionResult> => invoke('task.deleteThread',{threadId,confirmed:true}),
    /** Rename a thread; resolves to its root task carrying the new title. */
    renameThread: (threadId:string,title:string):Promise<Task> => invoke('task.renameThread',{threadId,title}),
    create: (input: {
      /** Omitted = no project (the hidden General workspace). */
      workspaceId?: string;
      objective: string;
      acceptanceCriteria?: string[];
      parentTaskId?: string;
      /** Start a new thread forked from this task: it carries the turns up to and including it. */
      forkFromTaskId?: string;
      agentId?: string;
      /** Plan mode: `agentId` plans, and the plan's tasks run on their agents. */
      plan?: boolean;
      /** Model/effort choices; omitted means Auto (by difficulty). */
      runOptions?: RunOptions;
      /** Start a new thread run by this sandbox agent. */
      sandboxAgentId?: string;
    }): Promise<Task> => invoke('task.create', input),
    cancel: (id: string): Promise<void> => invoke('task.cancel', { id }),
    /** Send a message while this task is working: steer it or queue behind it. */
    enqueue: (input: {
      taskId: string; objective: string; mode: QueuedMessageMode;
      acceptanceCriteria?: string[]; agentId?: string; runOptions?: RunOptions; attachmentIds?: string[];
    }): Promise<QueuedMessage> => invoke('task.enqueue', input),
    queueList: (threadId: string): Promise<QueuedMessage[]> => invoke('task.queueList', { threadId }),
    queueCancel: (id: string): Promise<void> => invoke('task.queueCancel', { id }),
    get: (id: string): Promise<Task> => invoke('task.get', { id }),
    listActive: (): Promise<Task[]> => invoke('task.listActive'),
  },
  resume: {
    snapshot: (): Promise<ResumeSnapshot> => invoke('resume.snapshot'),
    act: (input: {
      taskId: string;
      action: ResumeAction;
      /**
       * Explicit user confirmation. Required for a resume that would
       * re-execute a consequential action (Requirement 8.7) and for any
       * discard (Requirement 8.8); without it the main process returns a
       * `confirmation_required` result and performs no action.
       */
      confirmed?: boolean;
    }): Promise<ResumeActResult> => invoke('resume.act', input),
  },
  question: {
    list: (): Promise<AgentQuestionRequest[]> => invoke('question.list'),
    answer: (input: { id: string; answers: AgentQuestionAnswers }): Promise<void> => invoke('question.answer', input),
  },
  approval: {
    list: ():Promise<ApprovalRequest[]> => invoke('approval.list'),
    resolve: (input: {
      approvalId: string;
      decision: 'approved' | 'denied';
      remember?: boolean;
    }): Promise<void> => invoke('approval.resolve', input),
  },
  registry: {
    listAdapters: (): Promise<AdapterRecord[]> =>
      invoke('registry.listAdapters'),
  },
  cliCatalog: {
    list: (): Promise<CatalogEntryView[]> => invoke('cli.catalog.list'),
    rescan: (): Promise<CatalogEntryView[]> => invoke('cli.catalog.rescan'),
    installCommand: (entryId: string): Promise<string> =>
      invoke('cli.catalog.installCommand', { entryId }),
    install: (input: {
      entryId: string;
      confirmed: boolean;
    }): Promise<InstallOutcome> => invoke('cli.catalog.install', input),
  },
  theme: {
    // The current macOS appearance resolved by `nativeTheme`. Changes arrive
    // over the `theme.changed` event channel (subscribe via `on`).
    get: (): Promise<Appearance> => invoke('theme.get'),
  },
  remoteConductor: {
    status: () => invoke('remoteConductor.status'),
    connect: (input) => invoke('remoteConductor.connect', input),
    connectSaved: (id) => invoke('remoteConductor.connectSaved', { id }),
    disconnect: () => invoke('remoteConductor.disconnect'),
    remove: (id) => invoke('remoteConductor.remove', { id }),
    update: (input) => invoke('remoteConductor.update', input),
    provisionStart: (input) => invoke('remoteConductor.provisionStart', input),
    provisionStatus: (id) => invoke('remoteConductor.provisionStatus', { id }),
    provisionCancel: (id) => invoke('remoteConductor.provisionCancel', { id }),
    cliAuthStart: (input) => invoke('remoteConductor.cliAuthStart', input),
    cliAuthStatus: (id) => invoke('remoteConductor.cliAuthStatus', { id }),
    cliAuthSend: (id, input) => invoke('remoteConductor.cliAuthSend', { id, input }),
    cliAuthCancel: (id) => invoke('remoteConductor.cliAuthCancel', { id }),
    cliStatus: (input) => invoke('remoteConductor.cliStatus', input),
    syncMcp: (id) => invoke('remoteConductor.syncMcp', { id }),
    linkSharedMemory: (id) => invoke('remoteConductor.linkSharedMemory', { id }),
    delegateProject: (input) => invoke('remoteConductor.delegateProject', input),
    pullProject: (input) => invoke('remoteConductor.pullProject', input),
    delegateAgent: (input) => invoke('remoteConductor.delegateAgent', input),
    delegateChat: (input) => invoke('remoteConductor.delegateChat', input),
    getDelegations: () => invoke('remoteConductor.getDelegations'),
    setDelegation: (key, hostId) => invoke('remoteConductor.setDelegation', { key, hostId }),
    sandboxStatus: () => invoke('remoteConductor.sandboxStatus'),
    sandboxStop: (hostId, agentId) => invoke('remoteConductor.sandboxStop', { hostId, agentId }),
    sandboxClearBrowser: (hostId, agentId) => invoke('remoteConductor.sandboxClearBrowser', { hostId, agentId }),
    sandboxWatch: (hostId, agentId, label) => invoke('remoteConductor.sandboxWatch', { hostId, agentId, ...(label !== undefined ? { label } : {}) }),
    credsStatus: (id) => invoke('remoteConductor.credsStatus', { id }),
    credsSetSlack: (input) => invoke('remoteConductor.credsSetSlack', input),
    credsClearSlack: (id) => invoke('remoteConductor.credsClearSlack', { id }),
    credsSetMail: (input) => invoke('remoteConductor.credsSetMail', input),
    credsClearMail: (id) => invoke('remoteConductor.credsClearMail', { id }),
  } satisfies RemoteConductorBridge,
  dataControl: {
    // User-configurable data-control settings (retention, indexing, sync),
    // local-first by default (Requirement 21.2, 21.5).
    getSettings: (): Promise<DataControlSettings> =>
      invoke('dataControl.getSettings'),
    setSettings: (
      input: Partial<DataControlSettings>,
    ): Promise<DataControlSettings> => invoke('dataControl.setSettings', input),
    // Per-provider consent gating external data flows (Requirement 21.4, 21.5).
    listConsents: (): Promise<ExternalFlowConsent[]> =>
      invoke('dataControl.listConsents'),
    grantConsent: (provider: string): Promise<ExternalFlowConsent> =>
      invoke('dataControl.grantConsent', { provider }),
    revokeConsent: (provider: string): Promise<void> =>
      invoke('dataControl.revokeConsent', { provider }),
    // Delete stored data and surface the completion confirmation (Req 21.3).
    delete: (target: DataDeletionTarget): Promise<DataDeletionResult> =>
      invoke('dataControl.delete', { target }),
    // External-flow indicators arrive over the `dataflow.external` event
    // channel; subscribe via `on('dataflow.external', ...)`.
  },
  /**
   * Subscribe to a redacted main -> renderer event. Unknown channels are
   * rejected here so the renderer cannot listen on arbitrary IPC names.
   * Returns an unsubscribe function.
   */
  on,
} as const;

// Freeze the surface so renderer code cannot monkey-patch the bridge.
for (const channel of EVENT_CHANNELS) {
  void channel;
}

contextBridge.exposeInMainWorld('conductor', conductor);

export type ConductorBridge = typeof conductor;
