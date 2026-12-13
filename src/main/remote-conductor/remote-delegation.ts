import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AttachmentIngestResult } from '@shared/attachments';
import type { ChatConversation } from '@shared/chat-contract';
import type { CloudHostSandboxStatus } from '@shared/remote-conductor';
import type { SandboxStatus } from '@shared/sandbox-agents';
import type { Task } from '@shared/domain';
import type { FlowRun } from '@shared/agent-flows';
import type { AttachmentService } from '../attachments/attachment-service';
import type { Store } from '../db/types';
import type { WorkspaceService } from '../domain/workspace-service';
import type { SandboxAgentService } from '../sandbox/sandbox-agents';
import type { AgentFlowService } from '../sandbox/flow-service';
import type { WorkflowEngine } from '../orchestrator/workflow-engine';
import type { Orchestrator } from '../orchestrator/orchestrator';
import type { TaskStateMachine } from '../orchestrator/state-machine';
import type { ChatService } from '../domain/chat-service';
import type { Mem0Client } from '../domain/mem0-client';
import type { MemoryEngine } from '../domain/memory-engine';
import type { DiskManagedStorage } from '../storage/managed-storage';
import type { IpcChatEventEmitter } from '../ipc/register-chat';
import type { IpcTaskEventEmitter } from '../ipc/task-event-emitter';
import { agentVolume, browserVolume, SHARED_VOLUME } from '../sandbox/sandbox-manager';
import { openRemoteSandboxViewer } from '../sandbox/sandbox-viewer';
import { shellQuote } from '../adapters/ssh-transport';
import { responseText } from '../adapters/objective-cli-adapter';
import { buildSshArgs, type SshTarget } from './ssh-provisioner';
import type { RemoteConductorService } from './remote-conductor-service';

// Delegating work from your Local Conductor UI to a remote Cloud host (without
// switching the entire UI over):
//   - Shared Memory: points local Mem0 at the Cloud host's `/api/mem0` proxy so
//     both machines share live vector memory (personal, space, project, agent).
//   - Project delegation: syncs project files over SSH + mirrors project
//     memories + starts the task on the Cloud host (with 1-click pull-back).
//   - Agent delegation: mirrors the SandboxAgent definition + streams Docker
//     named volumes (agent workspace, shared volume / memory.md, browser profile)
//     over SSH + starts the agent task on the Cloud host.
//   - Space / Chat delegation: ensures the Space exists on the Cloud host +
//     mirrors space/personal memories & recent chat history + sends on Cloud.

const PROJECT_TAR_EXCLUDES = [
  '--exclude=node_modules',
  '--exclude=.next',
  '--exclude=dist',
  '--exclude=out',
  '--exclude=target',
  '--exclude=.venv',
  '--exclude=__pycache__',
  '--exclude=.DS_Store',
];

export interface DelegationDeps {
  dataDir: string;
  store: Store;
  workspaces: WorkspaceService;
  sandboxAgents: SandboxAgentService;
  flows: AgentFlowService;
  workflows: WorkflowEngine;
  orchestrator: Orchestrator;
  stateMachine: TaskStateMachine;
  chat: ChatService;
  chatEvents: IpcChatEventEmitter;
  taskEvents: IpcTaskEventEmitter;
  mem0: Mem0Client;
  memory: MemoryEngine;
  attachments: AttachmentService;
  storage?: DiskManagedStorage;
  remoteConductor: RemoteConductorService;
  checkCliStatus?: (target: { sshHost: string; sshPort?: number | undefined; sshKeyPath?: string | undefined }) => Promise<Array<{ cli: string; installed: boolean; signedIn: boolean }>>;
  sshPath?: string;
  tarPath?: string;
  dockerPath?: string;
}

export interface SlackReplyHandoff {
  threadTs: string;
  statusMessageTs?: string | undefined;
  triggerMessageTs?: string | undefined;
  agentName: string;
}

export interface DelegationResult {
  kind: 'project' | 'agent' | 'chat';
  hostId: string;
  hostName: string;
  hostUrl: string;
  remoteId: string;
  syncedItems: string[];
}

export class RemoteDelegationService {
  private readonly sshPath: string;
  private readonly tarPath: string;
  private readonly dockerPath: string;
  private readonly targetsFile: string;
  private readonly remoteThreadsFile: string;
  private targets: Record<string, string> = {};
  /** Maps local chat threadId -> remote chat threadId per host so follow-ups stay in one remote thread. */
  private readonly remoteChatThreads = new Map<string, string>();
  /** Persisted map `${hostId}:${localThreadId}` -> last remote taskId so Cloud follow-ups chain via `parentTaskId` without resending thread history. */
  private remoteTaskThreads: Record<string, string> = {};
  /** Maps local delegated taskId -> remote Cloud task handle so cancellation/steering can stop the remote run. */
  private readonly activeRemoteTasks = new Map<string, { hostId: string; remoteTaskId?: string }>();
  /** Short cache of whether a Cloud host has Slack configured (for sleep-proof Cloud-side Slack streaming). */
  private readonly remoteSlackCache = new Map<string, { configured: boolean; checkedAt: number }>();

  constructor(private readonly deps: DelegationDeps) {
    this.sshPath = deps.sshPath ?? '/usr/bin/ssh';
    this.tarPath = deps.tarPath ?? '/usr/bin/tar';
    this.dockerPath = deps.dockerPath ?? 'docker';
    this.targetsFile = join(deps.dataDir, 'delegation-targets.json');
    this.remoteThreadsFile = join(deps.dataDir, 'remote-task-threads.json');
    this.loadTargets();
    this.loadRemoteTaskThreads();
  }

  getDelegations(): Record<string, string> {
    return { ...this.targets };
  }

  setDelegation(key: string, hostId: string | null): Record<string, string> {
    if (hostId === null || hostId.trim() === '') {
      delete this.targets[key];
    } else {
      this.targets[key] = hostId.trim();
    }
    this.saveTargets();
    return this.getDelegations();
  }

  /** Return the first delegated Cloud hostId matching any of the candidate entity keys. */
  resolveHost(keys: Array<string | undefined>): string | undefined {
    const validHosts = new Set(this.deps.remoteConductor.status().profiles.map((p) => p.id));
    for (const key of keys) {
      if (key === undefined) continue;
      const hostId = this.targets[key];
      if (hostId !== undefined && validHosts.has(hostId)) return hostId;
    }
    return undefined;
  }

  private loadTargets(): void {
    if (!existsSync(this.targetsFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.targetsFile, 'utf8')) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim() !== '') clean[k] = v.trim();
        }
        this.targets = clean;
      }
    } catch { /* start clean */ }
  }

  private saveTargets(): void {
    mkdirSync(dirname(this.targetsFile), { recursive: true, mode: 0o700 });
    const tmp = `${this.targetsFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.targets, null, 2), { mode: 0o600 });
    renameSync(tmp, this.targetsFile);
  }

  private loadRemoteTaskThreads(): void {
    if (!existsSync(this.remoteThreadsFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.remoteThreadsFile, 'utf8')) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const clean: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim() !== '') clean[k] = v.trim();
        }
        this.remoteTaskThreads = clean;
      }
    } catch { /* start clean */ }
  }

  private setRemoteTaskThread(key: string, remoteTaskId: string): void {
    delete this.remoteTaskThreads[key];
    this.remoteTaskThreads[key] = remoteTaskId;
    const keys = Object.keys(this.remoteTaskThreads);
    if (keys.length > 500) {
      for (const old of keys.slice(0, keys.length - 500)) delete this.remoteTaskThreads[old];
    }
    try {
      mkdirSync(dirname(this.remoteThreadsFile), { recursive: true, mode: 0o700 });
      const tmp = `${this.remoteThreadsFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.remoteTaskThreads, null, 2), { mode: 0o600 });
      renameSync(tmp, this.remoteThreadsFile);
    } catch { /* best effort */ }
  }

  /** Point local Mem0 at the Cloud host's `/api/mem0` proxy so Local & Cloud share live memory. */
  async linkSharedMemory(hostId: string): Promise<{ ok: boolean; url: string; detail?: string }> {
    const creds = this.deps.remoteConductor.getCredentials(hostId);
    const mem0Url = `${creds.url}/api/mem0`;
    const check = await this.deps.mem0.test({ url: mem0Url, apiKey: creds.token });
    if (!check.ok) {
      return { ok: false, url: mem0Url, ...(check.detail !== undefined ? { detail: check.detail } : {}) };
    }
    this.deps.mem0.configure({ url: mem0Url, apiKey: creds.token });
    void this.deps.memory.synchronize().catch(() => undefined);
    return { ok: true, url: mem0Url };
  }

  /** Clear cached Slack readiness for a Cloud host (called when remote Slack credentials change). */
  invalidateRemoteSlackCache(hostId: string): void {
    this.remoteSlackCache.delete(hostId);
  }

  /** Check whether a Cloud host has Slack configured so it can stream & finalize Slack replies directly. */
  async hasRemoteSlack(hostId: string): Promise<boolean> {
    const hit = this.remoteSlackCache.get(hostId);
    if (hit !== undefined && Date.now() - hit.checkedAt < 60_000) return hit.configured;
    try {
      const status = await this.deps.remoteConductor.callHost<{ configured?: boolean }>(hostId, 'slack.status');
      const configured = status?.configured === true;
      this.remoteSlackCache.set(hostId, { configured, checkedAt: Date.now() });
      return configured;
    } catch {
      return false;
    }
  }

  /** Upload locally-ingested attachments to a remote Cloud host and return their remote ids. */
  private async uploadAttachmentsToHost(
    hostId: string,
    attachmentIds: readonly string[] | undefined,
  ): Promise<string[]> {
    if (attachmentIds === undefined || attachmentIds.length === 0) return [];
    const remoteIds: string[] = [];
    try {
      for (const localId of attachmentIds) {
        const { ref, bytes } = this.deps.attachments.read(localId);
        const isDocument = ref.kind === 'pdf' || ref.kind === 'docx' || ref.kind === 'doc' || ref.kind === 'archive';
        const result = await this.deps.remoteConductor.callHost<AttachmentIngestResult>(hostId, 'attachment.ingestBytes', {
          name: ref.name,
          mimeType: ref.mimeType,
          bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          ...(isDocument ? { allowDocuments: true } : {}),
        });
        const uploaded = result.attachments[0];
        if (uploaded === undefined) {
          const reason = result.rejected[0]?.message ?? 'The remote host rejected the attachment.';
          throw new Error(`Could not send attachment "${ref.name}" to Cloud: ${reason}`);
        }
        remoteIds.push(uploaded.id);
      }
    } catch (error) {
      // No message has been sent yet. Remove the unbound drafts from this batch.
      await Promise.allSettled(remoteIds.map(id =>
        this.deps.remoteConductor.callHost(hostId, 'attachment.discard', { id })));
      throw error;
    }
    return remoteIds;
  }

  /** Delegate a project / work thread with all project files & memories to a Cloud host. */
  async delegateProjectTask(input: {
    hostId: string;
    workspaceId: string;
    objective?: string | undefined;
    threadId?: string | undefined;
    excludeTaskId?: string | undefined;
    agentId?: string | undefined;
    plan?: boolean | undefined;
    runOptions?: unknown;
    attachmentIds?: readonly string[] | undefined;
    slackReply?: SlackReplyHandoff | undefined;
  }): Promise<DelegationResult> {
    const creds = this.deps.remoteConductor.getCredentials(input.hostId);
    const workspace = this.deps.workspaces.get(input.workspaceId);
    if (workspace === undefined) throw new Error('Project not found.');
    const syncedItems: string[] = [];

    // 1. Sync project files over SSH if SSH coordinates are configured
    const safeId = workspace.id.replace(/[^a-zA-Z0-9_-]/g, '');
    let remoteRoot = `~/conductor-delegated/projects/${safeId}`;
    if (creds.sshHost !== undefined && existsSync(workspace.rootPath)) {
      const target: SshTarget = { sshHost: creds.sshHost, sshPort: creds.sshPort, sshKeyPath: creds.sshKeyPath };
      remoteRoot = await this.syncDirectoryToRemote(target, workspace.rootPath, `$HOME/conductor-delegated/projects/${safeId}`);
      syncedItems.push(`Project files (${workspace.name})`);
    }

    // 2. Ensure matching workspace exists on the remote Cloud Conductor
    const remoteWsList = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string; rootPath: string }>>(input.hostId, 'workspace.list');
    let remoteWs = remoteWsList.find((w) => w.rootPath === remoteRoot || w.name === workspace.name);
    if (remoteWs === undefined) {
      remoteWs = await this.deps.remoteConductor.callHost<{ id: string; name: string; rootPath: string }>(input.hostId, 'workspace.create', {
        name: workspace.name,
        rootPath: remoteRoot,
      });
    }

    // 3. Mirror project memories to the remote workspace
    const memCount = await this.mirrorMemoriesToRemote(input.hostId, workspace.id, remoteWs.id);
    if (memCount > 0) syncedItems.push(`${memCount} project memor${memCount === 1 ? 'y' : 'ies'}`);

    // 4. Only create a remote thread turn if carrying over an existing thread history or explicit objective.
    //    Chain onto `parentTaskId` when this thread already exists on the Cloud host so we never resend
    //    the entire thread history on every turn.
    const threadKey = input.threadId !== undefined ? `${input.hostId}:${input.threadId}` : undefined;
    const remoteParentTaskId = threadKey !== undefined ? this.remoteTaskThreads[threadKey] : undefined;
    const history = remoteParentTaskId === undefined && input.threadId !== undefined
      ? this.threadContextPrefix(input.threadId, input.excludeTaskId)
      : '';
    const extra = input.objective?.trim() ?? '';
    const combined = [history, extra].filter(Boolean).join('\n\n');
    let remoteId = remoteWs.id;
    if (combined !== '') {
      const remoteAttachmentIds = await this.uploadAttachmentsToHost(input.hostId, input.attachmentIds);
      const created = await this.deps.remoteConductor.callHost<{ id: string }>(input.hostId, 'task.create', {
        workspaceId: remoteWs.id,
        objective: combined,
        ...(remoteParentTaskId !== undefined ? { parentTaskId: remoteParentTaskId } : {}),
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        ...(input.plan === true ? { plan: true } : {}),
        ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
        ...(remoteAttachmentIds.length > 0 ? { attachmentIds: remoteAttachmentIds } : {}),
        ...(input.slackReply !== undefined ? { slackReply: input.slackReply } : {}),
      });
      remoteId = created.id;
      if (threadKey !== undefined) this.setRemoteTaskThread(threadKey, created.id);
      if (history !== '') syncedItems.push('thread history');
    }

    return {
      kind: 'project',
      hostId: creds.id,
      hostName: creds.name,
      hostUrl: creds.url,
      remoteId,
      syncedItems,
    };
  }

  /** Pull modified project files back from the Cloud host to the local workspace directory. */
  async pullDelegatedProject(input: { hostId: string; workspaceId: string }): Promise<{ ok: true; localPath: string }> {
    const creds = this.deps.remoteConductor.getCredentials(input.hostId);
    if (creds.sshHost === undefined) throw new Error('This remote host has no SSH target configured.');
    const workspace = this.deps.workspaces.get(input.workspaceId);
    if (workspace === undefined) throw new Error('Project not found.');
    const safeId = workspace.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const target: SshTarget = { sshHost: creds.sshHost, sshPort: creds.sshPort, sshKeyPath: creds.sshKeyPath };
    await this.syncDirectoryFromRemote(target, `$HOME/conductor-delegated/projects/${safeId}`, workspace.rootPath);
    return { ok: true, localPath: workspace.rootPath };
  }

  /** Delegate a Sandbox Agent with its definition + Docker memory/shared/browser volumes. */
  async delegateAgentTask(input: {
    hostId: string;
    sandboxAgentId: string;
    objective?: string | undefined;
    threadId?: string | undefined;
    excludeTaskId?: string | undefined;
    agentId?: string | undefined;
    runOptions?: unknown;
    attachmentIds?: readonly string[] | undefined;
    slackReply?: SlackReplyHandoff | undefined;
  }): Promise<DelegationResult> {
    const creds = this.deps.remoteConductor.getCredentials(input.hostId);
    const localAgent = this.deps.sandboxAgents.get(input.sandboxAgentId);
    if (localAgent === undefined) throw new Error('Agent not found.');
    const syncedItems: string[] = [];
    const threadKey = input.threadId !== undefined ? `${input.hostId}:${input.threadId}` : undefined;
    const remoteParentTaskId = threadKey !== undefined ? this.remoteTaskThreads[threadKey] : undefined;

    // 1. Mirror SandboxAgent definition on the Cloud host (preferring CLIs that are signed in on that host)
    let orderedClis = localAgent.clis;
    if (creds.sshHost !== undefined && this.deps.checkCliStatus !== undefined && localAgent.clis.length > 1) {
      const cliStates = await this.deps.checkCliStatus({
        sshHost: creds.sshHost,
        ...(creds.sshPort !== undefined ? { sshPort: creds.sshPort } : {}),
        ...(creds.sshKeyPath !== undefined ? { sshKeyPath: creds.sshKeyPath } : {}),
      }).catch(() => []);
      const authed = new Set(cliStates.filter((s) => s.signedIn).map((s) => s.cli));
      if (authed.size > 0) {
        const signedIn = localAgent.clis.filter((c) => authed.has(c));
        const rest = localAgent.clis.filter((c) => !authed.has(c));
        if (signedIn.length > 0) orderedClis = [...signedIn, ...rest];
      }
    }
    const remoteAgents = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string }>>(input.hostId, 'agents.sandbox.list');
    let remoteAgent = remoteAgents.find((a) => a.name.toLowerCase() === localAgent.name.toLowerCase());
    const agentPayload = {
      name: localAgent.name,
      description: localAgent.description,
      instructions: localAgent.instructions,
      clis: orderedClis,
      ...(localAgent.models !== undefined ? { models: localAgent.models } : {}),
      tools: localAgent.tools,
      approval: localAgent.approval,
      color: localAgent.color,
      icon: localAgent.icon ?? '',
    };
    if (remoteAgent === undefined) {
      remoteAgent = await this.deps.remoteConductor.callHost<{ id: string; name: string }>(input.hostId, 'agents.sandbox.create', agentPayload);
    } else {
      remoteAgent = await this.deps.remoteConductor.callHost<{ id: string; name: string }>(input.hostId, 'agents.sandbox.update', { id: remoteAgent.id, ...agentPayload });
    }
    syncedItems.push(`Agent definition (${localAgent.name})`);

    // 2. Stream Docker named volumes on initial delegation (skip on follow-ups in the same remote thread
    //    so we don't overwrite files/browser state the Cloud agent created in earlier turns).
    if (creds.sshHost !== undefined && remoteParentTaskId === undefined) {
      const target: SshTarget = { sshHost: creds.sshHost, sshPort: creds.sshPort, sshKeyPath: creds.sshKeyPath };
      const volumePairs: Array<[string, string, string]> = [
        [agentVolume(localAgent.id), agentVolume(remoteAgent.id), 'agent workspace volume'],
        [SHARED_VOLUME, SHARED_VOLUME, 'shared memory volume'],
        [browserVolume(localAgent.id), browserVolume(remoteAgent.id), 'browser profile volume'],
      ];
      for (const [srcVol, dstVol, label] of volumePairs) {
        const transferred = await this.syncDockerVolumeToRemote(target, srcVol, dstVol).catch(() => false);
        if (transferred) syncedItems.push(label);
      }
    }

    // 3. Only launch a task if an objective was explicitly provided; otherwise agent + volumes are ready on Cloud.
    //    When continuing a delegated thread, pass `parentTaskId` so the Cloud host resumes the same
    //    thread & provider session; if no remote parent is known yet (e.g. after a restart or mid-thread
    //    `/delegate`), prepend prior local turns + assistant replies so the agent keeps full context.
    let remoteId = remoteAgent.id;
    const rawObjective = input.objective?.trim() ?? '';
    if (rawObjective !== '') {
      const history = remoteParentTaskId === undefined && input.threadId !== undefined
        ? this.threadContextPrefix(input.threadId, input.excludeTaskId)
        : '';
      const objective = [history, rawObjective].filter(Boolean).join('\n\n');
      const remoteAttachmentIds = await this.uploadAttachmentsToHost(input.hostId, input.attachmentIds);
      const created = await this.deps.remoteConductor.callHost<{ id: string }>(input.hostId, 'task.create', {
        ...(remoteParentTaskId !== undefined ? { parentTaskId: remoteParentTaskId } : { sandboxAgentId: remoteAgent.id }),
        objective,
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
        ...(remoteAttachmentIds.length > 0 ? { attachmentIds: remoteAttachmentIds } : {}),
        ...(input.slackReply !== undefined ? { slackReply: input.slackReply } : {}),
      });
      remoteId = created.id;
      if (threadKey !== undefined) this.setRemoteTaskThread(threadKey, created.id);
      if (history !== '') syncedItems.push('thread history');
    }

    return {
      kind: 'agent',
      hostId: creds.id,
      hostName: creds.name,
      hostUrl: creds.url,
      remoteId,
      syncedItems,
    };
  }

  /** Delegate a Space / Casual Chat with its space, memories, and existing thread history (or start fresh if new). */
  async delegateSpaceChat(input: {
    hostId: string;
    message?: string | undefined;
    threadId?: string | undefined;
    spaceId?: string | undefined;
    agentId?: string | undefined;
  }): Promise<DelegationResult> {
    const creds = this.deps.remoteConductor.getCredentials(input.hostId);
    const syncedItems: string[] = [];

    // 1. Ensure matching Space exists on remote Cloud Conductor (if this chat is in a space)
    let remoteSpaceId: string | undefined;
    const localSpaces = this.deps.chat.listSpaces();
    const localThread = input.threadId !== undefined ? (() => { try { return this.deps.chat.get(input.threadId); } catch { return undefined; } })() : undefined;
    const resolvedSpaceId = input.spaceId ?? localThread?.thread.spaceId ?? undefined;
    const localSpace = resolvedSpaceId !== undefined ? localSpaces.find((s) => s.id === resolvedSpaceId) : undefined;
    if (localSpace !== undefined) {
      const remoteSpaces = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string }>>(input.hostId, 'chat.listSpaces');
      let remoteSpace = remoteSpaces.find((s) => s.name.toLowerCase() === localSpace.name.toLowerCase());
      if (remoteSpace === undefined) {
        remoteSpace = await this.deps.remoteConductor.callHost<{ id: string; name: string }>(input.hostId, 'chat.createSpace', { name: localSpace.name });
      }
      remoteSpaceId = remoteSpace.id;
      syncedItems.push(`Space (${localSpace.name})`);
    }

    // 2. Mirror personal / space memories to the remote host
    const memCount = await this.mirrorMemoriesToRemote(input.hostId, undefined, undefined);
    if (memCount > 0) syncedItems.push(`${memCount} shared memor${memCount === 1 ? 'y' : 'ies'}`);

    // 3. If delegating an existing thread with messages, send its history; if new, leave it as a fresh thread
    let remoteId = remoteSpaceId ?? creds.id;
    const extra = input.message?.trim() ?? '';
    if (localThread !== undefined && localThread.messages.length > 0) {
      const recent = localThread.messages.slice(-12).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 700)}`).join('\n\n');
      const rawContent = `Prior conversation:\n${recent}${extra !== '' ? `\n\n${extra}` : ''}`;
      const content = rawContent.slice(0, 9_800);
      const sent = await this.deps.remoteConductor.callHost<{ thread: { id: string } }>(input.hostId, 'chat.send', {
        content,
        ...(remoteSpaceId !== undefined ? { spaceId: remoteSpaceId } : {}),
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      });
      remoteId = sent.thread.id;
      syncedItems.push(`${Math.min(12, localThread.messages.length)} prior messages`);
    } else if (extra !== '') {
      const sent = await this.deps.remoteConductor.callHost<{ thread: { id: string } }>(input.hostId, 'chat.send', {
        content: extra.slice(0, 9_800),
        ...(remoteSpaceId !== undefined ? { spaceId: remoteSpaceId } : {}),
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      });
      remoteId = sent.thread.id;
    } else {
      syncedItems.push('ready for new thread on Cloud');
    }

    return {
      kind: 'chat',
      hostId: creds.id,
      hostName: creds.name,
      hostUrl: creds.url,
      remoteId,
      syncedItems,
    };
  }

  // ---- transparent Cloud execution into Local UI ------------------------------

  /**
   * Execute a `chat.send` on a Cloud host while keeping the conversation,
   * messages, and streaming updates right inside the Local Conductor UI.
   */
  runDelegatedChat(
    hostId: string,
    input: {
      threadId?: string | undefined;
      spaceId?: string | undefined;
      content: string;
      agentId?: string | undefined;
      runOptions?: unknown;
      attachments?: readonly string[] | undefined;
    },
  ): ChatConversation {
    const creds = this.deps.remoteConductor.getCredentials(hostId);
    const attachmentIds = input.attachments ?? [];
    this.deps.attachments.validate(attachmentIds);
    const db = this.deps.store.db;
    const now = new Date().toISOString();
    const previous = input.threadId !== undefined ? (() => { try { return this.deps.chat.get(input.threadId); } catch { return undefined; } })() : undefined;
    const threadId = previous?.thread.id ?? input.threadId ?? randomUUID();
    const effectiveSpaceId = previous?.thread.spaceId ?? input.spaceId ?? null;
    const placeholderTitle = input.content.trim().slice(0, 60) || 'New chat';
    const agentLabel = input.agentId ?? `cloud:${creds.name}`;
    const userId = randomUUID();
    const assistantId = randomUUID();

    this.deps.store.transaction(() => {
      if (previous === undefined) {
        db.prepare('INSERT INTO chat_threads(id,title,agent_id,created_at,updated_at,space_id) VALUES(?,?,?,?,?,?)')
          .run(threadId, placeholderTitle, agentLabel, now, now, effectiveSpaceId);
      } else {
        db.prepare('UPDATE chat_threads SET updated_at=? WHERE id=?').run(now, threadId);
      }
      const insert = db.prepare('INSERT INTO chat_messages(id,thread_id,role,content,status,created_at) VALUES(?,?,?,?,?,?)');
      insert.run(userId, threadId, 'user', input.content, 'complete', now);
      if (attachmentIds.length > 0) this.deps.attachments.linkChat(userId, attachmentIds);
      insert.run(assistantId, threadId, 'assistant', '', 'streaming', now);
    });

    const initial = this.deps.chat.get(threadId);
    this.deps.chatEvents.emit(initial);

    // Run on Cloud in background & stream updates into the local SQLite message
    void this.driveRemoteChat({
      hostId,
      localThreadId: threadId,
      assistantId,
      content: input.content,
      spaceId: effectiveSpaceId ?? undefined,
      agentId: input.agentId,
      runOptions: input.runOptions,
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      priorMessages: previous?.messages ?? [],
      threadTitle: previous?.thread.title ?? placeholderTitle,
    });

    return initial;
  }

  private async driveRemoteChat(args: {
    hostId: string;
    localThreadId: string;
    assistantId: string;
    content: string;
    spaceId?: string | undefined;
    agentId?: string | undefined;
    runOptions?: unknown;
    attachmentIds?: readonly string[] | undefined;
    priorMessages: Array<{ role: string; content: string }>;
    threadTitle: string;
  }): Promise<void> {
    const db = this.deps.store.db;
    const mapKey = `${args.hostId}:${args.localThreadId}`;
    const emitLocal = (): void => {
      try { this.deps.chatEvents.emit(this.deps.chat.get(args.localThreadId)); } catch { /* deleted */ }
    };
    try {
      // Ensure Space exists on remote if applicable
      let remoteSpaceId: string | undefined;
      let spaceName: string | undefined;
      if (args.spaceId !== undefined) {
        const localSpace = this.deps.chat.listSpaces().find((s) => s.id === args.spaceId);
        if (localSpace !== undefined) {
          spaceName = localSpace.name;
          const remoteSpaces = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string }>>(args.hostId, 'chat.listSpaces');
          let remoteSpace = remoteSpaces.find((s) => s.name.toLowerCase() === localSpace.name.toLowerCase());
          if (remoteSpace === undefined) {
            remoteSpace = await this.deps.remoteConductor.callHost<{ id: string; name: string }>(args.hostId, 'chat.createSpace', { name: localSpace.name });
          }
          remoteSpaceId = remoteSpace.id;
        }
      }

      const existingRemoteThreadId = this.remoteChatThreads.get(mapKey);
      let payloadContent = args.content.trim();
      if (existingRemoteThreadId === undefined && args.priorMessages.length > 0) {
        const recent = args.priorMessages.slice(-10).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 600)}`).join('\n\n');
        payloadContent = `[Prior conversation in "${args.threadTitle}"${spaceName !== undefined ? ` (${spaceName})` : ''}:\n${recent}]\n\n${payloadContent}`;
      }

      const remoteAttachments = await this.uploadAttachmentsToHost(args.hostId, args.attachmentIds);

      const sent = await this.deps.remoteConductor.callHost<ChatConversation>(args.hostId, 'chat.send', {
        content: payloadContent.slice(0, 9_800),
        ...(existingRemoteThreadId !== undefined ? { threadId: existingRemoteThreadId } : {}),
        ...(existingRemoteThreadId === undefined && remoteSpaceId !== undefined ? { spaceId: remoteSpaceId } : {}),
        ...(args.agentId !== undefined ? { agentId: args.agentId } : {}),
        ...(args.runOptions !== undefined ? { runOptions: args.runOptions } : {}),
        ...(remoteAttachments.length > 0 ? { attachments: remoteAttachments } : {}),
      });
      const remoteThreadId = sent.thread.id;
      this.remoteChatThreads.set(mapKey, remoteThreadId);

      // Poll remote conversation until the latest assistant message finishes
      let lastContent = '';
      for (let attempt = 0; attempt < 300; attempt += 1) {
        await new Promise((r) => setTimeout(r, 1_000));
        const snap = await this.deps.remoteConductor.callHost<ChatConversation>(args.hostId, 'chat.get', { threadId: remoteThreadId });
        const latestAssistant = [...snap.messages].reverse().find((m) => m.role === 'assistant');
        if (latestAssistant === undefined) continue;
        if (latestAssistant.content !== lastContent || latestAssistant.status !== 'streaming') {
          lastContent = latestAssistant.content;
          db.prepare('UPDATE chat_messages SET content=?, status=?, error=?, agent_id=?, model=? WHERE id=?')
            .run(
              latestAssistant.content,
              latestAssistant.status,
              latestAssistant.error ?? null,
              latestAssistant.agentId ?? null,
              latestAssistant.model ?? null,
              args.assistantId,
            );
          db.prepare('UPDATE chat_threads SET updated_at=? WHERE id=?').run(new Date().toISOString(), args.localThreadId);
          emitLocal();
        }
        if (latestAssistant.status !== 'streaming') return;
      }
      db.prepare('UPDATE chat_messages SET status=?, error=? WHERE id=?')
        .run('failed', 'Cloud response timed out.', args.assistantId);
      emitLocal();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      db.prepare('UPDATE chat_messages SET status=?, error=? WHERE id=?')
        .run('failed', `Cloud delegation failed: ${msg}`, args.assistantId);
      emitLocal();
    }
  }

  /**
   * Execute a Project or Sandbox Agent `task.create` on a Cloud host while
   * keeping the task, timeline, and live output right inside the Local UI.
   */
  async runDelegatedTask(
    hostId: string,
    input: {
      workspaceId: string;
      objective: string;
      acceptanceCriteria?: string[] | undefined;
      parentTaskId?: string | undefined;
      agentId?: string | undefined;
      sandboxAgentId?: string | undefined;
      plan?: boolean | undefined;
      runOptions?: unknown;
      attachmentIds?: readonly string[] | undefined;
      slackReply?: SlackReplyHandoff | undefined;
    },
  ): Promise<Task> {
    const creds = this.deps.remoteConductor.getCredentials(hostId);
    const attachmentIds = input.attachmentIds ?? [];
    this.deps.attachments.validate(attachmentIds);
    let localTask = await this.deps.orchestrator.createTask({
      workspaceId: input.workspaceId,
      objective: input.objective,
      ...(input.acceptanceCriteria !== undefined ? { acceptanceCriteria: input.acceptanceCriteria } : {}),
      ...(input.parentTaskId !== undefined ? { parentTaskId: input.parentTaskId } : {}),
    });
    if (attachmentIds.length > 0) {
      this.deps.attachments.linkTask(localTask.id, attachmentIds);
    }
    localTask = this.deps.stateMachine.transition({ taskId: localTask.id, to: 'CONTEXT_LOADING', eventPayload: { reason: `Delegating to Cloud (${creds.name})` } }).task;
    localTask = this.deps.stateMachine.transition({ taskId: localTask.id, to: 'PLANNING', eventPayload: { reason: `Delegating to Cloud (${creds.name})` } }).task;
    localTask = this.deps.stateMachine.transition({ taskId: localTask.id, to: 'RUNNING', eventPayload: { reason: `Running on Cloud (${creds.name})` } }).task;
    this.deps.taskEvents.emit('task.updated', localTask);

    this.activeRemoteTasks.set(localTask.id, { hostId });
    void this.driveRemoteTask(hostId, localTask, input);
    return localTask;
  }

  /** Cancel a Cloud-delegated task both remotely and locally (used by /steer and task cancellation). */
  async cancelDelegatedTask(localTaskId: string): Promise<boolean> {
    const active = this.activeRemoteTasks.get(localTaskId);
    if (active === undefined) return false;
    this.activeRemoteTasks.delete(localTaskId);
    if (active.remoteTaskId !== undefined) {
      await this.deps.remoteConductor.callHost(active.hostId, 'task.cancel', { id: active.remoteTaskId }).catch(() => undefined);
    }
    const cur = this.deps.stateMachine.getTask(localTaskId);
    if (cur !== undefined && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(cur.state)) {
      const settled = this.deps.stateMachine.transition({
        taskId: localTaskId,
        to: 'CANCELLED',
        eventPayload: { reason: 'Cancelled delegated Cloud task' },
      }).task;
      this.deps.taskEvents.emit('task.updated', settled);
    }
    return true;
  }

  private async driveRemoteTask(
    hostId: string,
    localTask: Task,
    input: {
      workspaceId: string;
      objective: string;
      parentTaskId?: string | undefined;
      agentId?: string | undefined;
      sandboxAgentId?: string | undefined;
      plan?: boolean | undefined;
      runOptions?: unknown;
      attachmentIds?: readonly string[] | undefined;
      slackReply?: SlackReplyHandoff | undefined;
    },
  ): Promise<void> {
    const creds = this.deps.remoteConductor.getCredentials(hostId);
    const appendEvent = (kind: string, payload: Record<string, unknown>): void => {
      this.deps.store.db.prepare('INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at) VALUES (?, ?, NULL, ?, ?, ?)')
        .run(randomUUID(), localTask.id, kind, JSON.stringify(payload), new Date().toISOString());
      const cur = this.deps.stateMachine.getTask(localTask.id);
      if (cur !== undefined) this.deps.taskEvents.emit('task.updated', cur);
    };

    try {
      let remoteTaskId: string;
      const isProject = input.sandboxAgentId === undefined;
      if (input.sandboxAgentId !== undefined) {
        const res = await this.delegateAgentTask({
          hostId,
          sandboxAgentId: input.sandboxAgentId,
          objective: input.objective,
          threadId: localTask.threadId ?? input.parentTaskId ?? localTask.id,
          excludeTaskId: localTask.id,
          ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
          ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
          ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
          ...(input.slackReply !== undefined ? { slackReply: input.slackReply } : {}),
        });
        remoteTaskId = res.remoteId;
      } else {
        const res = await this.delegateProjectTask({
          hostId,
          workspaceId: input.workspaceId,
          objective: input.objective,
          threadId: localTask.threadId ?? input.parentTaskId ?? localTask.id,
          excludeTaskId: localTask.id,
          ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
          ...(input.plan === true ? { plan: true } : {}),
          ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
          ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
          ...(input.slackReply !== undefined ? { slackReply: input.slackReply } : {}),
        });
        remoteTaskId = res.remoteId;
      }

      if (!this.activeRemoteTasks.has(localTask.id) || this.deps.stateMachine.getTask(localTask.id)?.state === 'CANCELLED') {
        await this.deps.remoteConductor.callHost(hostId, 'task.cancel', { id: remoteTaskId }).catch(() => undefined);
        return;
      }
      this.activeRemoteTasks.set(localTask.id, { hostId, remoteTaskId });

      // Mirror remote task_steps and task_events verbatim into the local DB
      // so timeline.ts renders thinking, tool calls, streaming replies, and
      // errors identically to a native local task.
      const stepIdMap = new Map<string, string>();
      const seenEventIds = new Set<string>();
      const upsertStep = this.deps.store.db.prepare(
        `INSERT INTO task_steps (id, task_id, ordinal, description, depends_on, assigned_adapter_id, status, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           assigned_adapter_id = excluded.assigned_adapter_id,
           status = excluded.status,
           started_at = COALESCE(excluded.started_at, task_steps.started_at),
           ended_at = COALESCE(excluded.ended_at, task_steps.ended_at)`,
      );
      const insertEvent = this.deps.store.db.prepare(
        'INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      );

      interface RemoteTaskDetails {
        task?: Task;
        steps?: Array<{
          id: string;
          ordinal: number;
          description: string;
          dependsOn?: string[];
          assignedAdapterId?: string | null;
          status: string;
          startedAt?: string | null;
          endedAt?: string | null;
        }>;
        events?: Array<{
          id: string;
          stepId?: string | null;
          kind: string;
          payload: unknown;
          createdAt: string;
        }>;
        artifacts?: Array<{
          id: string;
          mimeType?: string;
        }>;
      }

      const syncRemoteDetails = async (): Promise<Task | undefined> => {
        const details = await this.deps.remoteConductor.callHost<RemoteTaskDetails | undefined>(
          hostId, 'task.details', { id: remoteTaskId },
        ).catch(() => undefined);
        if (details === undefined) return undefined;

        let changed = false;
        for (const step of details.steps ?? []) {
          let localStepId = stepIdMap.get(step.id);
          if (localStepId === undefined) {
            localStepId = randomUUID();
            stepIdMap.set(step.id, localStepId);
            changed = true;
          }
          const mappedDeps = (step.dependsOn ?? []).map((d) => stepIdMap.get(d) ?? d);
          upsertStep.run(
            localStepId,
            localTask.id,
            step.ordinal,
            step.description,
            JSON.stringify(mappedDeps),
            step.assignedAdapterId ?? null,
            step.status,
            step.startedAt ?? null,
            step.endedAt ?? null,
          );
        }

        for (const ev of details.events ?? []) {
          if (seenEventIds.has(ev.id)) continue;
          seenEventIds.add(ev.id);
          if (ev.kind === 'state_transition') continue;
          const mappedStepId = typeof ev.stepId === 'string' ? (stepIdMap.get(ev.stepId) ?? null) : null;
          insertEvent.run(
            randomUUID(),
            localTask.id,
            mappedStepId,
            ev.kind,
            JSON.stringify(ev.payload ?? {}),
            ev.createdAt,
          );
          changed = true;
        }

        // Mirror any remote artifact blobs (PDFs, resumes, images, delivered files)
        // into local DiskManagedStorage so the user can open & download them locally.
        if (this.deps.storage !== undefined) {
          const artifactIds = new Set<string>();
          for (const a of details.artifacts ?? []) artifactIds.add(a.id);
          for (const ev of details.events ?? []) {
            if (ev.payload !== null && typeof ev.payload === 'object') {
              const p = ev.payload as Record<string, unknown>;
              if (typeof p['artifactId'] === 'string') artifactIds.add(p['artifactId']);
            }
          }
          for (const artifactId of artifactIds) {
            if (this.deps.storage.has(artifactId)) continue;
            const file = await this.deps.remoteConductor.callHost<{ dataBase64: string; mimeType?: string }>(
              hostId, 'task.artifactFile', { taskId: remoteTaskId, artifactId },
            ).catch(() => undefined);
            if (file !== undefined && typeof file.dataBase64 === 'string') {
              try {
                this.deps.storage.putWithId(artifactId, Buffer.from(file.dataBase64, 'base64'), file.mimeType);
              } catch { /* ignore invalid id */ }
            }
          }
        }

        if (changed) {
          this.deps.store.db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), localTask.id);
          const cur = this.deps.stateMachine.getTask(localTask.id);
          if (cur !== undefined) this.deps.taskEvents.emit('task.updated', cur);
        }
        return details.task;
      };

      for (let attempt = 0; attempt < 600; attempt += 1) {
        await new Promise((r) => setTimeout(r, 1_000));
        if (!this.activeRemoteTasks.has(localTask.id) || this.deps.stateMachine.getTask(localTask.id)?.state === 'CANCELLED') {
          return;
        }
        const remoteTask = await syncRemoteDetails();
        if (remoteTask === undefined) continue;
        if (!this.activeRemoteTasks.has(localTask.id) || this.deps.stateMachine.getTask(localTask.id)?.state === 'CANCELLED') {
          return;
        }
        if (['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED'].includes(remoteTask.state)) {
          // One final pass to pick up any trailing flush events
          await syncRemoteDetails();
          if (isProject && remoteTask.state === 'COMPLETED' && creds.sshHost !== undefined) {
            await this.pullDelegatedProject({ hostId, workspaceId: input.workspaceId }).catch(() => undefined);
          }
          if (remoteTask.state === 'COMPLETED') {
            this.deps.stateMachine.transition({ taskId: localTask.id, to: 'VERIFYING', eventPayload: { reason: `Verifying Cloud result (${creds.name})` } });
            const settled = this.deps.stateMachine.transition({ taskId: localTask.id, to: 'COMPLETED', verified: true, eventPayload: { reason: `Finished on Cloud (${creds.name})` } }).task;
            this.deps.taskEvents.emit('task.updated', settled);
          } else {
            const finalState = remoteTask.state === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
            const settled = this.deps.stateMachine.transition({ taskId: localTask.id, to: finalState, eventPayload: { reason: `Finished on Cloud (${creds.name})` } }).task;
            this.deps.taskEvents.emit('task.updated', settled);
          }
          return;
        }
      }
      const timedOut = this.deps.stateMachine.transition({ taskId: localTask.id, to: 'FAILED', eventPayload: { reason: 'Cloud task polling timed out' } }).task;
      this.deps.taskEvents.emit('task.updated', timedOut);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      appendEvent('error', { message: `Cloud error (${creds.name}): ${msg}` });
      try {
        const failed = this.deps.stateMachine.transition({ taskId: localTask.id, to: 'FAILED', eventPayload: { reason: msg } }).task;
        this.deps.taskEvents.emit('task.updated', failed);
      } catch { /* already terminal */ }
    } finally {
      this.activeRemoteTasks.delete(localTask.id);
    }
  }

  /** Fetch running Docker sandbox status across every saved Cloud host. */
  async listCloudSandboxes(): Promise<CloudHostSandboxStatus[]> {
    const profiles = this.deps.remoteConductor.status().profiles;
    return Promise.all(
      profiles.map(async (profile): Promise<CloudHostSandboxStatus> => {
        try {
          const status = await this.deps.remoteConductor.callHost<SandboxStatus>(profile.id, 'sandbox.status');
          return { hostId: profile.id, hostName: profile.name, status };
        } catch (err) {
          return {
            hostId: profile.id,
            hostName: profile.name,
            status: null,
            error: err instanceof Error ? err.message : 'Host unreachable',
          };
        }
      }),
    );
  }

  /** Stop a running sandbox container on a Cloud host. */
  async stopCloudSandbox(hostId: string, remoteAgentId: string): Promise<void> {
    await this.deps.remoteConductor.callHost(hostId, 'sandbox.stop', { agentId: remoteAgentId });
  }

  /** Stop a Cloud sandbox and clear its saved browser logins. */
  async clearCloudSandboxBrowser(hostId: string, remoteAgentId: string): Promise<void> {
    await this.deps.remoteConductor.callHost(hostId, 'sandbox.clearBrowser', { agentId: remoteAgentId });
  }

  /** Open the live noVNC viewer for a running sandbox directly by its remote agent/flow key. */
  async watchCloudSandbox(hostId: string, remoteAgentId: string, label?: string): Promise<void> {
    const creds = this.deps.remoteConductor.getCredentials(hostId);
    const baseUrl = creds.url.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/api/watch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
        Authorization: `Bearer ${creds.token}`,
      },
      body: JSON.stringify({ agentId: remoteAgentId }),
    });
    const data = await res.json().catch(() => ({})) as { ok?: boolean; value?: { src?: string }; error?: string };
    if (!res.ok || data.ok !== true || typeof data.value?.src !== 'string') {
      throw new Error(data.error ?? `Sandbox is not running on ${creds.name}.`);
    }
    await openRemoteSandboxViewer(`${baseUrl}${data.value.src}`, `${label ?? remoteAgentId} (Cloud · ${creds.name})`);
  }

  /** Open the live noVNC sandbox viewer for a Cloud-delegated Sandbox Agent or Flow. */
  async openDelegatedViewer(hostId: string, input: { kind: 'agent' | 'flow'; id: string }): Promise<void> {
    const creds = this.deps.remoteConductor.getCredentials(hostId);
    const baseUrl = creds.url.replace(/\/+$/, '');
    let watchPayload: Record<string, string>;
    let label: string;
    if (input.kind === 'agent') {
      const localAgent = this.deps.sandboxAgents.get(input.id);
      if (localAgent === undefined) throw new Error('Agent not found.');
      const remoteAgents = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string }>>(hostId, 'agents.sandbox.list');
      const remoteAgent = remoteAgents.find((a) => a.name.toLowerCase() === localAgent.name.toLowerCase());
      if (remoteAgent === undefined) throw new Error(`${localAgent.name} has not run on ${creds.name} yet.`);
      watchPayload = { agentId: remoteAgent.id };
      label = `${localAgent.name} (Cloud · ${creds.name})`;
    } else {
      const localFlow = this.deps.flows.get(input.id);
      if (localFlow === undefined) throw new Error('Flow not found.');
      const remoteFlows = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string }>>(hostId, 'flows.list');
      const remoteFlow = remoteFlows.find((f) => f.name.toLowerCase() === localFlow.name.toLowerCase());
      if (remoteFlow === undefined) throw new Error(`${localFlow.name} has not run on ${creds.name} yet.`);
      watchPayload = { flowId: remoteFlow.id };
      label = `${localFlow.name} (Cloud · ${creds.name})`;
    }
    const res = await fetch(`${baseUrl}/api/watch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
        Authorization: `Bearer ${creds.token}`,
      },
      body: JSON.stringify(watchPayload),
    });
    const data = await res.json().catch(() => ({})) as { ok?: boolean; value?: { src?: string }; error?: string };
    if (!res.ok || data.ok !== true || typeof data.value?.src !== 'string') {
      throw new Error(data.error ?? `Sandbox is not running on ${creds.name} yet.`);
    }
    await openRemoteSandboxViewer(`${baseUrl}${data.value.src}`, label);
  }

  /** Execute an Agent Flow on a Cloud host (mirroring its agents, Docker volumes, and flow definition). */
  async runDelegatedFlow(hostId: string, flowId: string, input?: string): Promise<FlowRun> {
    const localFlow = this.deps.flows.get(flowId);
    if (localFlow === undefined) throw new Error('Flow not found.');
    const creds = this.deps.remoteConductor.getCredentials(hostId);

    // Mirror every agent referenced by the flow's nodes
    const agentIdMap = new Map<string, string>();
    const remoteAgents = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string }>>(hostId, 'agents.sandbox.list');
    for (const node of localFlow.nodes) {
      if (!node.agentId || agentIdMap.has(node.agentId)) continue;
      const localAgent = this.deps.sandboxAgents.get(node.agentId);
      if (localAgent === undefined) continue;
      let remoteAgent = remoteAgents.find((a) => a.name.toLowerCase() === localAgent.name.toLowerCase());
      const payload = {
        name: localAgent.name,
        description: localAgent.description,
        instructions: localAgent.instructions,
        clis: localAgent.clis,
        ...(localAgent.models !== undefined ? { models: localAgent.models } : {}),
        tools: localAgent.tools,
        approval: localAgent.approval,
        color: localAgent.color,
        icon: localAgent.icon ?? '',
      };
      if (remoteAgent === undefined) {
        remoteAgent = await this.deps.remoteConductor.callHost<{ id: string; name: string }>(hostId, 'agents.sandbox.create', payload);
      }
      agentIdMap.set(localAgent.id, remoteAgent.id);
      if (creds.sshHost !== undefined) {
        const target: SshTarget = { sshHost: creds.sshHost, sshPort: creds.sshPort, sshKeyPath: creds.sshKeyPath };
        await this.syncDockerVolumeToRemote(target, agentVolume(localAgent.id), agentVolume(remoteAgent.id)).catch(() => false);
        await this.syncDockerVolumeToRemote(target, SHARED_VOLUME, SHARED_VOLUME).catch(() => false);
      }
    }

    // Mirror the flow definition on the Cloud host and run it
    const remoteFlows = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string }>>(hostId, 'flows.list');
    const existingRemote = remoteFlows.find((f) => f.name.toLowerCase() === localFlow.name.toLowerCase());
    const saved = await this.deps.remoteConductor.callHost<{ id: string }>(hostId, 'flows.save', {
      ...(existingRemote !== undefined ? { id: existingRemote.id } : {}),
      name: localFlow.name,
      input: localFlow.input,
      nodes: localFlow.nodes.map((n) => ({ ...n, agentId: agentIdMap.get(n.agentId) ?? n.agentId })),
      edges: localFlow.edges,
      schedule: localFlow.schedule,
    });
    return this.deps.remoteConductor.callHost<FlowRun>(hostId, 'flows.run', {
      id: saved.id,
      ...(input !== undefined ? { input } : {}),
    });
  }

  /** Execute a saved Workflow on a Cloud host (syncing project files, memories, and workflow definition). */
  async runDelegatedWorkflow(hostId: string, workflowId: string, version: number | undefined, workspaceId: string): Promise<Task> {
    const workflow = this.deps.workflows.get(workflowId, version);
    const creds = this.deps.remoteConductor.getCredentials(hostId);
    const workspace = this.deps.workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error('Workspace not found.');

    // Sync project files & remote workspace
    const safeId = workspace.id.replace(/[^a-zA-Z0-9_-]/g, '');
    let remoteRoot = `~/conductor-delegated/projects/${safeId}`;
    if (creds.sshHost !== undefined && existsSync(workspace.rootPath)) {
      const target: SshTarget = { sshHost: creds.sshHost, sshPort: creds.sshPort, sshKeyPath: creds.sshKeyPath };
      remoteRoot = await this.syncDirectoryToRemote(target, workspace.rootPath, `$HOME/conductor-delegated/projects/${safeId}`);
    }
    const remoteWsList = await this.deps.remoteConductor.callHost<Array<{ id: string; name: string; rootPath: string }>>(hostId, 'workspace.list');
    let remoteWs = remoteWsList.find((w) => w.rootPath === remoteRoot || w.name === workspace.name);
    if (remoteWs === undefined) {
      remoteWs = await this.deps.remoteConductor.callHost<{ id: string; name: string; rootPath: string }>(hostId, 'workspace.create', {
        name: workspace.name,
        rootPath: remoteRoot,
      });
    }
    await this.mirrorMemoriesToRemote(hostId, workspace.id, remoteWs.id);

    // Mirror workflow definition on Cloud and start it
    await this.deps.remoteConductor.callHost(hostId, 'workflow.save', {
      workflowId: workflow.workflowId,
      name: workflow.name,
      steps: workflow.steps,
      validationCriteria: workflow.validationCriteria,
    });
    return this.deps.remoteConductor.callHost<Task>(hostId, 'workflow.start', {
      workflowId: workflow.workflowId,
      workspaceId: remoteWs.id,
    });
  }

  // ---- helpers ----------------------------------------------------------------

  private threadContextPrefix(threadId: string, excludeTaskId?: string): string {
    const rows = (excludeTaskId !== undefined
      ? this.deps.store.db.prepare(
        'SELECT id, objective, state FROM tasks WHERE (id = ? OR thread_id = ?) AND id != ? ORDER BY created_at ASC LIMIT 8',
      ).all(threadId, threadId, excludeTaskId)
      : this.deps.store.db.prepare(
        'SELECT id, objective, state FROM tasks WHERE id = ? OR thread_id = ? ORDER BY created_at ASC LIMIT 8',
      ).all(threadId, threadId)) as Array<{ id: string; objective: string; state: string }>;
    if (rows.length === 0) return '';
    const turns = rows.map((r, i) => {
      const reply = this.taskAssistantReply(r.id);
      const userLine = `${i + 1}. User: ${r.objective.slice(0, 1_500)}`;
      return reply !== '' ? `${userLine}\n   Assistant: ${reply.slice(0, 3_000)}` : userLine;
    });
    return `Earlier conversation in this thread:\n${turns.join('\n\n')}`;
  }

  private taskAssistantReply(taskId: string): string {
    try {
      const events = this.deps.store.db.prepare(
        `SELECT payload FROM task_events WHERE task_id = ? AND kind = 'stream'
           AND json_extract(payload, '$.kind') = 'stdout'
         ORDER BY rowid ASC`,
      ).all(taskId) as Array<{ payload: string }>;
      if (events.length === 0) return '';
      const chunks: string[] = [];
      for (const row of events) {
        try {
          const data = (JSON.parse(row.payload) as { data?: unknown }).data;
          if (typeof data === 'string') chunks.push(data);
        } catch { /* ignore malformed event */ }
      }
      const raw = chunks.join('\n').trim();
      if (raw === '') return '';
      const parsed = responseText(raw).trim();
      return parsed !== '' ? parsed : raw;
    } catch {
      return '';
    }
  }

  private async mirrorMemoriesToRemote(hostId: string, localWorkspaceId: string | undefined, remoteWorkspaceId: string | undefined): Promise<number> {
    let rows: Array<{ layer: string; content: string; veracity: string; confidence: number; method: string; scope_level: string }>;
    try {
      rows = (localWorkspaceId !== undefined
        ? this.deps.store.db.prepare(
          `SELECT layer, content, veracity, confidence, method, scope_level FROM memories
           WHERE superseded_by IS NULL AND (scope_ref_id = ? OR scope_level = 'global')
           ORDER BY created_at DESC LIMIT 40`,
        ).all(localWorkspaceId)
        : this.deps.store.db.prepare(
          `SELECT layer, content, veracity, confidence, method, scope_level FROM memories
           WHERE superseded_by IS NULL AND scope_level = 'global'
           ORDER BY created_at DESC LIMIT 40`,
        ).all()) as typeof rows;
    } catch {
      return 0;
    }

    let count = 0;
    for (const row of rows) {
      try {
        const isProject = row.layer === 'project' && remoteWorkspaceId !== undefined;
        await this.deps.remoteConductor.callHost(hostId, 'memory.create', {
          layer: isProject ? 'project' : 'personal',
          content: row.content,
          veracity: row.veracity,
          confidence: row.confidence,
          method: row.method,
          scope: isProject ? { level: 'project', refId: remoteWorkspaceId } : { level: 'global' },
        });
        count += 1;
      } catch { /* ignore duplicates or validation rejections */ }
    }
    return count;
  }

  private syncDirectoryToRemote(target: SshTarget, localDir: string, remoteDirExpr: string): Promise<string> {
    return new Promise((resolvePromise, reject) => {
      const tar = spawn(this.tarPath, [...PROJECT_TAR_EXCLUDES, '-czf', '-', '-C', localDir, '.'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, COPYFILE_DISABLE: '1' },
      });
      const sshArgs = buildSshArgs(target, ['-T']);
      sshArgs.push(`mkdir -p "${remoteDirExpr}" && tar -xzf - -C "${remoteDirExpr}" && chmod -R u+rwX "${remoteDirExpr}" && cd "${remoteDirExpr}" && pwd`);
      const ssh = spawn(this.sshPath, sshArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      tar.stdout.pipe(ssh.stdin);
      tar.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
      ssh.stdout.on('data', (c: Buffer) => { stdout += c.toString('utf8'); });
      ssh.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
      tar.once('error', reject);
      ssh.once('error', reject);
      ssh.once('close', (code) => {
        if (code === 0) resolvePromise(stdout.trim().split(/\r?\n/).pop() || remoteDirExpr);
        else reject(new Error(stderr.trim() || `Project sync failed (exit ${String(code)})`));
      });
    });
  }

  private syncDirectoryFromRemote(target: SshTarget, remoteDirExpr: string, localDir: string): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      const sshArgs = buildSshArgs(target, ['-T']);
      sshArgs.push(`tar ${PROJECT_TAR_EXCLUDES.join(' ')} -czf - -C "${remoteDirExpr}" .`);
      const ssh = spawn(this.sshPath, sshArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
      const tar = spawn(this.tarPath, ['-xzf', '-', '-C', localDir], { stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      ssh.stdout.pipe(tar.stdin);
      ssh.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
      tar.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
      ssh.once('error', reject);
      tar.once('error', reject);
      tar.once('close', (code) => {
        if (code === 0) resolvePromise();
        else reject(new Error(stderr.trim() || `Pull back failed (exit ${String(code)})`));
      });
    });
  }

  private syncDockerVolumeToRemote(target: SshTarget, localVolume: string, remoteVolume: string): Promise<boolean> {
    return new Promise((resolvePromise) => {
      // Check local volume exists first
      const inspect = spawn(this.dockerPath, ['volume', 'inspect', localVolume], { stdio: 'ignore' });
      inspect.once('error', () => { resolvePromise(false); });
      inspect.once('close', (inspectCode) => {
        if (inspectCode !== 0) { resolvePromise(false); return; }
        const localTar = spawn(
          this.dockerPath,
          ['run', '--rm', '-v', `${localVolume}:/v:ro`, 'alpine:3.20', 'tar', '-czf', '-', '-C', '/v', '.'],
          { stdio: ['ignore', 'pipe', 'ignore'] },
        );
        const sshArgs = buildSshArgs(target, ['-T']);
        sshArgs.push(`docker volume create ${shellQuote(remoteVolume)} >/dev/null && docker run --rm -i -v ${shellQuote(`${remoteVolume}:/v`)} alpine:3.20 tar -xzf - -C /v`);
        const ssh = spawn(this.sshPath, sshArgs, { stdio: ['pipe', 'ignore', 'ignore'] });
        localTar.stdout.pipe(ssh.stdin);
        localTar.once('error', () => { resolvePromise(false); });
        ssh.once('error', () => { resolvePromise(false); });
        ssh.once('close', (code) => { resolvePromise(code === 0); });
      });
    });
  }
}
