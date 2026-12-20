import { APPLICATION_SCHEMAS as A } from '@shared/application-contract';
import { ApprovalResolveRequest, RegistryListAdaptersRequest } from '@shared/ipc-contract';
import type { TaskRunner } from '../orchestrator/task-runner';
import type { TaskQueries } from '../orchestrator/task-queries';
import type { PermissionService } from '../domain/permission-service';
import type { Registry } from '../registry/registry';
import type { AuditLog } from '../domain/audit-log';
import type { Store } from '../db/types';
import {
  CliCatalogInstallCommandRequest,
  CliCatalogInstallRequest,
  CliCatalogListRequest,
  CliCatalogRescanRequest,
  DataControlDeleteRequest,
  DataControlGetSettingsRequest,
  DataControlGrantConsentRequest,
  DataControlListConsentsRequest,
  DataControlRevokeConsentRequest,
  DataControlSetSettingsRequest,
  ResumeActRequest,
  ResumeSnapshotRequest,
  SettingsGetRequest,
  SettingsSetRequest,
  TaskCancelRequest,
  TaskCreateRequest,
  TaskEnqueueRequest,
  TaskQueueEditRequest,
  TaskQueueCancelRequest,
  TaskSteerSupportRequest,
  TaskSuggestNextRequest,
  DelegationListRequest,
  DelegationChildKeysRequest,
  DelegationActiveParentKeysRequest,
  DelegationSendRequest,
  DelegationCancelRequest,
  TaskQueueListRequest,
  TaskGetRequest,
  TaskListActiveRequest,
  ThreadDeleteRequest,
  ThreadRenameRequest,
  WorkspaceCreateRequest,
  WorkspaceListRequest,
  WorkspaceSelectRequest,
  WorkspaceSetIconRequest,
} from '@shared/ipc-contract';
import { ICON_SCHEMAS, type GenerateIconInput } from '@shared/icon-contract';
import type {
  DataControlSettings,
  DataDeletionResult,
  ExternalFlowConsent,
  ResumeActResult,
  ResumeSnapshot,
  Task,
  Workspace,
} from '@shared/domain';
import type { CatalogEntryView, InstallOutcome } from '@shared/catalog';
import type { IpcRouter } from './router';
import type { SettingsService } from '../domain/settings-service';
import { NO_VALUE } from '../domain/settings-service';
import type { WorkspaceService } from '../domain/workspace-service';
import type { Orchestrator } from '../orchestrator/orchestrator';
import type { ResumeCenter } from '../orchestrator/resume-center';
import type { ResumeService } from '../orchestrator/resume-service';
import type { CliCatalog } from '../catalog/cli-catalog';
import type { DataControlService } from '../domain/data-control-service';
import type { ProjectDeletionResult } from '../domain/project-deletion';
import type { ThreadDeletionResult } from '../domain/thread-deletion';
import { renameThread } from '../domain/thread-rename';
import { Mem0Error } from '../domain/mem0-client';
import { parseRunOptions } from '../agents/run-resolver';
import type { UsageRange, UsageSummary } from '@shared/usage';
import { UsageSummaryRequest, WorkspaceDeleteRequest } from '@shared/ipc-contract';
import { listWorkspaceChanges, readWorkspaceFileDiff } from '../domain/workspace-changes';
import { listWorkspaceFiles } from '../domain/workspace-files';
import { replyFor } from '../orchestrator/thread-context';
import { authorizeCheckout, checkoutId, checkouts, existingCheckout, resolveShared, sharedCheckout } from '../domain/checkout';
import type { AgentQuestionBroker } from '../orchestrator/agent-questions';
import type { ToolApprovalBroker } from '../orchestrator/tool-approvals';
import { generateArtifactFile } from '../artifacts/generate-artifact';
import { previewFile } from '../artifacts/file-preview';
import { previewLocalFile } from '../artifacts/local-file-preview';
import type { ArtifactImageData } from '@shared/generated-artifacts';
import { THEME_SCHEMAS, type GeneratedThemePayload, type ThemeGenerateInput } from '@shared/theme-contract';

// Wire the workspace, settings, and task-lifecycle services onto the validated
// IPC router. Every handler goes through `router.handle`, which enforces the
// allowlist and validates payloads with the channel's Zod schema before
// running.

/**
 * Validated query for the usage overview. `range` mirrors the shared
 * `UsageRange` union; `UsageSummaryRequest` rejects any other value before the
 * handler or dependency runs.
 */
export interface UsageSummaryQuery {
  range: UsageRange;
  workspaceId?: string;
  /** Only an explicit refresh asks the main process to probe CLIs. */
  refreshLimits?: boolean;
}

export interface DomainHandlerDeps {
  router: IpcRouter;
  runner: TaskRunner;
  taskQueries: TaskQueries;
  permissions: PermissionService;
  registry: Registry;
  audit: AuditLog;
  store: Store;
  workspaces: WorkspaceService;
  /** The hidden workspace threads run in when the user has no project. */
  generalWorkspace?: () => string;
  settings: SettingsService;
  orchestrator: Orchestrator;
  resumeCenter: ResumeCenter;
  resumeService: ResumeService;
  cliCatalog: CliCatalog;
  dataControl: DataControlService;
  /** Pending agent questions awaiting human review. */
  questions?: AgentQuestionBroker;
  answerFiles?:(scope:string,ids:string[])=>Map<string,string>;
  /** Live tool-approval broker (also serves chat-scoped approvals). */
  toolApprovals?: ToolApprovalBroker;
  /** Usage-limit waits: "Resume now" for a parked thread. */
  limitRecovery?: import('../orchestrator/limit-recovery').LimitRecovery;
  /** Sandbox agents: binds a new thread to the agent that runs it. */
  sandboxAgents?: import('../sandbox/sandbox-agents').SandboxAgentService;
  flushMemories?: () => Promise<void>;
  /** Deletes a project and everything stored for it. */
  deleteProject?: (workspaceId: string) => Promise<ProjectDeletionResult>;
  /** Deletes a conversation thread and everything stored for its tasks. */
  deleteThread?: (threadId: string) => Promise<ThreadDeletionResult>;
  /** Optional hook when a task is created with a Slack reply handoff target (used on Cloud hosts with send-only Slack credentials). */
  onTaskSlackReply?: (task: Task, slackReply: {
    threadTs: string;
    statusMessageTs?: string | undefined;
    triggerMessageTs?: string | undefined;
    agentName: string;
  }) => void;
  /** Optional hook to delegate task creation to a Cloud host while keeping the task in Local UI. */
  onTaskCreate?: (input: {
    workspaceId: string;
    objective: string;
    acceptanceCriteria?: string[];
    parentTaskId?: string;
    agentId?: string;
    sandboxAgentId?: string;
    plan?: boolean;
    runOptions?: unknown;
    attachmentIds?: string[];
  }) => Promise<Task | undefined>;
  /**
   * Token usage overview. The extended summary keeps the legacy totals and
   * breakdowns and adds `clients`: every attached CLI, including zero-usage
   * ones, with its session, daily, and weekly limit windows under `limits`.
   */
  usageSummary?: (input: UsageSummaryQuery) => UsageSummary;
  /** Refresh provider quota snapshots before serving an explicit usage read. */
  refreshUsageLimits?: () => Promise<void>;
  /** Suggested next prompt for an idle thread's latest task (see PromptSuggestionService). */
  suggestNextPrompt?: (taskId: string) => Promise<string | undefined>;
  /** Dynamic subagent orchestration service (T3-style delegated children). */
  subagents?: import('../orchestrator/subagent-service').SubagentService;
  /** Generate a Space/project icon SVG with a model (see IconService). */
  generateIcon?: (input: GenerateIconInput) => Promise<string>;
  /** Generate an AI color theme palette (light + dark) from a prompt (see ThemeService). */
  generateTheme?: (input: ThemeGenerateInput) => Promise<GeneratedThemePayload>;
  /** Paint an agent diagram (HTML/SVG) offscreen; resolves to PNG bytes. */
  renderVisual?: (html: string) => Promise<ArtifactImageData>;
}

export function registerDomainHandlers(deps: DomainHandlerDeps): void {
  const {
    router,
    workspaces,
    settings,
    orchestrator,
    resumeCenter,
    resumeService,
    cliCatalog,
    dataControl,
  } = deps;

  const resumeInFlight = new Set<string>();
  router.handle('workspace.active', A['workspace.active'], () => workspaces.activeWorkspaceId() ?? null);
  router.handle('task.list', A['task.list'], (_e, i) => deps.taskQueries.list(i ? {...(i.workspaceId ? {workspaceId:i.workspaceId}:{}),...(i.limit ? {limit:i.limit}:{})} : undefined));
  router.handle('task.details', A['task.details'], (_e, i) => deps.taskQueries.details(i.id));
  router.handle('task.readArtifact', A['task.readArtifact'], (_e, i) => deps.taskQueries.readArtifact(i));
  // Any agent's artifact spec becomes a real file here (pdf/docx/pptx);
  // video specs are rendered by the renderer's player instead.
  router.handle('artifact.generate', A['artifact.generate'], (_e, i) => generateArtifactFile(i.spec, i.images ?? {}));
  router.handle('artifact.preview', A['artifact.preview'], (_e, i) => previewFile(i.fileName, Buffer.from(i.dataBase64, 'base64')));
  router.handle('artifact.previewLocal', A['artifact.previewLocal'], (_e, i) => previewLocalFile(i.path));
  router.handle('task.artifactFile', A['task.artifactFile'], (_e, i) => deps.taskQueries.artifactFile(i));
  router.handle('artifact.rasterize', A['artifact.rasterize'], async (_e, i) => {
    if (deps.renderVisual === undefined) throw new Error('Diagram rendering is not available.');
    return deps.renderVisual(i.html);
  });
  router.handle('task.thread', A['task.thread'], (_e, i) => deps.taskQueries.thread(i.threadId));
  // A thread as Markdown (each message and the agent's reply), for referencing
  // it from another conversation with @.
  router.handle('task.transcript', A['task.transcript'], (_e, i) => {
    const turns = deps.taskQueries.thread(i.threadId);
    const root = turns.find((task) => task.id === i.threadId) ?? turns[0];
    if (root === undefined) throw new Error('That thread was not found');
    const title = root.title?.trim() || root.objective.replace(/\s+/g, ' ').slice(0, 80);
    const body = turns.filter((task) => task.supersededBy === undefined).map((task) => {
      const reply = replyFor(deps.store, task.id).trim();
      return `## User\n\n${task.objective}\n\n## Assistant\n\n${reply === '' ? '(no reply)' : reply.length > 12_000 ? `${reply.slice(0, 12_000)}… (truncated)` : reply}`;
    }).join('\n\n');
    return { title, markdown: `# Thread: ${title}\n\n${body}\n` };
  });
  router.handle('task.retry', A['task.retry'], (_e, i) => {
    const task = orchestrator.getTask(i.id);
    if (!task || task.state !== 'BLOCKED') throw new Error('Only blocked tasks can be retried. Use Resume for interrupted work.');
    const started = deps.store.db.prepare("SELECT 1 FROM task_steps WHERE task_id=? AND status!='succeeded' AND started_at IS NOT NULL").get(i.id);
    if (started) throw new Error('This task already started a step. Use Resume and confirm re-execution.');
    deps.runner.drive(i.id);
  });
  router.handle('task.limitResume', A['task.limitResume'], (_e, i) => {
    if (deps.limitRecovery === undefined) throw new Error('Usage-limit recovery is not available.');
    deps.limitRecovery.resumeNow(i.id);
  });
  router.handle('registry.listAdapters', RegistryListAdaptersRequest, () => deps.registry.listAdapters());
  router.handle('approval.list', A['approval.list'], () => {
    deps.permissions.expireTimedOut();
    const fromTasks = orchestrator.listActive().flatMap((t) => deps.permissions.pendingApprovals(t.id));
    // Tool approvals also arise in casual chat (agent MCP/tool calls scoped
    // to a chat thread, not a Work task) — include the broker's live set.
    const fromBroker = deps.toolApprovals?.pendingApprovals() ?? [];
    const seen = new Set(fromTasks.map((a) => a.id));
    return [...fromTasks, ...fromBroker.filter((a) => !seen.has(a.id))];
  });
  router.handle('approval.resolve', ApprovalResolveRequest, (_e,i) => deps.runner.resolveApproval({approvalId:i.approvalId,decision:i.decision,...(i.remember !== undefined ? {remember:i.remember} : {})}));
  router.handle('permission.getProfile', A['permission.getProfile'], () =>
    deps.permissions.grantsFor({type:'agent',id:'orchestrator'})[0]?.profile ?? 'read_only');
  router.handle('permission.setProfile', A['permission.setProfile'], (_e,i) => {
    deps.permissions.assertProfileAllowed(i.profile);
    const subject = {type:'agent' as const,id:'orchestrator'};
    deps.permissions.revoke({subject});
    deps.permissions.grant({subject,profile:i.profile});
    return i.profile;
  });
  router.handle('audit.list', A['audit.list'], (_e,i) => deps.audit.recent(i?.limit ?? 100));

  router.handle(
    'workspace.list',
    WorkspaceListRequest,
    (): Workspace[] => workspaces.list(),
  );

  router.handle(
    'workspace.create',
    WorkspaceCreateRequest,
    (_event, input): Workspace => workspaces.create(input),
  );

  router.handle('workspace.setIcon', WorkspaceSetIconRequest, (_event, input): Workspace => workspaces.setIcon(input.id, input.icon));

  router.handle('icon.generate', ICON_SCHEMAS['icon.generate'], async (_event, input): Promise<string> => {
    if (deps.generateIcon === undefined) throw new Error('Icon generation is not available.');
    return deps.generateIcon(input);
  });

  router.handle('theme.generate', THEME_SCHEMAS['theme.generate'], async (_event, input): Promise<GeneratedThemePayload> => {
    if (deps.generateTheme === undefined) throw new Error('AI theme generation is not available.');
    return deps.generateTheme(input);
  });

  const changesRoot = async (workspaceId: string, taskId?: string): Promise<{root:string;worktree?:boolean;shared?:boolean}> => {
    const workspace = workspaces.get(workspaceId);
    if (workspace === undefined) throw new Error(`Workspace ${workspaceId} not found`);
    if (taskId === undefined) return { root: workspace.rootPath };
    const task = deps.orchestrator.getTask(taskId);
    if(!task||task.workspaceId!==workspaceId)throw new Error('Task does not belong to this workspace');
    const key = task.threadId ?? taskId;
    const tree=await existingCheckout(deps.store,workspace.rootPath,key);
    return {root:tree.path,worktree:!tree.primary,shared:tree.shared};
  };

  router.handle('workspace.changes', A['workspace.changes'], async (_event, input) => {
    const {root,...flags}=await changesRoot(input.workspaceId,input.taskId);
    return {...await listWorkspaceChanges(root),...flags};
  });

  router.handle('workspace.files', A['workspace.files'], async (_event, input) => {
    const workspace = workspaces.get(input.workspaceId);
    if (workspace === undefined) throw new Error(`Workspace ${input.workspaceId} not found`);
    return listWorkspaceFiles(workspace.rootPath);
  });

  router.handle('workspace.fileDiff', A['workspace.fileDiff'], async (_event, input) => {
    const { root } = await changesRoot(input.workspaceId, input.taskId);
    return readWorkspaceFileDiff(root, input.path);
  });

  router.handle('question.list', A['question.list'], () => deps.questions?.listPending() ?? []);
  router.handle('question.answer', A['question.answer'], (_event, input) => {
    const request=deps.questions?.listPending().find(r=>r.id===input.id);
    if(!request)throw new Error('That question is no longer waiting for an answer.');
    const files=Object.entries(input.files??{}).filter(([,ids])=>ids.length);
    const answers={...input.answers};
    if(files.length){
      if(!deps.answerFiles||files.some(([key])=>key==='elicitation'||!request.questions.some(q=>q.id===key)))throw new Error('This question cannot receive files.');
      const copies=deps.answerFiles(request.taskId,files.flatMap(([,ids])=>ids));
      for(const [key,ids] of files)answers[key]=[...(input.answers[key]??[]).filter(Boolean),'Attached files for this answer (local paths): '+JSON.stringify(ids.map(id=>copies.get(id)))];
    }
    if (deps.questions === undefined || !deps.questions.answer(input.id, answers,input.answers)) {
      throw new Error('That question is no longer waiting for an answer.');
    }
  });

  router.handle('workspace.select', WorkspaceSelectRequest, (_event, input) => {
    workspaces.select(input.id);
  });

  router.handle('workspace.delete', WorkspaceDeleteRequest, async (_event, input): Promise<ProjectDeletionResult> => {
    if (deps.deleteProject === undefined) throw new Error('Deleting projects is not available.');
    return deps.deleteProject(input.id);
  });

  router.handle('task.deleteThread', ThreadDeleteRequest, async (_event, input): Promise<ThreadDeletionResult> => {
    if (deps.deleteThread === undefined) throw new Error('Deleting threads is not available.');
    return deps.deleteThread(input.threadId);
  });

  router.handle('task.renameThread', ThreadRenameRequest, (_event, input): Task => {
    const { rootTaskId } = renameThread(deps.store, input.threadId, input.title);
    const task = orchestrator.getTask(rootTaskId);
    if (task === undefined) throw new Error('That thread no longer exists.');
    return task;
  });

  router.handle('usage.summary', UsageSummaryRequest, async (_event, input): Promise<UsageSummary> => {
    if (deps.usageSummary === undefined) throw new Error('Usage is not available.');
    // Validation above has already rejected unknown ranges, so this query is
    // exactly the extended overview contract (including `clients` and limits).
    const query: UsageSummaryQuery = {
      range: input.range,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.refreshLimits ? { refreshLimits: true } : {}),
    };
    // Only a manual refresh waits for the CLI probes; initial loads and range
    // changes read the snapshots already stored locally. A temporary
    // provider/CLI failure must not hide the last valid snapshot either way.
    if (query.refreshLimits) await deps.refreshUsageLimits?.().catch(() => undefined);
    return deps.usageSummary(query);
  });

  router.handle(
    'settings.get',
    SettingsGetRequest,
    (_event, input): unknown => {
      const resolved = settings.resolve(input.key);
      // NO_VALUE cannot cross IPC; surface it as null ("no value defined").
      return resolved === NO_VALUE ? null : resolved;
    },
  );

  router.handle('settings.set', SettingsSetRequest, (_event, input) => {
    settings.set(input);
  });

  // ---- Task lifecycle (Requirement 5.1, 5.2, 5.3) ----

  // Create a task (persisted in CREATED, no side effects beyond persistence),
  // then kick off execution fire-and-forget: beginExecution carries the task
  // through CONTEXT_LOADING → PLANNING, with progress streamed via events.
  // Validation failures reject before any task is created and surface as a
  // typed handler error to the renderer.
  const generalWorkspaceId = (): string => {
    if (deps.generalWorkspace === undefined) throw new Error('No project selected');
    return deps.generalWorkspace();
  };
  router.handle(
    'task.create',
    TaskCreateRequest,
    async (_event, input): Promise<Task> => {
      // A sandbox agent starts a new thread on its first available CLI; its
      // thread is bound to it before the run starts, so the first step already
      // gets the agent's sandbox, instructions and fallback order.
      // A fork is a new thread that follows on from a message in another one;
      // a fork of an agent chat stays that agent's chat.
      const fork = input.parentTaskId === undefined ? input.forkFromTaskId : undefined;
      const forkSource = fork !== undefined ? deps.orchestrator.getTask(fork) : undefined;
      const forkAgentId = forkSource !== undefined ? deps.sandboxAgents?.agentForTask(forkSource)?.id : undefined;
      const sandboxAgentId = input.parentTaskId === undefined && fork === undefined ? input.sandboxAgentId : undefined;
      const bindTo = sandboxAgentId ?? forkAgentId;
      const agentId = sandboxAgentId !== undefined && deps.sandboxAgents !== undefined ? deps.sandboxAgents.startingCli(sandboxAgentId, input.agentId) : input.agentId;
      const parentTaskId = input.parentTaskId ?? fork;
      const parentSource = parentTaskId !== undefined ? deps.orchestrator.getTask(parentTaskId) : undefined;
      const parentAgentId = parentSource !== undefined ? deps.sandboxAgents?.agentForTask(parentSource)?.id : undefined;
      const resolvedWorkspaceId = input.workspaceId ?? generalWorkspaceId();
      if(input.checkoutId){
        authorizeCheckout(_event,resolvedWorkspaceId,input.checkoutId);
        if(parentTaskId||bindTo||input.runOptions?.startCommit)throw new Error('Select a checkout only when starting a new local thread.');
        const workspace=workspaces.get(resolvedWorkspaceId);
        if(!workspace)throw new Error('Project unavailable');
        await resolveShared(workspace.rootPath,input.checkoutId);
      }
      const delegated = input.checkoutId ? undefined : await deps.onTaskCreate?.({
        workspaceId: resolvedWorkspaceId,
        objective: input.objective,
        ...(input.acceptanceCriteria !== undefined ? { acceptanceCriteria: input.acceptanceCriteria } : {}),
        ...(parentTaskId !== undefined ? { parentTaskId } : {}),
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        ...((bindTo ?? parentAgentId) !== undefined ? { sandboxAgentId: (bindTo ?? parentAgentId)! } : {}),
        ...(input.plan === true && (bindTo ?? parentAgentId) === undefined ? { plan: true } : {}),
        ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
        ...(input.attachmentIds !== undefined && input.attachmentIds.length > 0 ? { attachmentIds: input.attachmentIds } : {}),
      });
      if (delegated !== undefined) {
        if (bindTo !== undefined && deps.sandboxAgents !== undefined) {
          deps.sandboxAgents.bindThread(delegated.threadId ?? delegated.id, bindTo);
        }
        return delegated;
      }
      let inheritedSharedCheckout: string | undefined;
      if (fork !== undefined && input.shareParentCheckout === true && forkSource !== undefined && input.checkoutId === undefined) {
        const workspace = workspaces.get(resolvedWorkspaceId);
        if (workspace !== undefined) {
          const parentKey = forkSource.threadId ?? forkSource.id;
          const parentShared = sharedCheckout(deps.store, parentKey);
          if (parentShared !== undefined) {
            inheritedSharedCheckout = parentShared;
          } else {
            try {
              const info = await existingCheckout(deps.store, workspace.rootPath, parentKey);
              const id = checkoutId(info.path);
              const listed = await checkouts(workspace.rootPath);
              if (listed.some((c) => c.id === id)) inheritedSharedCheckout = id;
            } catch {
              // Non-git workspace or parent has no registered worktree yet.
            }
          }
        }
      }
      const effectiveSharedCheckout = input.checkoutId ?? inheritedSharedCheckout;
      return deps.runner.create({workspaceId:resolvedWorkspaceId,objective:input.objective,...(input.attachmentIds ? {attachmentIds:input.attachmentIds}:{}),...(input.acceptanceCriteria ? {acceptanceCriteria:input.acceptanceCriteria}:{}),...(parentTaskId ? {parentTaskId}:{}),...(fork !== undefined ? {fork:true}:{}),...(agentId ? {agentId}:{}),...(input.plan === true && bindTo === undefined ? {plan:true}:{}),...(input.runOptions||effectiveSharedCheckout ? {runOptions:{...parseRunOptions(input.runOptions),...(effectiveSharedCheckout?{sharedCheckout:effectiveSharedCheckout}:{})}}:{}),
        onCreated: (task: Task) => {
          if (bindTo !== undefined && deps.sandboxAgents !== undefined) {
            deps.sandboxAgents.bindThread(task.threadId ?? task.id, bindTo);
          }
          if (input.slackReply !== undefined) {
            deps.onTaskSlackReply?.(task, input.slackReply);
          }
        }});
    },
  );

  // A message sent while the thread's task is working: steer (interrupt and
  // run next) or queue (run after it finishes). Stored durably in main.
  router.handle('task.enqueue', TaskEnqueueRequest, async (_event, input) => deps.runner.enqueueMessage({
    taskId: input.taskId, objective: input.objective, mode: input.mode,
    ...(input.acceptanceCriteria ? { acceptanceCriteria: input.acceptanceCriteria } : {}),
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.runOptions ? { runOptions: parseRunOptions(input.runOptions) } : {}),
    ...(input.attachmentIds ? { attachmentIds: input.attachmentIds } : {}),
  }));
  router.handle('task.queueList', TaskQueueListRequest, (_event, input) => deps.runner.listQueuedMessages(input.threadId));
  router.handle('task.queueEdit',TaskQueueEditRequest,(_e,i)=>deps.runner.editQueuedMessage(i.id,i.objective,i.sendNow,i.attachmentIds));
  router.handle('task.queueCancel', TaskQueueCancelRequest, async (_event, input): Promise<void> => { await deps.runner.cancelQueuedMessage(input.id); });
  router.handle('task.steerSupport', TaskSteerSupportRequest, (_event, input): { inPlace: boolean } => ({ inPlace: deps.runner.canSteerInPlace(input.taskId) }));
  router.handle('task.suggestNext', TaskSuggestNextRequest, async (_event, input): Promise<{ text: string } | null> => {
    const text = await deps.suggestNextPrompt?.(input.taskId).catch(() => undefined);
    return text !== undefined ? { text } : null;
  });
  router.handle('delegation.list', DelegationListRequest, (_event, input) => {
    return deps.subagents?.lineage(input.threadKey) ?? { threadKey: input.threadKey, children: [] };
  });
  router.handle('delegation.childKeys', DelegationChildKeysRequest, (): string[] => {
    return deps.subagents !== undefined ? [...deps.subagents.allChildThreadKeys()] : [];
  });
  router.handle('delegation.activeParentKeys', DelegationActiveParentKeysRequest, (): string[] => {
    return deps.subagents !== undefined ? [...deps.subagents.activeParentThreadKeys()] : [];
  });
  router.handle('delegation.send', DelegationSendRequest, async (_event, input) => {
    if (deps.subagents === undefined) throw new Error('Subagent orchestration is not available.');
    return deps.subagents.sendToChild(input.delegationId, input.message);
  });
  router.handle('delegation.cancel', DelegationCancelRequest, async (_event, input) => {
    return (await deps.subagents?.cancelDelegation(input.delegationId)) ?? null;
  });

  router.handle(
    'task.cancel',
    TaskCancelRequest,
    async (_event, input): Promise<void> => {
      await orchestrator.cancelTask(input.id);
    },
  );

  router.handle('task.get', TaskGetRequest, (_event, input): Task => {
    const task = orchestrator.getTask(input.id);
    if (task === undefined) {
      throw new Error(`Task ${input.id} not found`);
    }
    return task;
  });

  router.handle(
    'task.listActive',
    TaskListActiveRequest,
    (): Task[] => orchestrator.listActive(),
  );

  // ---- Resume Center (Requirement 8.5–8.8) ----

  // The boot-time reconciliation snapshot the Resume Center UI renders. Served
  // from the ResumeCenter's cached onBoot result so a renderer request never
  // re-probes adapter liveness.
  router.handle(
    'resume.snapshot',
    ResumeSnapshotRequest,
    (): ResumeSnapshot => resumeCenter.snapshot(),
  );

  // Carry out a per-task Resume Center action (resume / inspect / restart /
  // discard). The confirmation gate for a consequential resume (8.7) and for a
  // discard (8.8) is enforced inside the service: an unconfirmed consequential
  // resume or discard returns `confirmation_required` and performs no action.
  router.handle(
    'resume.act',
    ResumeActRequest,
    async (_event, input): Promise<ResumeActResult> => {
      const mutatesExecution = input.action === 'resume' || input.action === 'restart';
      if (mutatesExecution && (deps.runner.isRunning(input.taskId) || resumeInFlight.has(input.taskId))) {
        throw new Error('Task execution is already active. Inspect or cancel it before resuming.');
      }
      if (mutatesExecution) resumeInFlight.add(input.taskId);
      try {
        const result = await resumeService.act({
          taskId: input.taskId,
          action: input.action,
          ...(input.confirmed !== undefined ? { confirmed: input.confirmed } : {}),
        });
        if (result.status === 'applied' || result.status === 'noop') {
          resumeCenter.dismiss(input.taskId);
        }
        if (result.status === 'applied' && result.state === 'VERIFYING') deps.runner.drive(input.taskId);
        return result;
      } finally {
        if (mutatesExecution) resumeInFlight.delete(input.taskId);
      }
    },
  );

  // ---- Agent CLI Catalog (Requirement 4.1, 4.5, 5.1, 5.7, 6.1–6.3) ----

  // The last-scanned view of every supported CLI. Served from the catalog's
  // cache so a plain list never re-probes PATH (Requirement 4.1).
  router.handle(
    'cli.catalog.list',
    CliCatalogListRequest,
    (): CatalogEntryView[] => cliCatalog.list(),
  );

  // Explicitly re-evaluate every entry against PATH, reconcile the Registry,
  // and return the refreshed views (Requirement 4.5).
  router.handle(
    'cli.catalog.rescan',
    CliCatalogRescanRequest,
    (): CatalogEntryView[] => cliCatalog.rescan(),
  );

  // The exact command an install would run, for display in the confirm step.
  // Unknown ids and unconfigured entries throw, mapped to a typed
  // handler error by the router (Requirement 5.1, 5.7).
  router.handle(
    'cli.catalog.installCommand',
    CliCatalogInstallCommandRequest,
    (_event, input): string => cliCatalog.installCommand(input.entryId),
  );

  // Install an entry behind the confirmation gate; an unconfirmed request runs
  // nothing and returns `confirmation_required` (Requirement 6.1, 6.2, 6.3).
  router.handle(
    'cli.catalog.install',
    CliCatalogInstallRequest,
    (_event, input): Promise<InstallOutcome> =>
      cliCatalog.install({ entryId: input.entryId, confirmed: input.confirmed }),
  );

  // ---- Data control & external-flow consent (Requirement 21) ----

  // The current user-configurable data-control settings (retention, indexing,
  // sync), with local-first defaults filled in (Requirement 21.2, 21.5).
  router.handle(
    'dataControl.getSettings',
    DataControlGetSettingsRequest,
    (): DataControlSettings => dataControl.getSettings(),
  );

  // Update one or more settings; omitted fields keep their current value.
  // Returns the resolved settings after the update (Requirement 21.2).
  router.handle(
    'dataControl.setSettings',
    DataControlSetSettingsRequest,
    (_event, input): DataControlSettings => dataControl.updateSettings(input),
  );

  // The active (non-revoked) external-flow consents (Requirement 21.4, 21.5).
  router.handle(
    'dataControl.listConsents',
    DataControlListConsentsRequest,
    (): ExternalFlowConsent[] => dataControl.listConsents(),
  );

  // Grant / revoke the user's explicit consent to external flows per provider.
  router.handle(
    'dataControl.grantConsent',
    DataControlGrantConsentRequest,
    (_event, input): ExternalFlowConsent =>
      dataControl.grantConsent(input.provider),
  );

  router.handle(
    'dataControl.revokeConsent',
    DataControlRevokeConsentRequest,
    (_event, input): void => {
      dataControl.revokeConsent(input.provider);
    },
  );

  // Delete stored data for the given target and return a completion
  // confirmation the UI displays (Requirement 21.3).
  router.handle(
    'dataControl.delete',
    DataControlDeleteRequest,
    async (_event, input): Promise<DataDeletionResult> => {
      if ((input.target === 'tasks' || input.target === 'all') && orchestrator.listActive().length > 0) {
        throw new Error('Cancel active tasks before deleting task history.');
      }
      const result = dataControl.deleteStoredData(input.target);
      try { await deps.flushMemories?.(); }
      catch (error) {
        if (!(error instanceof Mem0Error)) throw error;
        result.memoryCleanupPending = true;
        result.confirmation += ' Remote memory cleanup is pending and will retry automatically.';
      }
      return result;
    },
  );
}
