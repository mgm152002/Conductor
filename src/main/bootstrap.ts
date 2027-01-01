import {LocalProfiles} from './desk/profiles';
import { AttachmentService } from './attachments/attachment-service';
import { registerAttachmentHandlers } from './ipc/register-attachments';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { IpcMain } from 'electron';
import { SqliteStore } from './db/store';
import { WorkspaceService } from './domain/workspace-service';
import { SettingsService } from './domain/settings-service';
import { AuditLog } from './domain/audit-log';
import { PermissionService } from './domain/permission-service';
import { DataControlService } from './domain/data-control-service';
import { Registry } from './registry/registry';
import { TaskStateMachine } from './orchestrator/state-machine';
import { TaskCanceller } from './orchestrator/cancellation';
import { Orchestrator } from './orchestrator/orchestrator';
import { ResumeCenter } from './orchestrator/resume-center';
import { ResumeService } from './orchestrator/resume-service';
import { LimitRecovery, LIMIT_AUTO_RESUME_KEY, limitResetAt } from './orchestrator/limit-recovery';
import { SubagentService } from './orchestrator/subagent-service';
import { orchestrationGuidance } from '@shared/delegation';
import { AUTO_CONTINUE_AFTER_RESTART_KEY, continueAfterRestart } from './orchestrator/restart-continuation';
import { IpcRouter } from './ipc/router';
import { registerDomainHandlers } from './ipc/register-domain';
import { registerConversationHandlers } from './ipc/register-conversation';
import { ConversationControl } from './orchestrator/conversation-control';
import { TurnRestore } from './domain/turn-restore';
import { DictationService } from './domain/dictation-service';
import { IpcTaskEventEmitter } from './ipc/task-event-emitter';
import { IpcExternalFlowEmitter } from './ipc/external-flow-emitter';
import { DiskManagedStorage } from './storage/managed-storage';
import { CliCatalog } from './catalog/cli-catalog';
import { warmSearchPath } from './catalog/search-path';
import { Screenshots } from './desk/screenshots';
import { CliRegistrar } from './catalog/registrar';
import { ConnectorService } from './connectors/connector-service';
import { IngestionWorker } from './connectors/ingestion-worker';
import { lastAdapterFor, replyFor, resumeTargetFor, threadHistory } from './orchestrator/thread-context';
import { WorkingStyleService } from './domain/working-style-service';
import { syncSkillFiles } from './domain/skill-files';
import { setAgentRoster } from './adapters/agent-roster';
import { ManagedPolicy, policyCandidates } from './policy/managed-policy';
import { AgentAccounts } from './desk/accounts';
import { ACCOUNT_KINDS, accountAdapterId, accountLaunchEnv } from '@shared/agent-accounts';
import { WorkingStyleWriter } from './domain/working-style-writer';
import { captureFinishedTask, composeStepWorkingStyle, isWatchedStep, recordAnsweredQuestion, safeWorkingStyleRunInput } from './domain/working-style-capture';
import { startInterview as startWorkingStyleInterview } from './domain/working-style-interview';
import { extractNoticed } from '@shared/working-style';
import { GENERAL_WORKSPACE_ID, type AgentQuestionRequest, type Task } from '@shared/domain';
import { FilesConnectorLifecycle } from './connectors/files-connector';
import { createMemoryIngestionSink } from './connectors/memory-ingestion-sink';
import { ConnectorRuntime } from './connectors/connector-runtime';
import { IpcConnectorEventEmitter, registerConnectorHandlers } from './ipc/register-connectors';
import { ContextEngine } from './domain/context-engine';
import { MemoryEngine } from './domain/memory-engine';
import { Mem0Client } from './domain/mem0-client';
import { AgentMail } from './sandbox/agentmail';
import { SlackBot } from './sandbox/slack-bot';
import { SlackAgentBridge } from './sandbox/slack-agent-bridge';
import { AGENT_SECRET_ALL, agentSecretOwner, BROWSER_PREFERENCE_KEY, DEVICE_CHROME_PROFILE_KEY, DEVICE_CHROME_VISIBLE_KEY, browserPreferenceOf } from '@shared/sandbox-agents';
import { DeviceChrome } from './sandbox/device-chrome';
import { AgentFlowService } from './sandbox/flow-service';
import { SharedKnowledgeSync } from './sandbox/shared-knowledge';
import { agentMemoryNamespace, SHARED_MEMORY_NAMESPACE } from './sandbox/agent-memory';
import { SkillsService } from './domain/skills-service';
import { SkillTriggerService } from './domain/skill-trigger-service';
import { SkillAuthoringService } from './domain/skill-authoring-service';
import { extractInvoice } from './domain/invoice-extractor';
import { matchPurchaseOrder } from './domain/purchase-order-matcher';
import { SkillOrchestrationService } from './orchestrator/skill-orchestration';
import { WorkflowEngine } from './orchestrator/workflow-engine';
import { PersistentContextProvider } from './orchestrator/persistent-context-provider';
import { TaskRunner } from './orchestrator/task-runner';
import { TaskQueries } from './orchestrator/task-queries';
import { evidenceEvaluator } from './orchestrator/evidence-evaluator';
import { registerKnowledgeHandlers } from './ipc/register-knowledge';
import { GitHubService } from './domain/github-service';
import { registerGitHubHandlers } from './ipc/register-github';
import { PrWatcher, queueThreadFollowUp } from './domain/pr-watcher';
import { registerUpdateHandlers } from './ipc/register-update';
import { UpdateService } from './domain/update-service';
import { registerAutomationHandlers } from './ipc/register-automation';
import { SelfLearningEngine } from './domain/self-learning-service';
import { LearningLoop } from './domain/learning-loop';
import { ProactiveAssistant } from './domain/proactive-assistant-service';
import { ProactiveSignals, connectorSources, suggestionExecutor } from './domain/proactive-signals';
import { SecretStore, ownershipGate } from './secrets/secret-store';
import { SecretsProxy } from './secrets/secrets-proxy';
import { KeychainSecretResolver } from './secrets/keychain-resolver';
import { FileSecretBackend, useMacKeychain } from './secrets/file-secret-store';
import { NetworkAccess, type ConsentGate } from './connectors/network-access';
import { EmailConnectorLifecycle } from './connectors/email-connector';
import { CalendarConnectorLifecycle } from './connectors/calendar-connector';
import { SlackConnectorLifecycle } from './connectors/slack-connector';
import { McpRegistry } from './mcp/mcp-registry';
import { SdkMcpTransport } from './mcp/sdk-transport';
import { McpService, type MarketplaceCatalog } from './mcp/mcp-service';
import { CliMcpManager } from './mcp/cli-mcp';
import { SANDBOX_IMAGE, SandboxManager } from './sandbox/sandbox-manager';
import { fileMimeType } from './artifacts/file-preview';
import { SandboxGateway } from './sandbox/sandbox-gateway';
import { SandboxAgentService } from './sandbox/sandbox-agents';
import { GITHUB_OAUTH_CLIENT_ID_KEY } from '@shared/mcp';
import { configuredDeviceOAuthProviders, GitHubDeviceOAuthProvider, McpOAuthService } from './mcp/mcp-oauth';
import { RemoteHostService } from './adapters/remote-hosts';
import { ThreadTierStore } from './phone/thread-tier-store';
import { PhoneControl } from './phone/phone-control';
import { RemoteConductorService } from './remote-conductor/remote-conductor-service';
import { RemoteDelegationService } from './remote-conductor/remote-delegation';
import { CloudFetch } from './remote-conductor/cloud-fetch';
import { SshProvisioner } from './remote-conductor/ssh-provisioner';
import { RemoteCliAuthManager } from './remote-conductor/remote-cli-auth';
import { REMOTE_CONDUCTOR_SCHEMAS } from '@shared/remote-conductor';
import { IpcSuggestionEmitter, registerIntegrationHandlers } from './ipc/register-integrations';
import { ToolApprovalBroker } from './orchestrator/tool-approvals';
import { AgentQuestionBroker } from './orchestrator/agent-questions';
import {resolveShared} from './domain/checkout';
import { ensureWorktree } from './domain/worktree';
import { ensureThreadRepositories, repositoriesForRoot, syncDetectedRepositories } from './domain/multi-repo';
import { runWorktreeSetup } from './domain/repo-config';
import { recordTurn } from './desk/turns';
import { AgentPlanner } from './plan/agent-planner';
import { ModelCatalogService } from './agents/model-catalog';
import { RunResolver } from './agents/run-resolver';
import { assessDifficulty, economyGuidance } from './agents/model-routing';
import { CONTEXT_BUDGET, capContext } from './agents/context-budget';
import { UsageRecorder, usageSummary } from './usage/usage';
import { QuotaRecorder } from './usage/quota';
import { QuotaPollingService } from './usage/quota-polling';
import { ModelPricingService } from './usage/pricing';
import { deleteProject } from './domain/project-deletion';
import { deleteThread } from './domain/thread-deletion';
import { buildTimeline } from '../renderer/lib/timeline';
import { ChatService } from './domain/chat-service';
import { AgentTitleGenerator, ThreadTitleService, TITLE_TIMEOUT_MS } from './domain/thread-title-service';
import { PromptSuggestionService } from './domain/prompt-suggestion-service';
import { AgentPrDescriptionGenerator } from './domain/pr-description';
import { IconService } from './domain/icon-service';
import { ThemeService } from './domain/theme-service';
import { defaultModelKey } from '@shared/model-defaults';
import { IpcChatEventEmitter, registerChatHandlers } from './ipc/register-chat';
import { IpcMiniAppEventEmitter, registerMiniAppHandlers } from './ipc/register-mini-apps';
import { MiniAppService } from './mini-apps/mini-app-service';
import { ElectronMiniAppRunner } from './mini-apps/mini-app-runner';
import { MiniAppMcpServer } from './mini-apps/mini-app-mcp';
import { miniAppsGuidance } from '@shared/mini-apps';
import { AgentLearningAnalyzer } from './domain/learning-analyzer';
import { LearningCronService } from './domain/learning-cron';

// Main-process composition root. Opens the store, runs migrations, constructs
// the domain services, and registers the validated IPC handlers. Later
// milestones extend this with the registry, orchestrator, resume center, and
// a real SQLite-backed audit sink.

export interface BootstrapHost {
  dataDir: string;
  version: string;
  isPackaged: boolean;
  execPath: string;
  ipcMain?: Pick<IpcMain, 'handle'>;
  openExternal(url: string): Promise<void>;
  onBeforeQuit(listener: () => void): void;
  quit(): void;
  marketplaceCatalog?: MarketplaceCatalog;
  renderVisual?: (html: string) => Promise<{ dataBase64: string; width: number; height: number }>;
  /** True when running headless without Electron UI (enables remote control RPC/SSE on PhoneServer). */
  headless?: boolean;
  /** Optional static access token for unattended remote access. */
  accessToken?: string;
}

const HEADLESS_MARKETPLACE: MarketplaceCatalog = {
  search: () => Promise.reject(new Error('MCP marketplace browsing requires the desktop app.')),
  detail: () => Promise.reject(new Error('MCP marketplace browsing requires the desktop app.')),
};

export interface AppServices {
  screenshots:Screenshots;
  localProfiles:LocalProfiles;
  agentAccounts:AgentAccounts;
  policy:ManagedPolicy;
  /** Folder holding conductor.db and the app's JSON state files. */
  dataDir:string;
  threadTitles:ThreadTitleService;
  chat: ChatService;
  chatEvents: IpcChatEventEmitter;
  miniApps: MiniAppService;
  miniAppEvents: IpcMiniAppEventEmitter;
  miniAppMcp: MiniAppMcpServer;
  store: SqliteStore;
  workspaces: WorkspaceService;
  settings: SettingsService;
  audit: AuditLog;
  permissions: PermissionService;
  registry: Registry;
  orchestrator: Orchestrator;
  resumeCenter: ResumeCenter;
  resumeService: ResumeService;
  cliCatalog: CliCatalog;
  connectors: ConnectorService;
  ingestionWorker: IngestionWorker;
  /** Live connector scheduling, file watching and sync coordination. */
  connectorRuntime: ConnectorRuntime;
  /** The renderer emitter connector state changes are surfaced through. */
  connectorEvents: IpcConnectorEventEmitter;
  selfLearning: SelfLearningEngine;
  learningLoop: LearningLoop;
  learningCron: LearningCronService;
  mcp: McpService;
  cliMcp: CliMcpManager;
  sandboxes: SandboxManager;
  sandboxGateway: SandboxGateway;
  sandboxAgents: SandboxAgentService;
  remoteHosts: RemoteHostService;
  remoteConductor: RemoteConductorService;
  secrets: SecretStore;
  phone: PhoneControl;
  /** The renderer emitter proactive suggestions are surfaced through. */
  suggestionEvents: IpcSuggestionEmitter;
  dataControl: DataControlService;
  /** Background and on-demand provider quota snapshot refreshes. */
  quotaPolling: QuotaPollingService;
  /** Public model-pricing catalogue used for token-cost estimates. */
  modelPricing: ModelPricingService;
  router: IpcRouter;
  /** The renderer event emitter the orchestrator streams task progress through. */
  taskEvents: IpcTaskEventEmitter;
  /** The renderer emitter the external-flow indicator is surfaced through. */
  externalFlowEvents: IpcExternalFlowEmitter;
}

export async function bootstrap(host: BootstrapHost): Promise<AppServices> {
  const dataDir = host.dataDir;
  mkdirSync(dataDir, { recursive: true });
  const store = new SqliteStore(join(dataDir, 'conductor.db'));
  await store.migrate();

  // AuditLog is the durable, immutable audit sink the IPC router and the
  // permission service both append through.
  const audit = new AuditLog(store);
  const workspaces = new WorkspaceService(store);
  const settings = new SettingsService(store, workspaces);
  // The user's global "auto-approve everything" toggle, read on every tool call
  // so switching it on also affects sessions that are already running.
  const autoApprove = (): boolean => settings.resolve('execution.autoApprove') === true;
  const permissions = new PermissionService(store, audit);

  // Orchestrator core: the durable state machine, the canceller (which drives
  // in-flight adapter sessions through the registry), and the lifecycle layer
  // that createTask / beginExecution / listActive / cancelTask run through.
  const registry = new Registry();
  // Organization policy (optional, read-only): provider, permission-ceiling and
  // locked-settings restrictions, enforced here in main. Invalid fails closed.
  const policy = ManagedPolicy.load(policyCandidates(dataDir, process.env, !host.isPackaged));
  if (policy.error !== undefined) console.warn('Managed policy:', policy.error);
  registry.setPolicy((id) => policy.providerBlocked(id));
  settings.setPolicy((key) => policy.locked(key));
  permissions.setPolicyCeiling({ cap: (profile) => policy.capProfile(profile), assert: (profile) => { policy.assertProfileAllowed(profile); } });
  const stateMachine = new TaskStateMachine(store, audit);
  const canceller = new TaskCanceller(store, stateMachine, registry, audit);

  // The IPC router doubles as the transport for the renderer event emitter the
  // orchestrator streams RUNNING execution through (task.updated/task.stream).
  const router = new IpcRouter({ ...(host.ipcMain !== undefined ? { ipcMain: host.ipcMain } : {}), audit });
  const taskEvents = new IpcTaskEventEmitter(router);
  const externalFlowEvents = new IpcExternalFlowEmitter(router);
  const chatEvents = new IpcChatEventEmitter(router);
  const miniAppEvents = new IpcMiniAppEventEmitter(router);
  const miniApps = new MiniAppService({ store, dataDir });
  const miniAppRunner = new ElectronMiniAppRunner();
  const miniAppMcp = new MiniAppMcpServer({ service: miniApps, runner: miniAppRunner });
  miniApps.onChange((event) => { miniAppEvents.emit(event); });
  registerMiniAppHandlers(router, miniApps, miniAppRunner);
  const miniAppServerReady = miniApps.start().catch((error: unknown) => {
    console.warn('Mini Apps HTTP server failed to start:', error instanceof Error ? error.message : String(error));
    return '';
  });
  const miniAppMcpReady = miniAppServerReady.then((url) => url ? miniAppMcp.start() : undefined).catch((error: unknown) => {
    console.warn('Mini Apps MCP server failed to start:', error instanceof Error ? error.message : String(error));
    return undefined;
  });
  const miniAppMcpForAgents = async () => {
    const config = await miniAppMcpReady;
    return config !== undefined
      ? { key: config.key, url: config.url, headers: config.headers, tools: [...config.tools] }
      : undefined;
  };
  host.onBeforeQuit(() => { void miniAppMcp.close(); void miniApps.close(); });

  const dataControl = new DataControlService(store, settings, audit, externalFlowEvents);
  const context = new ContextEngine(store);
  const agentMail = new AgentMail({ file: join(dataDir, 'agentmail.json') });
  const slackBot = new SlackBot({ file: join(dataDir, 'slackbot.json') });
  // eslint-disable-next-line prefer-const
  let remoteConductorRef: RemoteConductorService | undefined;
  const cloud = new CloudFetch(() => remoteConductorRef?.status().profiles ?? []);
  host.onBeforeQuit(() => cloud.close());
  const mem0 = new Mem0Client({ fetch: cloud.fetch, connectionFile: join(dataDir, 'mem0-connection.json') });
  const memory = new MemoryEngine(store, Date.now, mem0);
  const persistentContext = new PersistentContextProvider(store, Date.now, memory);
  // Do not prevent relational/workflow startup during a Mem0 outage. Every
  // explicit memory operation retries this durable queue and reports failures.
  const stopMemorySync = memory.startBackgroundSync((error: unknown) => console.warn('Mem0 synchronization pending:', error instanceof Error ? error.message : 'unavailable'));
  host.onBeforeQuit(stopMemorySync);
  const skills = new SkillsService(store, audit);
  // Learned vendor skills: recognition resolves active bindings, authoring
  // captures a validated draft after a completed task, and orchestration wires
  // both into every agent step.
  const skillTriggers = new SkillTriggerService(skills);
  const skillAuthoring = new SkillAuthoringService(store, skills, audit);
  const skillOrchestration = new SkillOrchestrationService({
    store, skills, trigger: skillTriggers, authoring: skillAuthoring, audit,
    extract: extractInvoice, match: matchPurchaseOrder,
    emitter: taskEvents,
  });
  const workflows = new WorkflowEngine(store);

  // Consent gate shared by every outbound integration (connectors, SSH hosts):
  // a provider the user has not allowed is blocked before any I/O.
  const consentGate: ConsentGate = {
    require: (provider, target) => {
      const decision = dataControl.beginExternalFlow({ provider, target });
      if (decision.status === 'blocked') throw new Error(decision.message);
    },
  };
  const grantConsentOnce = (provider: string): void => {
    if (!dataControl.hasConsent(provider)) dataControl.grantConsent(provider);
  };

  // Secrets: values in the macOS Keychain on macOS, or an encrypted local file
  // store on Linux / headless hosts; metadata in SQLite. The proxy only
  // substitutes a secret into a request made by the integration that owns it.
  const fileSecretBackend = useMacKeychain() ? undefined : new FileSecretBackend({ dataDir });
  const secretStore = new SecretStore(store, audit, fileSecretBackend);
  const secretResolver = new KeychainSecretResolver(fileSecretBackend !== undefined ? { reader: fileSecretBackend } : {});
  const secretsProxy = new SecretsProxy(secretResolver, ownershipGate(secretStore), audit);
  const network = new NetworkAccess(secretsProxy, consentGate);

  // Self-learning: outcomes of finished tasks feed routing proposals that the
  // user approves; approved rules steer routing and roll back on regression.
  const selfLearning = new SelfLearningEngine(store, audit);
  const learningLoop = new LearningLoop(store, selfLearning);
  // Learning cron: every 5 minutes the user-approved LLM reviews success
  // rates + logs and proposes routing (auto-approved only in auto mode).
  const learningCron = new LearningCronService({
    settings, audit, learningLoop, engine: selfLearning,
    analyzer: new AgentLearningAnalyzer(registry, join(dataDir, 'learning-sandbox')),
    availableAgents: () => registry.listAdapters().filter((a) => a.available).map((a) => a.id),
  });

  // Proactive mode: answers and noticed preferences become observations; the
  // writer (using the Learning tab's approved LLM) turns them into proposals.
  // Task prompts name the installed agent CLIs and their commands (Gemini is `agy`).
  setAgentRoster(() => registry.listAdapters());
  const workingStyle = new WorkingStyleService(store, skills, settings);
  // Saved skills also live as SKILL.md files, so every CLI finds them by name.
  const writeSkillFiles = (): void => {
    try { syncSkillFiles(workingStyle.listSkills()); } catch (err) { console.warn('[skills] could not write skill files', err); }
  };
  workingStyle.onSkillsChanged = writeSkillFiles;
  // Defer initial skill-file sync so it does not block window creation.
  setImmediate(writeSkillFiles);
  const workingStyleWriter = new WorkingStyleWriter({
    service: workingStyle, registry,
    analyzer: () => {
      const config = learningCron.getConfig();
      return {
        ...(config.analyzerAgentId !== undefined ? { agentId: config.analyzerAgentId } : {}),
        ...(config.analyzerModel !== undefined ? { model: config.analyzerModel } : {}),
      };
    },
    sandboxPath: join(dataDir, 'working-style-writer'),
  });
  const recordNoticed = (scopeKey: string, threadId: string, agent: string, text: string): void => {
    const noticed = extractNoticed(text);
    if (noticed === null) return;
    workingStyle.recordObservation({ source: 'noticed', scopeKey, threadId, agent, payload: noticed });
    workingStyleWriter.schedule();
  };
  // Answers recorded before a restart (or before a Learning LLM was approved) still get processed.
  workingStyleWriter.scheduleIfPending();

  // MCP: servers are added untrusted/disabled; approval enables them, lists
  // their tools, and makes them available to Codex runs (non read-only mode).
  const mcpTransport = new SdkMcpTransport();
  const mcpRegistry = new McpRegistry(store, audit, {
    transport: mcpTransport,
    accessControl: ({ caller }) => caller === 'user' || permissions.allows({ type: 'agent', id: 'orchestrator' }, { kind: 'external_comm' }),
  });
  const openOAuthPage = (url: string): Promise<unknown> => host.openExternal(url);
  const mcpOAuth = new McpOAuthService([
    ...configuredDeviceOAuthProviders(process.env['CONDUCTOR_MCP_OAUTH_PROVIDERS'], { openExternal: openOAuthPage }),
    new GitHubDeviceOAuthProvider({
      // The user's own GitHub OAuth App (Connected apps → MCP servers), read
      // on every sign-in so a change applies without a restart. The env var
      // remains as an override for developers; there is no built-in default.
      clientId: () => {
        const saved = settings.resolve(GITHUB_OAUTH_CLIENT_ID_KEY);
        return typeof saved === 'string' && saved.trim() !== '' ? saved.trim() : (process.env['CONDUCTOR_GITHUB_OAUTH_CLIENT_ID'] ?? '');
      },
      openExternal: openOAuthPage,
    }),
  ]);
  const mcp = new McpService(mcpRegistry, mcpTransport, host.marketplaceCatalog ?? HEADLESS_MARKETPLACE, {
    put: (input) => secretStore.put(input),
    delete: (id) => secretStore.delete(id),
    resolve: (id) => secretResolver.resolve(id),
  }, mcpOAuth);
  // MCP servers live in each agent CLI's own config; Conductor installs them
  // there and keeps the CLIs in step (sync preferences beside the DB).
  const cliMcp = new CliMcpManager({ statePath: join(dataDir, 'mcp-cli-sync.json') });
  // Sandbox agents: named agents that run on the user's CLIs (in their own
  // fallback order) with an AIO Sandbox container per agent for
  // browsing, commands and files, behind Conductor's approval gate. The renderer polls
  // sandbox status while it shows it.
  const sandboxes = new SandboxManager({ browserPolicyFile: join(dataDir, 'sandbox-browser-policy.json') });
  const sandboxGateway = new SandboxGateway(join(dataDir, 'sandbox-tools.json'), SANDBOX_IMAGE);
  // Managed_Local_Storage for artifacts persisted during step execution lives
  // beside the DB under userData.
  const storage = new DiskManagedStorage(join(dataDir, 'blobs'));
  // Agent chats without a project run in this hidden, non-git workspace.
  const AGENT_WORKSPACE_ID = '00000000-0000-4000-8000-0000a6e17000';
  const taskPreferenceScope = (workspaceId: string): string => workspaceId === AGENT_WORKSPACE_ID ? 'global' : workspaceId;
  // Work threads started without a project run in this hidden workspace. It
  // exists from startup so "No project" can be selected like any workspace.
  const ensureGeneralWorkspace = (): string => workspaces.ensureHidden(GENERAL_WORKSPACE_ID, 'General', join(dataDir, 'general-space')).id;
  ensureGeneralWorkspace();
  // Late-bound: the approval broker is created after the orchestrator.
  // eslint-disable-next-line prefer-const
  let sandboxApprover: import('./adapters/tool-gate').ToolApprover | undefined;
  const deviceChrome = new DeviceChrome({ profileDir: join(dataDir, 'agent-chrome'), visible: () => settings.resolve(DEVICE_CHROME_VISIBLE_KEY) === true,
    sourceProfile: () => { const value = settings.resolve(DEVICE_CHROME_PROFILE_KEY); return typeof value === 'string' && value !== '' ? value : 'auto'; } });
  // The user's own Chrome; when it is not open for agents they get Conductor's Chrome instead.
  const currentChrome = new DeviceChrome({ profileDir: join(dataDir, 'agent-chrome'), visible: () => true, attach: true, fallback: deviceChrome });
  host.onBeforeQuit(() => { void deviceChrome.shutdown(); void currentChrome.shutdown(); });
  const sandboxAgents = new SandboxAgentService({
    store, manager: sandboxes, gateway: sandboxGateway,
    browserPreference: () => browserPreferenceOf(settings.resolve(BROWSER_PREFERENCE_KEY)),
    deviceBrowser: () => (deviceChrome.available() ? deviceChrome.session() : undefined),
    currentBrowser: () => (currentChrome.available() ? currentChrome.session() : undefined),
    agentSecrets: (agentId) => {
      const mine = () => secretStore.list().filter((secret) => secret.owner === AGENT_SECRET_ALL || secret.owner === agentSecretOwner(agentId));
      return {
        labels: () => mine().map((secret) => secret.label),
        value: async (label) => { const secret = mine().find((item) => item.label === label); return secret !== undefined ? secretResolver.resolve(secret.id) : undefined; },
      };
    },
    approver: (request, signal) => (sandboxApprover !== undefined ? sandboxApprover(request, signal) : Promise.resolve('decline' as const)),
    autoApprove,
    cliAvailable: (id) => registry.has(id) && registry.resolve(id).record.available,
    mem0,
    mail: agentMail,
    slack: slackBot,
    sharedKnowledge: new SharedKnowledgeSync({ mem0, sources: async () => {
      const out: Array<{ namespace: string; files: Array<{ path: string; content: string }> }> = [];
      for (const volume of await sandboxes.dataVolumes()) {
        const files = await sandboxes.readVolumeFiles(volume).catch(() => []);
        const agent = volume.startsWith('conductor-sandbox-agent-') ? volume.slice('conductor-sandbox-agent-'.length) : undefined;
        out.push({ namespace: agent !== undefined ? agentMemoryNamespace(agent) : SHARED_MEMORY_NAMESPACE, files });
      }
      return out;
    }, stateFile: join(dataDir, 'shared-knowledge.json') }),
    exportDir: join(dataDir, 'agent-space', 'exports'),
    agentWorkspace: () => workspaces.ensureHidden(AGENT_WORKSPACE_ID, 'Agents', join(dataDir, 'agent-space')).id,
    // A file an agent handed back from its sandbox: stored as a blob and
    // linked to the task, so it shows as a card under the agent's reply.
    deliverFile: (taskId, stepId, file) => {
      const blob = storage.put(file.bytes, fileMimeType(file.name, file.bytes));
      store.db.prepare("INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at) VALUES (?, ?, ?, 'artifact', ?, ?)")
        .run(randomUUID(), taskId, stepId, JSON.stringify({ artifactId: blob.id, name: file.name, contentType: blob.contentType, byteLength: blob.byteLength, delivered: true }), blob.createdAt);
      const task = stateMachine.getTask(taskId);
      if (task !== undefined) taskEvents.emit('task.updated', task);
    },
    log: (taskId, stepId, payload) => {
      store.db.prepare("INSERT INTO task_events (id, task_id, step_id, kind, payload, created_at) VALUES (?, ?, ?, 'log', ?, ?)")
        .run(randomUUID(), taskId, stepId, JSON.stringify({ phase: 'execution', ...payload }), new Date().toISOString());
      const task = stateMachine.getTask(taskId);
      if (task !== undefined) taskEvents.emit('task.updated', task);
    },
  });

  const attachments = new AttachmentService(store, storage);
  registerAttachmentHandlers(router, attachments, { headless: host.headless === true });

  // Follow-ups: earlier turns as reference data, and the provider session to
  // resume when the step is pinned to the agent that ran the previous turn.
  const threadInput = (task: Task, capability: string): Record<string, unknown> => {
    const conversation = threadHistory(store, task);
    const resume = resumeTargetFor(store, task, capability);
    return {
      ...(conversation.length > 0 ? { conversation } : {}),
      ...(resume !== undefined ? { resume } : {}),
    };
  };

  // The input every agent step starts from: workspace root, permission mode,
  // project context, thread history, MCP servers and model overrides.
  // Model and effort per run: composer choice, then Settings, then Auto by
  // how demanding the request is (cheap models for quick requests).
  const modelCatalogs = new ModelCatalogService(registry);
  const runResolver = new RunResolver(store, settings, modelCatalogs, (task, agentId) => sandboxAgents.choiceFor(task, agentId));

  // Casual chat: project-free conversation that recalls personal-layer memory
  // for context and resolves its model/effort from the composer, Settings or
  // Auto. It shares the one memory engine and model-catalog instances so a
  // Mem0 health check and the chat picker reflect the same services.
  // Auto thread titles: a background call names each new thread from its
  // first message, replacing the first-characters placeholder. Active threads
  // are named by the model they are running on; backfill of old threads may
  // use any model. Shared by Work threads, casual chats, and PR creation.
  const titleOptions: ConstructorParameters<typeof AgentTitleGenerator>[4] = {
    // Pin the same Settings default model the user's chats run on; a bare
    // session would otherwise start on the CLI's own (possibly broken) default.
    settingsRunChoice: (agentId) => {
      const read = (key: string): string | undefined => {
        const value = settings.resolve(key);
        return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
      };
      const model = read(defaultModelKey(agentId));
      const effort = read(`agents.${agentId}.effort`);
      return model === undefined && effort === undefined ? undefined : {
        ...(model !== undefined ? { model } : {}),
        ...(effort !== undefined ? { effort } : {}),
      };
    },
    // Same-agent fallback model before the next CLI, mirroring run fallback.
    fallbackModel: (agentId) => runResolver.fallbackModel(agentId),
    onError: (message) => { console.warn(message); },
  };
  const titleGenerator = new AgentTitleGenerator(registry, join(dataDir, 'title-sandbox'), modelCatalogs, TITLE_TIMEOUT_MS, titleOptions);
  // Plans how the members of a group split a message: a longer read-only question than a title.
  const groupPlanner = new AgentTitleGenerator(registry, join(dataDir, 'group-plan-sandbox'), modelCatalogs, 60_000, titleOptions);
  const threadTitles = new ThreadTitleService({
    store,
    getTask: (taskId) => stateMachine.getTask(taskId),
    onTaskUpdated: (task) => { taskEvents.emit('task.updated', task); },
    generate: (objective, pin) => titleGenerator.generate(objective, pin),
    // An active work thread is named by the model it is running on: the
    // composer's agent pick (saved in run_options before titles are
    // scheduled) with its resolved model/effort. Auto threads have no
    // selected agent yet at creation, so they stay unpinned. Backfill
    // (scheduleRecent) never asks for a pin — any model may name old threads.
    pinFor: (task) => {
      const { mainAgentId } = runResolver.options(task.id);
      if (mainAgentId === undefined) return undefined;
      const run = runResolver.resolve(task, { role: 'main', agents: [mainAgentId] }).runs[mainAgentId];
      return {
        agentId: mainAgentId,
        ...(run?.model !== undefined ? { model: run.model } : {}),
        ...(run?.effort !== undefined ? { effort: run.effort } : {}),
      };
    },
  });

  // Late-bound reference so chat, task, flow, and workflow handlers can
  // transparently delegate work to a Cloud host while staying in the Local UI.
  // eslint-disable-next-line prefer-const
  let remoteDelegationRef: RemoteDelegationService | undefined;
  // Suggested next prompt for idle Work threads, generated by the same pinned
  // background call as titles; never for threads delegated to a remote host.
  const promptSuggestions = new PromptSuggestionService({
    store,
    getTask: (taskId) => stateMachine.getTask(taskId),
    generate: (prompt, description, pin) => titleGenerator.generateText(prompt, description, pin),
    pinFor: (task) => {
      const { mainAgentId } = runResolver.options(task.id);
      if (mainAgentId === undefined) return undefined;
      const run = runResolver.resolve(task, { role: 'main', agents: [mainAgentId] }).runs[mainAgentId];
      return { agentId: mainAgentId, ...(run?.model !== undefined ? { model: run.model } : {}), ...(run?.effort !== undefined ? { effort: run.effort } : {}) };
    },
    isRemote: (task) => remoteDelegationRef?.resolveHost([`thread:${task.threadId ?? task.id}`]) !== undefined,
  });

  const chat = new ChatService(
    store, registry, join(dataDir, 'chat-sandbox'),
    (snapshot) => chatEvents.emit(snapshot),
    {
      memory, catalogs: modelCatalogs, settings, attachments,
      onDelta: (delta) => chatEvents.emitDelta(delta),
      contextWindow: (model, adapterId) => modelPricing.contextWindowFor(model, adapterId),
      mcpServers: async () => {
        const [userServers, appsServer] = await Promise.all([mcp.forAgents(), miniAppMcpForAgents()]);
        return appsServer !== undefined ? [...userServers, appsServer] : userServers;
      },
      generateTitle: (firstMessage, pin) => threadTitles.generateTitle(firstMessage, pin),
      workingStyle: {
        enabled: () => workingStyle.getConfig().proactiveMode,
        onReplyComplete: (threadId, agent, text) => { recordNoticed('global', threadId, agent, text); },
        runInput: (agentId) => safeWorkingStyleRunInput({ service: workingStyle, workspaceId: null, agentId, watched: true }),
      },
    },
  );
  registerChatHandlers(router, chat, {
    onSend: (input) => {
      if (remoteDelegationRef === undefined) return undefined;
      const existingThread = input.threadId !== undefined ? (() => { try { return chat.get(input.threadId); } catch { return undefined; } })() : undefined;
      const spaceId = existingThread?.thread.spaceId ?? input.spaceId;
      const hostId = remoteDelegationRef.resolveHost(
        input.threadId !== undefined
          ? [`chat:${input.threadId}`]
          : ['chat:new'],
      );
      if (hostId === undefined) return undefined;
      const conv = remoteDelegationRef.runDelegatedChat(hostId, {
        content: input.content,
        ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
        ...(spaceId !== undefined && spaceId !== null ? { spaceId } : {}),
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
        ...(input.attachments !== undefined && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
      });
      if (input.threadId === undefined) {
        remoteDelegationRef.setDelegation(`chat:${conv.thread.id}`, hostId);
        remoteDelegationRef.setDelegation('chat:new', null);
      }
      return conv;
    },
  });
  // Personal chats created before auto-titles (or whose title call failed)
  // still show the first-message placeholder; name the recent ones now.
  void chat.backfillTitles(10).catch(() => undefined);

  // One worktree per thread, created before the agent's first step runs.
  // Follow-ups in the thread reuse it; non-Git projects run in place.
  const worktrees = new Map<string, Promise<string>>();
  const threadRoot = (task: Task): Promise<string> => {
    const root = workspaces.get(task.workspaceId)!.rootPath;
    const key = task.threadId ?? task.id;
    const cached = worktrees.get(key);
    if (cached !== undefined) return cached;
    const options=runResolver.options(key);
    // Multi-repository projects get a thread folder with a worktree per
    // repository; repositories are (re)detected when a thread starts.
    const checkout=async()=>{
      const repos=task.id===key?await syncDetectedRepositories(store,task.workspaceId,root).catch(()=>repositoriesForRoot(store,root)):repositoriesForRoot(store,root);
      return repos.length?ensureThreadRepositories(root,key,repos,options.startCommit):ensureWorktree(root,key,options.startCommit);
    };
    const pending = (options.sharedCheckout?resolveShared(root,options.sharedCheckout):checkout()).then(async info=>{
      // A worktree created just now runs the repository's setup commands
      // (`.conductor/config.json`); the result is reported in the thread.
      if('created' in info&&info.created)await runWorktreeSetup({store,notify:(id)=>{const t=stateMachine.getTask(id);if(t)taskEvents.emit('task.updated',t);}},task.id,root,info.path).catch(()=>undefined);
      return info.path;
    }).finally(()=>{
      // Only share concurrent setup. Recheck the checkout on later turns.
      worktrees.delete(key);
    });
    worktrees.set(key, pending);
    return pending;
  };

  const executionInput = async (task: Task, step: { description: string; requiredCapability: string }): Promise<Record<string, unknown>> => {
    // The thread's own mode (composer), inherited by follow-ups, capped at the global profile.
    const mode = runResolver.permissionMode(task, permissions.grantsFor({type:'agent',id:'orchestrator'})[0]?.profile ?? 'read_only');
    const difficulty = assessDifficulty(task.objective);
    const targetAgent = step.requiredCapability.startsWith('objective.fulfill.')
      ? step.requiredCapability.slice('objective.fulfill.'.length) : undefined;
    const resolved = runResolver.resolve(task, {
      role: 'main', difficulty,
      ...(targetAgent !== undefined ? { agents: [targetAgent] } : {}),
    });
    const guidance = economyGuidance(difficulty);
    // Learned skills are resolved for every planned step. A match attaches its
    // untrusted reference data; no match adds first-time authoring guidance.
    // Usage is recorded when the step actually starts, not while planning.
    const prepared = skillOrchestration.prepareStep({
      task, step, recordUsage: false, ...(guidance ? { guidance } : {}),
    });
    return {objective:task.objective,description:step.description,acceptanceCriteria:task.acceptanceCriteria,
      rootPath: await threadRoot(task),
      mode,
      attachments: await runner.executionAttachments(task),
      ...threadInput(task, step.requiredCapability),
      ...(resolved.models ? { models: resolved.models } : {}),
      ...(resolved.efforts ? { efforts: resolved.efforts } : {}),
      runs: resolved.runs,
      difficulty,
      ...(prepared.contextData.length > 0 ? { contextData: prepared.contextData } : {}),
      ...(prepared.guidance ? { guidance: prepared.guidance } : {}),
    };
  };

  // Token usage per agent session, and the agent display names it is shown with.
  const usage = new UsageRecorder(store);
  const quota = new QuotaRecorder(store);
  const quotaPolling = new QuotaPollingService({ quota });
  const modelPricing = new ModelPricingService({rulesFile:join(dataDir,'model-prices.json')});
  const agentName = (id: string): string => (registry.has(id) ? registry.resolve(id).record.name : id);

  // T3-style dynamic subagent orchestration: injects `orchestrator_capabilities`,
  // `delegate_task`, `task_status`, and `task_cancel` as a loopback MCP server
  // into every Work thread step so agents delegate dynamically on demand.
  const subagentSessions = new Map<string, () => void>();
  // eslint-disable-next-line prefer-const
  let subagentsRef: SubagentService | undefined;
  const disposeSubagentSession = (taskId: string): void => {
    subagentSessions.get(taskId)?.();
    subagentSessions.delete(taskId);
  };

  // Plan mode: a chosen agent writes requirements and a task list; each task
  // runs on its agent and independent tasks run in parallel.
  const planner = new AgentPlanner({
    store, registry, usage, quota, emitter: taskEvents, agentName,
    getTask: (id) => stateMachine.getTask(id),
    baseInput: async (task, requiredCapability) => ({
      ...await executionInput(task, { description: 'Write the plan', requiredCapability }),
      contextData: capContext(await persistentContext.resolveContent({ workspaceId: task.workspaceId, taskId: task.id }, task.contextRefs), CONTEXT_BUDGET[assessDifficulty(task.objective)]),
    }),
    // A plan task's own choice replaces the planner's for its agent.
    resolveRun: (task, _agentId, difficulty) => {
      const r = runResolver.resolve(task, { role: 'subagent', difficulty });
      return { models: r.models ?? {}, efforts: r.efforts ?? {}, runs: r.runs };
    },
    warm: (ids) => modelCatalogs.warm(ids),
  });

  const orchestrator = new Orchestrator(
    store,
    stateMachine,
    workspaces,
    canceller,
    audit,
    {
      registry, permissions, emitter: taskEvents, storage, planner, usage, quota,
      contextProvider: persistentContext,
      criterionEvaluator: evidenceEvaluator(store),
      // CLI agents can have side effects; retries are explicit through the UI.
      maxStepRetries: 0,
      historicalPerformance: (adapterId, capabilityId) => learningLoop.routingScore(adapterId, capabilityId),
      fallbackModel: (id) => runResolver.fallbackModel(id),
      fallbackOrder: (task) => sandboxAgents.fallbackOrder(task),
      limitResetAt: (adapterId) => limitResetAt(store, adapterId),
      executionInput,
      resolveInput: async (step, base) => {
        const task = stateMachine.getTask(step.taskId);
        if (!task) throw new Error('Task no longer exists');
        // Turn diffs: snapshot the checkout as this step starts.
        if (typeof base['rootPath'] === 'string') await recordTurn(store, task.id, step.id, base['rootPath']).catch(() => undefined);
        const persistent = capContext(await persistentContext.resolveContent({ workspaceId: task.workspaceId, taskId: task.id }, task.contextRefs), CONTEXT_BUDGET[assessDifficulty(task.objective)]);
        // Re-resolve immediately before the adapter starts so a skill edited
        // between planning and execution is applied at its current version.
        // Persistent context is included so invoice text or a purchase order
        // carried as a context item participates in recognition and matching.
        // A sandbox agent's thread: its gateway (sandbox tools) and standing
        // instructions for this step.
        const sandboxRun = await sandboxAgents.prepareStep(task, step.id, (base['mode'] as import('@shared/domain').PermissionProfile | undefined) ?? 'read_only');
        const prepared = skillOrchestration.prepareStep({
          task, step,
          contextData: [
            ...(Array.isArray(base['contextData']) ? base['contextData'] as unknown[] : []),
            ...persistent,
          ],
          ...(typeof base['guidance'] === 'string' ? { guidance: base['guidance'] } : {}),
        });
        const watched = isWatchedStep(base['mode'], sandboxRun?.interactive);
        const style = safeWorkingStyleRunInput({
          service: workingStyle, workspaceId: task.workspaceId,
          agentId: step.assignedAdapterId ?? '', watched,
        });
        const styled = composeStepWorkingStyle({
          guidance: [sandboxRun?.guidance, prepared.guidance].filter((part) => part !== undefined && part !== '').join('\n\n'),
          hadGuidance: !!prepared.guidance || sandboxRun !== undefined,
          contextData: prepared.contextData,
        }, style);
        const subagentSession = sandboxRun === undefined && subagentsRef !== undefined && typeof base['rootPath'] === 'string'
          ? await subagentsRef.openMcpSession({
              parentTask: task,
              parentRootPath: base['rootPath'],
              parentMode: (base['mode'] as import('@shared/domain').PermissionProfile | undefined) ?? 'read_only',
              ...(step.assignedAdapterId !== undefined ? { parentAgentId: step.assignedAdapterId } : {}),
            }).catch(() => undefined)
          : undefined;
        if (subagentSession !== undefined) {
          disposeSubagentSession(task.id);
          subagentSessions.set(task.id, subagentSession.dispose);
        }
        const subagentGuide = subagentSession !== undefined && subagentsRef !== undefined
          ? orchestrationGuidance(subagentsRef.isChildThread(task.threadId ?? task.id))
          : undefined;
        const appsServer = base['mode'] !== 'read_only' ? await miniAppMcpForAgents() : undefined;
        const appsGuide = appsServer !== undefined ? miniAppsGuidance() : undefined;
        const combinedGuidance = [styled.guidance, subagentGuide, appsGuide].filter((part) => part !== undefined && part !== '').join('\n\n');
        const stepMcpServers = [
          ...(base['mode'] !== 'read_only' ? await mcp.forAgents() : []),
          ...(appsServer !== undefined ? [appsServer] : []),
          ...(sandboxRun !== undefined ? [sandboxRun.server] : []),
          ...(subagentSession !== undefined ? [{ key: subagentSession.key, url: subagentSession.url, tools: [...subagentSession.tools] }] : []),
        ];
        return {
          ...base,
          // Resolve Keychain-backed MCP credentials only now, immediately
          // before adapter start. They are never serialized into task_steps.
          ...(stepMcpServers.length > 0 ? { mcpServers: stepMcpServers } : {}),
          ...(sandboxRun !== undefined ? { sandboxOnly: true, sandboxQuestions: watched } : {}),
          contextData: styled.contextData,
          ...(combinedGuidance !== '' ? { guidance: combinedGuidance } : {}),
        };
      },
      onStepSettled: (taskId) => {
        planner.refresh(taskId);
        const task = stateMachine.getTask(taskId);
        // The step's sandbox gateway closes; the sandbox idles out later so a
        // follow-up in the same thread keeps its browser and files.
        if (task !== undefined && ['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'RECOVERABLE_INTERRUPTION'].includes(task.state)) {
          sandboxAgents.release(task);
          disposeSubagentSession(taskId);
        }
        if (task !== undefined) taskEvents.emit('task.updated', task);
      },
    },
  );

  // PR bodies are written by an agent from the finished change (commits,
  // files, diff) via the same pinned economy-model call as thread titles.
  const prDescriptions = new AgentPrDescriptionGenerator(
    (prompt, description) => titleGenerator.generateText(prompt, description),
  );

  // GitHub integration: per-project token (Keychain/secret store), auto-PR on completion.
  const github = new GitHubService({
    store, workspaces, secrets: secretStore,
    resolveSecret: (secretId) => secretResolver.resolve(secretId),
    getTask: (taskId) => stateMachine.getTask(taskId),
    onTaskUpdated: (task) => { taskEvents.emit('task.updated', task); },
    ensureThreadTitle: (task) => threadTitles.ensure(task),
    generatePrDescription: (context) => prDescriptions.generate(context),
    openExternal: (url) => host.openExternal(url),
    // "Work on PR": a new thread whose worktree starts at the fetched PR head.
    startThread: ({ workspaceId, objective, startCommit }) => runner.create({ workspaceId, objective, runOptions: { startCommit } }),
  });

  // Task continuity / Resume Center: boot reconciliation (task 11.1). It shares
  // the store, state machine, registry, and audit log so every state change
  // still goes through the write-ahead transition primitive. onBoot reconciles
  // every non-terminal task against real session liveness and filesystem drift,
  // classifying each as RESUMABLE / RECOVERABLE_INTERRUPTION / BLOCKED.
  const resumeCenter = new ResumeCenter(store, stateMachine, registry, audit, {
    storage,
  });

  // The Resume Center action handler (task 11.2): carries out
  // resume/inspect/restart/discard behind `resume.act`. It drives execution
  // through the orchestrator and the canceller so every state change still
  // goes through the write-ahead primitive, and streams task.updated to the
  // renderer through the same emitter the orchestrator uses.
  const resumeService = new ResumeService(
    store,
    stateMachine,
    orchestrator,
    canceller,
    audit,
    { emitter: taskEvents },
  );

  // Agent CLI Catalog: the façade over PATH discovery, status derivation, the
  // registrar, and the confirmation-gated install service. The registrar syncs
  // the shared Registry so an installed CLI is surfaced as a LocalCliAdapter;
  // discovery and the command runner default to the real implementations.
  // Per-tool-call approvals: in Assisted execution every agent CLI asks
  // Conductor before each command / file change (Codex over app-server,
  // Claude Code via its permission prompt tool, OpenCode and Kiro over ACP,
  // Antigravity via a PreToolUse hook).
  const toolApprovals = new ToolApprovalBroker(store, permissions, (taskId) => {
    taskEvents.emit('task.updated', orchestrator.getTask(taskId));
    subagentsRef?.onInteractionChanged(taskId);
  });
  sandboxApprover = (request, signal) => toolApprovals.request(request, signal);
  // Agent questions (Codex requestUserInput, MCP elicitation, ACP question
  // tools) park here until the user answers in the thread.
  const agentQuestions = new AgentQuestionBroker((request) => {
    taskEvents.emit('question.requested', request);
  }, (request, answers) => {
    try {
      recordAnsweredQuestion({
        service: workingStyle,
        scheduleWriter: () => { workingStyleWriter.schedule(); },
        // A chat thread's questions carry the thread id; Work questions a task id.
        isChatThread: (id) => { try { chat.get(id); return true; } catch { return false; } },
        taskWorkspaceId: (id) => {
          const task = orchestrator.getTask(id);
          return task !== undefined && flows.agentIdForTask(id) === undefined ? taskPreferenceScope(task.workspaceId) : undefined;
        },
      }, request, answers);
    } catch (err) { console.warn('[working-style] could not record an answer', err); }
  });
  const beforeAgentStart = (provider:string) => {
    const decision = dataControl.beginExternalFlow({provider,target:'Agent CLI provider'});
    if (decision.status === 'blocked') throw new Error(decision.message);
  };
  const screenshots=new Screenshots(join(dataDir,'screenshot-cache'));
  const localProfiles=new LocalProfiles(dataDir,registry,(request,signal)=>toolApprovals.request(request,signal),(prompt,signal)=>agentQuestions.ask(prompt,signal),beforeAgentStart,!host.headless,screenshots);
  const cliRegistrar = new CliRegistrar(registry, undefined, beforeAgentStart, (request, signal) => toolApprovals.request(request, signal), autoApprove, (prompt, signal) => agentQuestions.ask(prompt, signal),host.headless?undefined:screenshots);
  // Claude Code / Codex account profiles: the same adapters with an isolated config folder.
  const agentAccounts = new AgentAccounts(dataDir, registry, (account) => cliRegistrar.accountAdapter(ACCOUNT_KINDS[account.kind].adapter, accountAdapterId(account), account.name,
    { env: accountLaunchEnv(account), args: account.args }), !host.headless);
  const cliCatalog = new CliCatalog({ registrar: cliRegistrar });
  // Proactive assistant: suggestions from stuck tasks, repeated failures, new
  // email questions and upcoming events. Suggest-only unless an auto-run rule
  // exists and permissions allow; external side effects always wait.
  const suggestionEvents = new IpcSuggestionEmitter(router);
  // Assigned after the assistant is constructed; callbacks read it later.
  // eslint-disable-next-line prefer-const
  let runnerRef: TaskRunner | undefined;
  const assistant = new ProactiveAssistant(store, audit, permissions, connectorSources(store), suggestionEvents, suggestionExecutor({
    retryTask: async (taskId) => { runnerRef?.drive(taskId); },
    resumeTask: async (taskId) => {
      const result = await resumeService.act({ taskId, action: 'resume' });
      if (result.status === 'confirmation_required') throw new Error('Open the thread to confirm resuming this task.');
    },
    createTask: async (input) => { await runnerRef?.create(input); },
  }));
  const signals = new ProactiveSignals(store, assistant, () => workspaces.activeWorkspaceId());

  const runner = new TaskRunner({attachments,store,orchestrator,stateMachine,permissions,registry,audit,emitter:taskEvents,toolApprovals,planMode:planner,
    runOptions: runResolver, warmModels: (ids) => modelCatalogs.warm(ids),
    onThreadCreated: (task) => { threadTitles.schedule(task); },
    onFinished: (task) => {
      // Title generation at creation competes with the just-started work
      // agent and can lose to a quota/free-limit failure; retry once the
      // thread settles (still only fills an empty title) instead of leaving
      // the placeholder until the next app launch's backfill.
      const root = stateMachine.getTask(task.threadId ?? task.id);
      if (root !== undefined) threadTitles.schedule(root);
      // Finalize skill usage with the real outcome before learning, then let
      // authoring capture a validated first-time draft from the final response.
      skillOrchestration.onTaskFinished(task);
      learningLoop.onTaskFinished(task);
      void signals.onTaskFinished(task);
      captureFinishedTask({
        enabled: () => workingStyle.getConfig().proactiveMode && flows.agentIdForTask(task.id) === undefined,
        recordNoticed: (scopeKey, threadId, agent, text) => { recordNoticed(taskPreferenceScope(scopeKey), threadId, agent, text); },
        lastAdapter: (id) => lastAdapterFor(store, id),
        reply: (id) => replyFor(store, id),
      }, task);
      // File a PR for the finished thread when the project opted in.
      void github.autoPrForCompletedTask(task);
    },
    onStuck: (task) => {
      limitRecovery.observe(task.id);
      const root = stateMachine.getTask(task.threadId ?? task.id);
      if (root !== undefined) threadTitles.schedule(root);
      void signals.onTaskStuck(task);
    },
  });
  runnerRef = runner;
  // Usage-limit recovery: a thread parked on an agent's quota resumes at the
  // reset (unless turned off in Settings). Re-armed from the store on boot.
  const limitRecovery = new LimitRecovery({
    store,
    resume: (taskId) => { runner.drive(taskId); },
    autoResume: () => settings.resolve(LIMIT_AUTO_RESUME_KEY) !== false,
  });
  // Watched PRs are polled in the background; changes become thread follow-ups.
  const prWatcher = new PrWatcher({
    store,
    snapshot: (workspaceId, number) => github.prSnapshot(workspaceId, number),
    postFollowUp: (threadKey, text) => queueThreadFollowUp(store, runner, threadKey, text),
  });
  prWatcher.start();
  host.onBeforeQuit(() => { prWatcher.stop(); });
  sandboxAgents.setTaskCreator((input) => runner.create(input));
  const flows = new AgentFlowService({ store, mail: agentMail, slack: slackBot, agents: sandboxAgents, workspaceId: () => sandboxAgents.agentWorkspaceId() });
  sandboxAgents.setOutsideAgent((taskId) => flows.agentIdForTask(taskId));
  flows.setTaskCanceller((taskId) => canceller.cancelTask(taskId));
  sandboxAgents.setSandboxScope((taskId) => flows.sandboxScopeFor(taskId));
  sandboxAgents.setRunThread({
    get: (taskId) => flows.runThreadForTask(taskId),
    record: (taskId, patch) => { flows.recordRunThread(taskId, patch); },
  });
  flows.setTaskCreator((input) => runner.create(input));
  sandboxAgents.setMessageQueue((input) => runner.enqueueMessage(input));
  sandboxAgents.setGroupPlanner((prompt) => groupPlanner.ask('Planning a group message', prompt, 'Read-only. Do not use tools, run commands, or edit files. Reply with the JSON object only.'));
  sandboxAgents.setReplyReader((taskId) => {
    const task = stateMachine.getTask(taskId);
    if (task === undefined) return '';
    return buildTimeline(task, taskQueries.details(taskId)).filter((item) => item.kind === 'assistant').map((item) => item.text).join('\n\n');
  });
  const slackBridge = new SlackAgentBridge({
    file: join(dataDir, 'slack-agent-threads.json'),
    slack: slackBot,
    agents: sandboxAgents,
    listClis: () => registry.listAdapters().map((entry) => ({ id: entry.id, name: entry.name, available: entry.available })),
    workspaceId: () => sandboxAgents.agentWorkspaceId(),
    isWorkflowThread: (threadTs) => flows.handlesSlackThread(threadTs),
    cancelTask: async (taskId) => {
      const cancelledRemote = await remoteDelegationRef?.cancelDelegatedTask(taskId) ?? false;
      if (!cancelledRemote) {
        await orchestrator.cancelTask(taskId);
        await runner.waitForIdle(taskId);
      }
    },
    cloud: {
      listHosts: () => (remoteConductorRef?.status().profiles ?? []).map((p) => ({ id: p.id, name: p.name, url: p.url })),
      hasSlackHandoff: (hostId) => remoteDelegationRef?.hasRemoteSlack(hostId) ?? Promise.resolve(false),
      createDelegatedTask: async (hostId, input) => {
        if (remoteDelegationRef === undefined) throw new Error('Cloud delegation is not ready.');
        return remoteDelegationRef.runDelegatedTask(hostId, input);
      },
      onThreadDelegated: (threadId, hostId) => {
        remoteDelegationRef?.setDelegation(`thread:${threadId}`, hostId);
      },
    },
    models: {
      getCatalog: (cliId) => modelCatalogs.get(cliId),
      listClisForAgent: (agentId) => sandboxAgents.get(agentId)?.clis ?? [],
    },
    resolveNotificationThread: (threadTs) => {
      const taskId = slackBot.taskForThread(threadTs);
      if (taskId === undefined) return undefined;
      const task = stateMachine.getTask(taskId);
      const agent = task !== undefined ? sandboxAgents.agentForTask(task) : undefined;
      if (agent !== undefined) {
        return { taskId, agentKind: 'sandbox', agentId: agent.id, agentName: agent.name };
      }
      return undefined;
    },
    questions: {
      answer: (questionId, answers) => agentQuestions.answer(questionId, answers),
    },
    workflows: {
      list: () => {
        const dagEntries: Array<{ id: string; name: string; kind: 'workflow' }> = [];
        try {
          const dagRows = store.db.prepare(
            'SELECT workflow_id, name FROM workflows ORDER BY version DESC, created_at DESC LIMIT 100',
          ).all() as Array<{ workflow_id: string; name: string }>;
          const seenDag = new Set<string>();
          for (const row of dagRows) {
            if (seenDag.has(row.workflow_id)) continue;
            seenDag.add(row.workflow_id);
            dagEntries.push({ id: row.workflow_id, name: row.name || row.workflow_id, kind: 'workflow' });
          }
        } catch { /* workflows table unavailable */ }
        return [
          ...flows.list().map((f) => ({ id: f.id, name: f.name, kind: 'flow' as const, ...(f.input ? { description: f.input.slice(0, 100) } : {}) })),
          ...dagEntries,
        ];
      },
      trigger: async (entry, input) => {
        if (entry.kind === 'flow') {
          const hostId = remoteDelegationRef?.resolveHost([`flow:${entry.id}`]);
          if (hostId !== undefined && remoteDelegationRef !== undefined) {
            const run = await remoteDelegationRef.runDelegatedFlow(hostId, entry.id, input);
            const host = remoteConductorRef?.status().profiles.find((p) => p.id === hostId)?.name;
            return { runId: run.id, status: run.status, ...(host !== undefined ? { host } : {}) };
          }
          const run = await flows.run(entry.id, 'manual', input);
          return { runId: run.id, status: run.status };
        }
        const activeWs = workspaces.activeWorkspaceId() ?? ensureGeneralWorkspace();
        const hostId = remoteDelegationRef?.resolveHost([`workflow:${entry.id}`]);
        if (hostId !== undefined && remoteDelegationRef !== undefined) {
          const run = await remoteDelegationRef.runDelegatedWorkflow(hostId, entry.id, undefined, activeWs);
          const host = remoteConductorRef?.status().profiles.find((p) => p.id === hostId)?.name;
          return { runId: run.id, status: run.state, ...(host !== undefined ? { host } : {}) };
        }
        const wf = workflows.get(entry.id);
        const run = await runner.startWorkflow(wf, activeWs);
        return { runId: run.id, status: run.state };
      },
    },
    attachments: {
      ingest: ({ name, bytes }) => attachments.ingestBytes({ name, bytes, mimeType: 'application/octet-stream' }, { allowDocuments: true }),
      discard: (id) => attachments.discard(id),
    },
  });
  slackBridge.setTaskCreator((input) => runner.create(input));
  sandboxAgents.setSlackNotificationObserver((info) => {
    slackBridge.registerNotificationThread({
      threadTs: info.threadTs,
      taskId: info.taskId,
      agentKind: 'sandbox',
      agentId: info.agentId,
      agentName: info.agentName,
    });
  });
  slackBridge.setReplyReader((taskId) => {
    const task = stateMachine.getTask(taskId);
    if (task === undefined) return { text: '' };
    const details = taskQueries.details(taskId);
    return {
      text: buildTimeline(task, details).filter((item) => item.kind === 'assistant').map((item) => item.text).join('\n\n'),
      files: details.artifacts.filter((artifact) => artifact.delivered === true).map((artifact) => ({
        name: artifact.name ?? 'output.txt', read: () => storage.get(artifact.id),
      })),
    };
  });
  const subagents = new SubagentService({
    store,
    registry,
    permissions,
    questions: agentQuestions,
    catalogs: modelCatalogs,
    getTask: (id) => stateMachine.getTask(id),
    getRunner: () => runner,
    cancelTask: (id) => orchestrator.cancelTask(id),
    emitChanged: (event) => { taskEvents.emit('delegation.changed', event); },
    recordParentEvent: (taskId, payload) => {
      store.db.prepare(
        'INSERT INTO task_events (id, task_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(randomUUID(), taskId, 'log', JSON.stringify(payload), new Date().toISOString());
      taskEvents.emit('task.stream', { taskId, kind: 'log', payload });
    },
  });
  subagentsRef = subagents;

  // A group's parts that wait on another member start when that member's task ends.
  // The final state arrives as a task update (not when the step settles), so listen for it.
  taskEvents.subscribe((channel, payload) => {
    if (channel === 'question.requested') {
      const request = payload as AgentQuestionRequest | undefined;
      if (request !== undefined && typeof request.id === 'string') {
        subagents.onInteractionChanged(request.taskId);
        void slackBridge.questionRequested(request).catch(() => undefined);
      }
      return;
    }
    if (channel === 'task.stream') {
      const ev = payload as { taskId?: unknown; kind?: unknown } | undefined;
      if (ev !== undefined && typeof ev.taskId === 'string') {
        slackBridge.taskProgress(ev.taskId, typeof ev.kind === 'string' ? ev.kind : undefined);
      }
      return;
    }
    if (channel !== 'task.updated') return;
    const task = payload as Task | undefined;
    if (task !== undefined && typeof task.id === 'string') {
      if (task.state === 'RUNNING' || task.state === 'PLANNING' || task.state === 'CONTEXT_LOADING') {
        slackBridge.taskProgress(task.id);
      }
      if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(task.state)) {
        disposeSubagentSession(task.id);
      }
      subagents.onTaskChanged(task);
      void sandboxAgents.taskSettled(task).catch(() => undefined);
      void flows.taskSettled(task).catch(() => undefined);
      void slackBridge.taskSettled(task).catch(() => undefined);
    }
  });
  flows.setFeedbackRouter(({ prompt, cli, model, effort }) => groupPlanner.generateText(prompt, 'Route workflow feedback', { agentId: cli, ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) }));
  flows.setPlanner((prompt) => groupPlanner.ask('Drafting a flow', prompt, 'Read-only. Do not use tools, run commands, or edit files. Reply with the JSON object only.'));
  flows.setReplyReader((taskId) => {
    const task = stateMachine.getTask(taskId);
    return task === undefined ? '' : buildTimeline(task, taskQueries.details(taskId)).filter((item) => item.kind === 'assistant').map((item) => item.text).join('\n\n');
  });
  void flows.reconcile().then(() => { flows.start(); slackBridge.start(); }).catch(() => { flows.start(); slackBridge.start(); });
  host.onBeforeQuit(() => { flows.stop(); slackBridge.stop(); subagents.close(); });
  sandboxAgents.setThreadDeleter((threadId) => deleteThread({ store, storage, attachments, audit, flushMemories: () => memory.synchronize() }, threadId));
  // Group threads left behind by a group deleted earlier no longer show up as members' own chats.
  void sandboxAgents.purgeOrphanGroupThreads().then(() => sandboxAgents.reconcileGroupSteps()).catch(() => undefined);
  // Threads created before auto-titles (or whose generation failed) get named
  // too: backfill the most recent untitled roots, queued one at a time.
  threadTitles.scheduleRecent(10);

  // Remote hosts: Codex over SSH. Each run checks consent for the host and for
  // the Codex provider.
  const remoteHosts = new RemoteHostService(store, audit, registry, (host) => {
    consentGate.require(RemoteHostService.provider(host.host), host.host);
    consentGate.require('codex', 'Agent CLI provider');
  }, grantConsentOnce);
  const taskQueries = new TaskQueries(store,orchestrator,permissions,storage,(taskId) => planner.view(taskId),attachments,modelPricing.priceFor,(taskId) => limitRecovery.wait(taskId),modelPricing.contextWindowFor);

  // M5 connector framework + ingestion worker (Requirement 14). The service
  // owns durable connector lifecycle state and the ingested-item/proposal
  // repositories; the worker drives a connector's lifecycle and wraps every
  // retrieved payload on the data channel as untrusted data. Concrete
  // per-kind connector lifecycles register their implementations here as they
  // land; the worker stays source-agnostic.
  const connectors = new ConnectorService(store, audit);
  const ingestionWorker = new IngestionWorker({
    connectors,
    audit,
    // Local folders are the connector kind with a real implementation. Email,
    // messaging and calendar need provider OAuth flows that are not built, so
    // they are surfaced as unsupported rather than faked.
    lifecycles: {
      files: new FilesConnectorLifecycle(),
      email: new EmailConnectorLifecycle(network),
      calendar: new CalendarConnectorLifecycle(network),
      messaging: new SlackConnectorLifecycle(network),
    },
    // Ingested content is persisted as untrusted Mem0 memories.
    sink: createMemoryIngestionSink(memory),
    retryDelayMs: 1_000,
  });
  const connectorEvents = new IpcConnectorEventEmitter(router);
  const connectorRuntime = new ConnectorRuntime({
    connectors,
    worker: ingestionWorker,
    flushMemories: () => memory.synchronize(),
    syncEnabled: () => dataControl.getSettings().syncEnabled,
    workspaceExists: (id) => workspaces.get(id) !== undefined,
    emit: (event) => { connectorEvents.emit(event); },
    secrets: secretStore,
    grantConsent: grantConsentOnce,
    onSynced: (connector, outcome) => { void signals.onConnectorSynced(connector, outcome); },
  });

  // M8 self-learning engine (Requirement 18). Observes per-task outcomes and
  // runs the improvement cycle — evaluate against comparable prior examples,
  // propose demonstrated improvements for approval, and roll back adopted
  // improvements that regress. It only ever writes learned artifacts (skills /
  // routing rules / memory / workflow versions), never core executable code
  // (Property 10), so it shares the store and the immutable audit log.

  // Cross-cutting external-flow transparency & data control (Requirement 21).
  // Conductor is local-first: the service gates every external transmission on
  // explicit per-provider consent, fires the external-flow indicator to the
  // renderer within 500 ms when a flow is permitted, exposes the
  // user-configurable retention/indexing/sync settings, and performs
  // stored-data deletion with a completion confirmation. It shares the store,
  // settings, and immutable audit log, and surfaces the indicator through the
  // same IPC router the task emitter uses.


  registerDomainHandlers({
    sandboxAgents,
    generalWorkspace: ensureGeneralWorkspace,
    router, runner, taskQueries, permissions, registry, audit, store,
    limitRecovery,
    workspaces,
    settings,
    orchestrator,
    resumeCenter,
    resumeService,
    cliCatalog,
    dataControl,
    questions: agentQuestions,
    answerFiles:(scope,ids)=>{
      const task=orchestrator.getTask(scope);
      if(task){
        const workspace=workspaces.get(task.workspaceId);
        if(!workspace)throw new Error('The task project is unavailable.');
        return attachments.answerFiles({taskId:scope},join(workspace.rootPath,'.conductor','attachments',scope),ids);
      }
      const message=chat.get(scope).messages.slice().reverse().find(m=>m.role==='user');
      if(!message)throw new Error('The chat is unavailable.');
      return attachments.answerFiles({messageId:message.id},join(dataDir,'chat-sandbox','attachments',scope,message.id),ids);
    },
    toolApprovals,
    flushMemories: () => memory.synchronize(),
    deleteProject: (workspaceId) => deleteProject({ store, storage, attachments, audit, flushMemories: () => memory.synchronize(), deleteConnector: (id) => connectorRuntime.delete(id) }, workspaceId),
    deleteThread: (threadId) => deleteThread({ store, storage, attachments, audit, flushMemories: () => memory.synchronize() }, threadId),
    suggestNextPrompt: (taskId) => promptSuggestions.suggest(taskId),
    subagents,
    generateIcon: (input) => new IconService({
      generateText: (prompt, description, pin) => titleGenerator.generateText(prompt, description, pin),
    }).generate(input),
    generateTheme: (input) => new ThemeService({
      generateText: (prompt, description, pin) => titleGenerator.generateText(prompt, description, pin),
    }).generate(input),
    renderVisual: host.renderVisual ?? (async () => {
      throw new Error('Offscreen visual rendering is only available in the desktop app.');
    }),
    refreshUsageLimits: async () => { await Promise.all([quotaPolling.refresh(), modelPricing.refresh()]); },
    usageSummary: (input) => usageSummary(store, input, agentName, { adapters: registry.listAdapters(), pricing: modelPricing.priceFor, summaryModel:modelPricing.summaryModel, limitStatuses: quotaPolling.limitStatuses() }),
    onTaskSlackReply: (task, slackReply) => {
      slackBridge.attachRemoteSlackReply(task.id, slackReply);
    },
    onTaskCreate: async (input) => {
      if (remoteDelegationRef === undefined) return undefined;
      if (input.parentTaskId !== undefined) {
        const parentRow = store.db.prepare('SELECT thread_id FROM tasks WHERE id = ?').get(input.parentTaskId) as { thread_id: string | null } | undefined;
        const threadKey = parentRow?.thread_id ?? input.parentTaskId;
        const hostId = remoteDelegationRef.resolveHost([
          `thread:${threadKey}`,
          input.sandboxAgentId !== undefined ? `agent:${input.sandboxAgentId}` : undefined,
        ]);
        if (hostId === undefined) return undefined;
        return remoteDelegationRef.runDelegatedTask(hostId, input);
      }
      const hostId = remoteDelegationRef.resolveHost([
        input.sandboxAgentId !== undefined ? `agent:${input.sandboxAgentId}` : undefined,
        'work:new',
      ]);
      if (hostId === undefined) return undefined;
      const created = await remoteDelegationRef.runDelegatedTask(hostId, input);
      remoteDelegationRef.setDelegation(`thread:${created.threadId ?? created.id}`, hostId);
      if (input.sandboxAgentId === undefined) {
        remoteDelegationRef.setDelegation('work:new', null);
      }
      return created;
    },
  });
  // Edit and rewind, /compact /clear /restart, and dictation.
  registerConversationHandlers({
    router,
    conversation: new ConversationControl({
      store, orchestrator, runner, emitter: taskEvents, attachments,
      files: new TurnRestore(store, (id) => workspaces.get(id)?.rootPath),
      isRemote: (id) => registry.has(id) && registry.resolve(id).record.class === 'remote_execution',
    }),
    dictation: new DictationService({ settings, secrets: secretStore, proxy: secretsProxy, dataControl }),
  });

  registerGitHubHandlers(router, github, prWatcher);
  registerUpdateHandlers(router, new UpdateService({
    ...(globalThis.conductorRuntime ? { runtime: globalThis.conductorRuntime } : {}),
    currentVersion: host.version, isPackaged: host.isPackaged, execPath: host.execPath,
    arch: process.arch, pid: process.pid, quit: () => { host.quit(); },
    managedBlockReason: () => (policy.autoUpdateDisabled ? 'Updates are managed by your organization.' : undefined),
  }));
  registerKnowledgeHandlers({router,store,context,memory});
  registerConnectorHandlers({router,runtime:connectorRuntime});
  // Control from a phone or remote Conductor app (ngrok tunnel + web page):
  // off until turned on (desktop) or started automatically in headless mode.
  const tiers = new ThreadTierStore(join(dataDir, 'thread-tiers.json'));
  const phone = new PhoneControl({
    invoke: (channel, payload) => router.invoke(channel, payload),
    tiers,
    sandboxEndpoint: (agentId) => sandboxes.endpoint(agentId),
    mem0Endpoint: () => {
      try {
        const parsed = JSON.parse(readFileSync(join(dataDir, 'mem0-connection.json'), 'utf8')) as { url?: unknown; apiKey?: unknown };
        if (typeof parsed.url === 'string' && typeof parsed.apiKey === 'string') {
          return { url: parsed.url, apiKey: parsed.apiKey };
        }
      } catch { /* mem0 not configured yet */ }
      return undefined;
    },
    ...(host.headless === true ? { allowFullRpc: true } : {}),
    ...(host.accessToken !== undefined && host.accessToken !== '' ? { accessToken: host.accessToken } : {}),
  });
  host.onBeforeQuit(() => { void phone.stop(); });
  // Controlling a remote headless Conductor host from this desktop app.
  // Always registered as localOnly so switching/disconnecting stays local.
  const remoteConductor = new RemoteConductorService(join(dataDir, 'remote-conductors.json'), router, cloud.fetch, {
    openExternal: (url) => host.openExternal(url),
    localMarketplace: (search) => mcp.marketplace(search),
    resolveMarketplaceInstall: (entryId) => mcp.resolveMarketplaceEndpoint(entryId),
    localPortableMcp: () => cliMcp.portableServers(),
  });
  const sshProvisioner = new SshProvisioner({
    ...(globalThis.conductorRuntime ? { appRoot: globalThis.conductorRuntime.baseDir } : {}),
    onReady: async (payload) => {
      const previous = remoteConductor.status().profiles.find((p) => p.sshHost === payload.sshHost);
      const oldToken = previous && remoteConductor.getCredentials(previous.id).token;
      const saved = remoteConductor.saveProvisioned(payload);
      if (previous && oldToken && previous.id === saved.id) {
        mem0.rotateSharedConnection(previous.url, oldToken, saved.url, payload.token);
      }
    },
  });
  const remoteCliAuth = new RemoteCliAuthManager({
    openExternal: (url) => host.openExternal(url),
  });
  const remoteDelegation = new RemoteDelegationService({
    dataDir,
    store,
    workspaces,
    sandboxAgents,
    flows,
    workflows,
    orchestrator,
    stateMachine,
    chat,
    chatEvents,
    taskEvents,
    mem0,
    memory,
    attachments,
    storage,
    remoteConductor,
    checkCliStatus: (target) => remoteCliAuth.checkStatus(target),
  });
  remoteDelegationRef = remoteDelegation;
  remoteConductorRef = remoteConductor;
  router.handle('remoteConductor.status', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.status'], () => remoteConductor.status(), { localOnly: true });
  router.handle('remoteConductor.connect', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.connect'], (_e, input) => remoteConductor.connect(input), { localOnly: true });
  router.handle('remoteConductor.connectSaved', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.connectSaved'], (_e, input) => remoteConductor.connectSaved(input.id), { localOnly: true });
  router.handle('remoteConductor.disconnect', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.disconnect'], () => remoteConductor.disconnect(), { localOnly: true });
  router.handle('remoteConductor.remove', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.remove'], (_e, input) => remoteConductor.remove(input.id), { localOnly: true });
  router.handle('remoteConductor.update', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.update'], (_e, input) => remoteConductor.update(input), { localOnly: true });
  router.handle('remoteConductor.provisionStart', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.provisionStart'], (_e, input) => sshProvisioner.start({
    sshHost: input.sshHost,
    clis: input.clis,
    ...(input.sshPort !== undefined ? { sshPort: input.sshPort } : {}),
    ...(input.sshKeyPath !== undefined ? { sshKeyPath: input.sshKeyPath } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.ngrokAuthtoken !== undefined ? { ngrokAuthtoken: input.ngrokAuthtoken } : {}),
    ...(input.ngrokDomain !== undefined ? { ngrokDomain: input.ngrokDomain } : {}),
    ...(input.pullSandbox !== undefined ? { pullSandbox: input.pullSandbox } : {}),
    ...(input.apiKeys !== undefined ? { apiKeys: input.apiKeys } : {}),
  }), { localOnly: true });
  router.handle('remoteConductor.provisionStatus', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.provisionStatus'], (_e, input) => sshProvisioner.status(input.id), { localOnly: true });
  router.handle('remoteConductor.provisionCancel', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.provisionCancel'], (_e, input) => sshProvisioner.cancel(input.id), { localOnly: true });
  router.handle('remoteConductor.cliAuthStart', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.cliAuthStart'], (_e, input) => remoteCliAuth.start(input), { localOnly: true });
  router.handle('remoteConductor.cliAuthStatus', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.cliAuthStatus'], (_e, input) => remoteCliAuth.status(input.id), { localOnly: true });
  router.handle('remoteConductor.cliAuthSend', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.cliAuthSend'], (_e, input) => remoteCliAuth.send(input.id, input.input), { localOnly: true });
  router.handle('remoteConductor.cliAuthCancel', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.cliAuthCancel'], (_e, input) => remoteCliAuth.cancel(input.id), { localOnly: true });
  router.handle('remoteConductor.cliStatus', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.cliStatus'], (_e, input) => remoteCliAuth.checkStatus(input), { localOnly: true });
  router.handle('remoteConductor.syncMcp', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.syncMcp'], (_e, input) => remoteConductor.syncMcpToHost(input.id), { localOnly: true });
  router.handle('remoteConductor.linkSharedMemory', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.linkSharedMemory'], (_e, input) => remoteDelegation.linkSharedMemory(input.id), { localOnly: true });
  router.handle('remoteConductor.delegateProject', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.delegateProject'], (_e, input) => remoteDelegation.delegateProjectTask(input), { localOnly: true });
  router.handle('remoteConductor.pullProject', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.pullProject'], (_e, input) => remoteDelegation.pullDelegatedProject(input), { localOnly: true });
  router.handle('remoteConductor.delegateAgent', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.delegateAgent'], (_e, input) => remoteDelegation.delegateAgentTask(input), { localOnly: true });
  router.handle('remoteConductor.delegateChat', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.delegateChat'], (_e, input) => remoteDelegation.delegateSpaceChat(input), { localOnly: true });
  router.handle('remoteConductor.getDelegations', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.getDelegations'], () => remoteDelegation.getDelegations(), { localOnly: true });
  router.handle('remoteConductor.setDelegation', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.setDelegation'], (_e, input) => remoteDelegation.setDelegation(input.key, input.hostId), { localOnly: true });
  router.handle('remoteConductor.sandboxStatus', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.sandboxStatus'], () => remoteDelegation.listCloudSandboxes(), { localOnly: true });
  router.handle('remoteConductor.sandboxStop', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.sandboxStop'], (_e, input) => remoteDelegation.stopCloudSandbox(input.hostId, input.agentId), { localOnly: true });
  router.handle('remoteConductor.sandboxClearBrowser', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.sandboxClearBrowser'], (_e, input) => remoteDelegation.clearCloudSandboxBrowser(input.hostId, input.agentId), { localOnly: true });
  router.handle('remoteConductor.sandboxWatch', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.sandboxWatch'], (_e, input) => remoteDelegation.watchCloudSandbox(input.hostId, input.agentId, input.label), { localOnly: true });
  const fetchRemoteCredsStatus = async (hostId: string) => {
    type RemoteSlackStatus = { configured?: boolean; channelId?: string; team?: string; sendOnly?: boolean; listening?: boolean };
    type RemoteMailStatus = { configured?: boolean; inbox?: string; owner?: string };
    const [remoteSlack, remoteMail] = await Promise.all([
      remoteConductor.callHost<RemoteSlackStatus>(hostId, 'slack.status').catch((): RemoteSlackStatus => ({ configured: false })),
      remoteConductor.callHost<RemoteMailStatus>(hostId, 'mail.status').catch((): RemoteMailStatus => ({ configured: false })),
    ]);
    return {
      slack: {
        configured: remoteSlack.configured === true,
        ...(remoteSlack.channelId !== undefined ? { channelId: remoteSlack.channelId } : {}),
        ...(remoteSlack.team !== undefined ? { team: remoteSlack.team } : {}),
        ...(remoteSlack.sendOnly !== undefined ? { sendOnly: remoteSlack.sendOnly } : {}),
        ...(remoteSlack.listening !== undefined ? { listening: remoteSlack.listening } : {}),
      },
      mail: {
        configured: remoteMail.configured === true,
        ...(remoteMail.inbox !== undefined ? { inbox: remoteMail.inbox } : {}),
        ...(remoteMail.owner !== undefined ? { owner: remoteMail.owner } : {}),
      },
      localSlackAvailable: slackBot.sendOnlyCredentials() !== undefined,
    };
  };
  router.handle('remoteConductor.credsStatus', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.credsStatus'], (_e, input) => fetchRemoteCredsStatus(input.id), { localOnly: true });
  router.handle('remoteConductor.credsSetSlack', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.credsSetSlack'], async (_e, input) => {
    const localCreds = input.useLocal === true ? slackBot.sendOnlyCredentials() : undefined;
    const botToken = input.useLocal === true ? localCreds?.botToken : input.botToken?.trim();
    const channelId = input.useLocal === true ? localCreds?.channelId : input.channelId?.trim();
    if (!botToken || !channelId) {
      throw new Error(input.useLocal === true ? 'Connect Slack locally first before syncing to a Cloud host.' : 'Provide both a Slack Bot Token (xoxb-) and Channel ID.');
    }
    await remoteConductor.callHost(input.id, 'slack.connect', {
      botToken,
      channelId,
      sendOnly: input.sendOnly ?? true,
    });
    remoteDelegation.invalidateRemoteSlackCache(input.id);
    return fetchRemoteCredsStatus(input.id);
  }, { localOnly: true });
  router.handle('remoteConductor.credsClearSlack', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.credsClearSlack'], async (_e, input) => {
    await remoteConductor.callHost(input.id, 'slack.disconnect');
    remoteDelegation.invalidateRemoteSlackCache(input.id);
    return fetchRemoteCredsStatus(input.id);
  }, { localOnly: true });
  router.handle('remoteConductor.credsSetMail', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.credsSetMail'], async (_e, input) => {
    await remoteConductor.callHost(input.id, 'mail.connect', { apiKey: input.apiKey, owner: input.owner });
    return fetchRemoteCredsStatus(input.id);
  }, { localOnly: true });
  router.handle('remoteConductor.credsClearMail', REMOTE_CONDUCTOR_SCHEMAS['remoteConductor.credsClearMail'], async (_e, input) => {
    await remoteConductor.callHost(input.id, 'mail.disconnect');
    return fetchRemoteCredsStatus(input.id);
  }, { localOnly: true });
  host.onBeforeQuit(() => { remoteConductor.disconnect(); remoteCliAuth.stopAll(); });
  registerIntegrationHandlers({
    router, registry, secrets: secretStore, mcp, cliMcp, sandboxes, phone, tiers, sandboxAgents, flows, mail: agentMail, slack: slackBot, deviceChrome, remote: remoteHosts, assistant, learning: selfLearning, learningLoop, learningCron, modelCatalogs, workingStyle, workingStyleWriter,
    startInterview: () => startWorkingStyleInterview({ registry, chat }),
    onFlowRun: async (flowId, input) => {
      const hostId = remoteDelegation.resolveHost([`flow:${flowId}`]);
      if (hostId === undefined) return undefined;
      return remoteDelegation.runDelegatedFlow(hostId, flowId, input);
    },
    onSandboxViewer: async ({ kind, id }) => {
      const hostId = remoteDelegation.resolveHost([`${kind}:${id}`]);
      if (hostId === undefined) return false;
      await remoteDelegation.openDelegatedViewer(hostId, { kind, id });
      return true;
    },
  });
  registerAutomationHandlers({router,store,workflows,skills,
    startWorkflow: async (input) => {
      const workflow = workflows.get(input.workflowId,input.version);
      if (input.variables && Object.keys(input.variables).length) throw new Error('Workflow variables are not supported by task execution yet.');
      const hostId = remoteDelegation.resolveHost([`workflow:${input.workflowId}`, `project:${input.workspaceId}`]);
      if (hostId !== undefined) {
        return remoteDelegation.runDelegatedWorkflow(hostId, input.workflowId, input.version, input.workspaceId);
      }
      return runner.startWorkflow(workflow,input.workspaceId);
    },
    pauseWorkflowRun: (taskId) => runner.pauseWorkflowRun(taskId),
    resumeWorkflowRun: (taskId) => runner.resumeWorkflowRun(taskId),
    testWorkflow: async (input) => {
      const workflow = workflows.get(input.workflowId,input.version);
      if (!workspaces.get(input.workspaceId)) throw new Error('Workspace not found');
      const missing = workflow.steps.filter((step) => !registry.adaptersSupporting(step.requiredCapability).some((a) => a.available));
      return {workflowId:workflow.workflowId,version:workflow.version,durationMs:0,results:[
        {criterionId:'configuration',outcome:missing.length ? 'fail' as const:'pass' as const,
          detail:missing.length ? `No available adapter for: ${missing.map((s)=>s.requiredCapability).join(', ')}` : 'Graph is valid and all capabilities are available. This validates configuration; it does not execute steps.'},
        ...workflow.validationCriteria.map((criterion) => ({criterionId:criterion.id,outcome:'fail' as const,detail:'Requires a workflow run and recorded verification evidence.'})),
      ]};
    },
  });

  // Initial PATH scan so installed CLIs are discovered before boot reconciliation.
  // Login-shell PATH warming runs asynchronously and triggers a background rescan
  // if extra user directories (e.g. nvm/pyenv/conda) are discovered.
  cliCatalog.rescan();
  const bootSnapshot = await resumeCenter.onBoot();
  limitRecovery.restore();
  void warmSearchPath().then(() => {
    cliCatalog.rescan();
    void modelCatalogs.warm(registry.listAdapters().map((a) => a.id)).catch(() => undefined);
  }).catch(() => undefined);
  remoteHosts.registerAll();
  // Opt-in (Settings → Execution): continue threads this restart interrupted,
  // once their agents are registered.
  continueAfterRestart({
    store, registry, snapshot: bootSnapshot,
    enabled: () => settings.resolve(AUTO_CONTINUE_AFTER_RESTART_KEY) === true,
    resume: (taskId) => { runner.drive(taskId); },
  });
  // Load each installed agent's model list in the background so Auto routing
  // and the composer's pickers have it before the first message.
  void modelCatalogs.warm(registry.listAdapters().map((a) => a.id)).catch(() => undefined);

  return {
    screenshots,localProfiles,threadTitles,agentAccounts,policy,dataDir,
    chat,
    chatEvents,
    miniApps,
    miniAppEvents,
    miniAppMcp,
    store,
    workspaces,
    settings,
    audit,
    permissions,
    registry,
    orchestrator,
    resumeCenter,
    resumeService,
    cliCatalog,
    connectors,
    ingestionWorker,
    connectorRuntime,
    connectorEvents,
    selfLearning,
    learningLoop,
    learningCron,
    mcp,
    cliMcp,
    sandboxes,
    sandboxGateway,
    sandboxAgents,
    remoteHosts,
    remoteConductor,
    secrets: secretStore,
    phone,
    suggestionEvents,
    dataControl,
    quotaPolling,
    modelPricing,
    router,
    taskEvents,
    externalFlowEvents,
  };
}
