import { isAgentSecretOwner } from '@shared/sandbox-agents';
import type { WebContents } from 'electron';
import type { Suggestion } from '@shared/domain';
import { compareAgentPreference } from '@shared/agent-preference';
import { INTEGRATION_SCHEMAS, type RemoteHostView } from '@shared/integrations-contract';
import type { Registry } from '../registry/registry';
import type { SecretStore } from '../secrets/secret-store';
import type { CliMcpManager } from '../mcp/cli-mcp';
import type { SandboxManager } from '../sandbox/sandbox-manager';
import type { SandboxAgentService } from '../sandbox/sandbox-agents';
import { openSandboxViewer } from '../sandbox/sandbox-viewer';
import { groupSandboxKey } from '../sandbox/sandbox-agents';
import { flowSandboxKey } from '../sandbox/flow-service';
import type { McpService } from '../mcp/mcp-service';
import type { RemoteHost, RemoteHostService } from '../adapters/remote-hosts';
import type { ProactiveAssistant } from '../domain/proactive-assistant-service';
import type { SelfLearningEngine } from '../domain/self-learning-service';
import type { LearningLoop } from '../domain/learning-loop';
import { ORCHESTRATOR_SUBJECT } from '../domain/proactive-signals';
import type { SuggestionEmitter } from '../orchestrator/suggestion-emitter';
import type { IpcRouter } from './router';
import type { ModelCatalogService } from '../agents/model-catalog';
import type { LearningCronService } from '../domain/learning-cron';
import type { WorkingStyleService } from '../domain/working-style-service';
import type { WorkingStyleWriter } from '../domain/working-style-writer';

/** Relays surfaced suggestions to the renderer (non-blocking notice). */
export class IpcSuggestionEmitter implements SuggestionEmitter {
  private getWebContents: () => WebContents | null = () => null;
  constructor(private readonly router: IpcRouter) {}
  setWebContentsResolver(resolver: () => WebContents | null): void { this.getWebContents = resolver; }
  emit(suggestion: Suggestion): void {
    const target = this.getWebContents();
    if (target === null || target.isDestroyed()) return;
    try { this.router.emit(target, 'suggestion.surfaced', suggestion); } catch { /* best effort */ }
  }
}

export interface IntegrationDeps {
  /** MCP servers in each agent CLI's own configuration. */
  cliMcp: CliMcpManager;
  sandboxes: SandboxManager;
  phone: import('../phone/phone-control').PhoneControl;
  tiers: import('../phone/thread-tier-store').ThreadTierStore;
  sandboxAgents: SandboxAgentService;
  flows: import('../sandbox/flow-service').AgentFlowService;
  mail: import('../sandbox/agentmail').AgentMail;
  slack?: import('../sandbox/slack-bot').SlackBot;
  deviceChrome: import('../sandbox/device-chrome').DeviceChrome;
  router: IpcRouter;
  registry: Registry;
  secrets: SecretStore;
  mcp: McpService;
  remote: RemoteHostService;
  assistant: ProactiveAssistant;
  learning: SelfLearningEngine;
  learningLoop: LearningLoop;
  learningCron?: LearningCronService;
  workingStyle: WorkingStyleService;
  workingStyleWriter: WorkingStyleWriter;
  /** Starts the "Getting to know how you work" chat; resolves to its thread id. */
  startInterview: () => Promise<{ threadId: string }>;
  /** Models and effort levels each agent CLI offers. */
  modelCatalogs?: ModelCatalogService;
  /** Optional hook to delegate a flow run to a Cloud host while staying in Local UI. */
  onFlowRun?: (flowId: string, input?: string) => Promise<import('@shared/agent-flows').FlowRun | undefined>;
  /** Optional hook to open the live sandbox viewer for a Cloud-delegated agent or flow. */
  onSandboxViewer?: (input: { kind: 'agent' | 'flow'; id: string }) => Promise<boolean>;
}

export interface WorkingStyleHandlerDeps {
  router: IpcRouter;
  workingStyle: WorkingStyleService;
  writer: WorkingStyleWriter;
  /** True when a Learning LLM (analyzer agent) is approved. */
  learningLlm: () => boolean;
  startInterview: () => Promise<{ threadId: string }>;
}

export function registerWorkingStyleHandlers(deps: WorkingStyleHandlerDeps): void {
  const { router, workingStyle } = deps;
  const S = INTEGRATION_SCHEMAS;
  router.handle('workingStyle.config', S['workingStyle.config'], () => ({
    ...workingStyle.getConfig(), learningLlm: deps.learningLlm(), pendingObservations: workingStyle.pendingCount(),
  }));
  router.handle('workingStyle.setProactive', S['workingStyle.setProactive'], (_e, input) => ({
    config: workingStyle.setConfig({ proactiveMode: input.enabled }),
  }));
  router.handle('workingStyle.startInterview', S['workingStyle.startInterview'], async () => {
    const result = await deps.startInterview();
    workingStyle.setConfig({ interviewStarted: true });
    return result;
  });
  router.handle('workingStyle.proposals', S['workingStyle.proposals'], () => workingStyle.listProposals());
  router.handle('workingStyle.skills', S['workingStyle.skills'], () => workingStyle.listSkills());
  router.handle('workingStyle.approve', S['workingStyle.approve'], (_e, input) => workingStyle.approve(input.id, input.edits));
  router.handle('workingStyle.reject', S['workingStyle.reject'], (_e, input) => { workingStyle.reject(input.id); });
  router.handle('workingStyle.edit', S['workingStyle.edit'], (_e, input) => workingStyle.editSkill(input.skillId, input.edits));
  router.handle('workingStyle.setEnabled', S['workingStyle.setEnabled'], (_e, input) => { workingStyle.setEnabled(input.skillId, input.enabled); });
  router.handle('workingStyle.remove', S['workingStyle.remove'], (_e, input) => { workingStyle.remove(input.skillId); });
  router.handle('workingStyle.runNow', S['workingStyle.runNow'], () => deps.writer.runNow());
  router.handle('workingStyle.learn', S['workingStyle.learn'], (_e, input) => workingStyle.learn(input.text));
}

export function registerIntegrationHandlers(deps: IntegrationDeps): void {
  const { router } = deps;
  const S = INTEGRATION_SCHEMAS;
  const remoteView = (host: RemoteHost): RemoteHostView => ({ ...host, available: deps.remote.available(host.id) });

  // Preference order, not registration order: the composer's plan-mode picker
  // and casual chat pick the first available entry, so this decides the default
  // planner. See AGENT_PREFERENCE_ORDER.
  router.handle('agents.list', S['agents.list'], () =>
    deps.registry.listAdapters()
      .filter((adapter) => adapter.capabilities.some((c) => c.id === `objective.fulfill.${adapter.id}`))
      .sort((a, b) => compareAgentPreference(a.id, b.id))
      .map((adapter) => ({ id: adapter.id, name: adapter.name, available: adapter.available, remote: adapter.class === 'remote_execution' })));

  router.handle('agents.models', S['agents.models'], (_e, input) =>
    deps.modelCatalogs?.get(input.agentId, input.refresh === true) ?? Promise.resolve({ agentId: input.agentId, models: [], efforts: [], source: 'none' as const }));

  router.handle('secret.list', S['secret.list'], () => deps.secrets.list());
  router.handle('secret.delete', S['secret.delete'], (_e, input) => deps.secrets.delete(input.id));
  router.handle('secret.create', S['secret.create'], (_e, input) => deps.secrets.put({ label: input.label, value: input.value, ...(input.owner !== undefined ? { owner: input.owner } : {}) }));
  router.handle('secret.update', S['secret.update'], (_e, input) => {
    // Who may use a secret can only be changed between agents and nobody: an
    // integration's own credential (MCP, GitHub) stays its own.
    const current = deps.secrets.get(input.id);
    if (input.owner !== undefined && current !== undefined && current.owner !== undefined && !isAgentSecretOwner(current.owner)) {
      throw new Error('This credential belongs to an integration; only its name and value can be changed here.');
    }
    return deps.secrets.update(input.id, { ...(input.label !== undefined ? { label: input.label } : {}), ...(input.value !== undefined ? { value: input.value } : {}), ...(input.owner !== undefined ? { owner: input.owner } : {}) });
  });

  router.handle('mcp.list', S['mcp.list'], () => deps.mcp.list());
  router.handle('mcp.discover', S['mcp.discover'], () => deps.mcp.discover());
  router.handle('mcp.add', S['mcp.add'], (_e, input) => deps.mcp.add(input));
  router.handle('mcp.approve', S['mcp.approve'], (_e, input) => deps.mcp.approve(input.id));
  router.handle('mcp.disable', S['mcp.disable'], (_e, input) => deps.mcp.disable(input.id));
  router.handle('mcp.remove', S['mcp.remove'], (_e, input) => deps.mcp.remove(input.id));
  router.handle('mcp.checkHealth', S['mcp.checkHealth'], (_e, input) => deps.mcp.checkHealth(input.id));
  router.handle('mcp.invoke', S['mcp.invoke'], (_e, input) => deps.mcp.invoke({ id: input.id, tool: input.tool, ...(input.args !== undefined ? { args: input.args } : {}) }));
  router.handle('mcp.marketplace', S['mcp.marketplace'], (_e, input) => deps.mcp.marketplace(input?.search));
  router.handle('mcp.install', S['mcp.install'], (_e, input) => deps.mcp.installAndAuthorize(input.entryId));
  router.handle('mcp.oauth.start', S['mcp.oauth.start'], (_e, input) => deps.mcp.startOAuth(input.id));
  router.handle('mcp.oauth.complete', S['mcp.oauth.complete'], (_e, input) => deps.mcp.completeOAuth(input.id));
  router.handle('mcp.oauth.cancel', S['mcp.oauth.cancel'], (_e, input) => { deps.mcp.cancelOAuth(input.id); });
  router.handle('mcp.setSecret', S['mcp.setSecret'], (_e, input) => deps.mcp.setSecret(input.id, input.name, input.value));
  router.handle('mcp.clearSecret', S['mcp.clearSecret'], (_e, input) => deps.mcp.clearSecret(input.id, input.name));
  router.handle('flows.list', S['flows.list'], () => deps.flows.list());
  router.handle('flows.save', S['flows.save'], (_e, input) => deps.flows.save(input));
  router.handle('flows.remove', S['flows.remove'], (_e, input) => { deps.flows.remove(input.id); });
  router.handle('flows.run', S['flows.run'], async (_e, input) => {
    const delegated = await deps.onFlowRun?.(input.id, input.input);
    return delegated !== undefined ? delegated : deps.flows.run(input.id, 'manual', input.input);
  });
  router.handle('flows.runs', S['flows.runs'], (_e, input) => deps.flows.runs(input.flowId));
  router.handle('flows.stop', S['flows.stop'], (_e, input) => deps.flows.stopRun(input.runId));
  router.handle('flows.pause', S['flows.pause'], (_e, input) => deps.flows.pauseRun(input.runId));
  router.handle('flows.resume', S['flows.resume'], (_e, input) => deps.flows.resumeRun(input.runId));
  router.handle('flows.setPaused', S['flows.setPaused'], (_e, input) => deps.flows.setPaused(input.id, input.paused));
  router.handle('flows.history', S['flows.history'], () => deps.flows.history());
  router.handle('flows.draft', S['flows.draft'], (_e, input) => deps.flows.draft(input.description));
  router.handle('flows.watcherStates', S['flows.watcherStates'], (_e, input) => deps.flows.watcherStates(input.flowId));
  router.handle('flows.checkWatcher', S['flows.checkWatcher'], (_e, input) => deps.flows.checkWatcherNow(input.flowId, input.nodeId));
  router.handle('mail.status', S['mail.status'], () => deps.mail.status());
  router.handle('mail.connect', S['mail.connect'], (_e, input) => deps.mail.connect(input.apiKey, input.owner));
  router.handle('mail.disconnect', S['mail.disconnect'], () => { deps.mail.disconnect(); });
  router.handle('slack.status', S['slack.status'], () => deps.slack?.status() ?? { configured: false, socketMode: false, listening: false });
  router.handle('slack.connect', S['slack.connect'], (_e, input) => {
    if (deps.slack === undefined) throw new Error('Slack integration is unavailable.');
    return deps.slack.connect(input);
  });
  router.handle('slack.disconnect', S['slack.disconnect'], () => { deps.slack?.disconnect(); });
  router.handle('agents.sandbox.list', S['agents.sandbox.list'], () => deps.sandboxAgents.list());
  router.handle('agents.sandbox.create', S['agents.sandbox.create'], (_e, input) => deps.sandboxAgents.create(input));
  router.handle('agents.sandbox.update', S['agents.sandbox.update'], (_e, { id, ...input }) => deps.sandboxAgents.update(id, input));
  router.handle('agents.sandbox.remove', S['agents.sandbox.remove'], (_e, input) => { deps.sandboxAgents.remove(input.id); });
  router.handle('deviceChrome.status', S['deviceChrome.status'], () => deps.deviceChrome.status());
  router.handle('deviceChrome.profiles', S['deviceChrome.profiles'], () => {
    try { return { profiles: deps.deviceChrome.profiles() }; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { profiles: [], error: code === 'EPERM' || code === 'EACCES' ? 'macOS did not let Conductor read your Chrome profiles. Allow it in System Settings → Privacy & Security (App Management or Full Disk Access).' : code === 'ENOENT' ? 'Google Chrome has no profiles on this Mac yet.' : 'Your Chrome profiles could not be read.' };
    }
  });
  router.handle('deviceChrome.refresh', S['deviceChrome.refresh'], () => deps.deviceChrome.refreshProfile());
  router.handle('deviceChrome.show', S['deviceChrome.show'], (_e, input) => deps.deviceChrome.show(input?.url));
  router.handle('agents.sandbox.threads', S['agents.sandbox.threads'], () => deps.sandboxAgents.threadAgents());
  router.handle('agents.workspace', S['agents.workspace'], () => deps.sandboxAgents.agentWorkspaceId());
  router.handle('agents.group.list', S['agents.group.list'], () => ({ groups: deps.sandboxAgents.listGroups(), groupThreads: deps.sandboxAgents.groupThreadMap() }));
  router.handle('agents.group.create', S['agents.group.create'], (_e, input) => deps.sandboxAgents.createGroup(input.name, input.agentIds));
  router.handle('agents.group.remove', S['agents.group.remove'], async (_e, input) => { await deps.sandboxAgents.removeGroup(input.id); });
  router.handle('agents.group.messages', S['agents.group.messages'], (_e, input) => deps.sandboxAgents.groupMessages(input.groupId));
  router.handle('agents.group.send', S['agents.group.send'], (_e, input) => deps.sandboxAgents.sendGroup({
    groupId: input.groupId, text: input.text,
    ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    ...(input.agentIds !== undefined ? { agentIds: input.agentIds } : {}),
    ...(input.context !== undefined ? { context: input.context } : {}),
    ...(input.attachmentIds !== undefined ? { attachmentIds: input.attachmentIds } : {}),
    ...(input.mode !== undefined ? { mode: input.mode } : {}),
    ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
    ...(input.runOptions?.main !== undefined ? { runOptions: { main: {
      ...(input.runOptions.main.model !== undefined ? { model: input.runOptions.main.model } : {}),
      ...(input.runOptions.main.effort !== undefined ? { effort: input.runOptions.main.effort } : {}),
    } } } : {}),
  }));
  router.handle('threadTiers.get', S['threadTiers.get'], () => deps.tiers.get());
  router.handle('threadTiers.put', S['threadTiers.put'], (_e, i) => deps.tiers.put(i.key, i.pref === null ? undefined : { mode: i.pref.mode, seenUpdatedAt: i.pref.seenUpdatedAt, ...(i.pref.snoozedUntil !== undefined ? { snoozedUntil: i.pref.snoozedUntil } : {}) }));
  router.handle('threadTiers.adopt', S['threadTiers.adopt'], (_e, i) => deps.tiers.adopt(i));
  router.handle('phone.status', S['phone.status'], () => deps.phone.status());
  router.handle('phone.start', S['phone.start'], () => deps.phone.start());
  router.handle('phone.newCode', S['phone.newCode'], () => deps.phone.refreshPairing());
  router.handle('phone.signOut', S['phone.signOut'], () => deps.phone.signOutAll());
  router.handle('phone.stop', S['phone.stop'], () => deps.phone.stop());
  router.handle('sandbox.status', S['sandbox.status'], () => deps.sandboxes.status());
  router.handle('sandbox.pull', S['sandbox.pull'], async () => {
    // Downloads take minutes; start it and let the renderer poll status.
    void deps.sandboxes.pullImage().catch(() => undefined);
    return deps.sandboxes.status();
  });
  router.handle('sandbox.stop', S['sandbox.stop'], (_e, input) => deps.sandboxes.stop(input.agentId));
  router.handle('sandbox.clearBrowser', S['sandbox.clearBrowser'], (_e, input) => deps.sandboxes.clearBrowser(input.agentId));
  router.handle('sandbox.viewer', S['sandbox.viewer'], async (_e, input) => {
    if (await deps.onSandboxViewer?.({ kind: 'agent', id: input.agentId })) return;
    const endpoint = deps.sandboxes.endpoint(input.agentId);
    if (endpoint === undefined) throw new Error('This agent’s sandbox isn’t running. It starts when the agent first uses a sandbox tool.');
    await openSandboxViewer(endpoint, deps.sandboxAgents.get(input.agentId)?.name);
  });
  router.handle('sandbox.groupViewer', S['sandbox.groupViewer'], async (_e, input) => {
    const group = deps.sandboxAgents.listGroups().find((item) => item.id === input.groupId);
    if (group === undefined) throw new Error('That group no longer exists.');
    // Parts that build on each other share one sandbox; independent parts each use their member's own.
    const shared = deps.sandboxes.endpoint(groupSandboxKey(group.id));
    const open = shared !== undefined
      ? [{ endpoint: shared, title: group.name }]
      : group.agentIds.flatMap((id) => {
        const endpoint = deps.sandboxes.endpoint(id);
        return endpoint === undefined ? [] : [{ endpoint, title: deps.sandboxAgents.get(id)?.name }];
      });
    if (open.length === 0) throw new Error('No sandbox of this group is running. They start when a member first uses a sandbox tool.');
    for (const view of open) await openSandboxViewer(view.endpoint, view.title);
  });
  router.handle('sandbox.flowViewer', S['sandbox.flowViewer'], async (_e, input) => {
    if (await deps.onSandboxViewer?.({ kind: 'flow', id: input.flowId })) return;
    const flow = deps.flows.get(input.flowId);
    if (flow === undefined) throw new Error('That flow no longer exists.');
    const endpoint = deps.sandboxes.endpoint(flowSandboxKey(flow.id));
    if (endpoint === undefined) throw new Error('This flow’s sandbox isn’t running. It starts when a step first uses a sandbox tool.');
    await openSandboxViewer(endpoint, flow.name);
  });
  router.handle('mcp.cli.overview', S['mcp.cli.overview'], (_e, input) => deps.cliMcp.overview({ sync: input?.sync === true }));
  router.handle('mcp.cli.sync', S['mcp.cli.sync'], () => deps.cliMcp.sync());
  router.handle('mcp.cli.setAutoSync', S['mcp.cli.setAutoSync'], (_e, input) => deps.cliMcp.setAutoSync(input.enabled));
  router.handle('mcp.cli.add', S['mcp.cli.add'], (_e, input) => deps.cliMcp.add({
    name: input.name, endpoint: input.endpoint,
    ...(input.env !== undefined ? { env: input.env } : {}),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.clis !== undefined ? { clis: input.clis } : {}),
  }));
  router.handle('mcp.cli.install', S['mcp.cli.install'], (_e, input) => deps.cliMcp.installExisting(input.key, input.cli));
  router.handle('mcp.cli.remove', S['mcp.cli.remove'], (_e, input) => deps.cliMcp.removeFromCli(input.key, input.cli));
  router.handle('mcp.cli.removeEverywhere', S['mcp.cli.removeEverywhere'], (_e, input) => deps.cliMcp.removeEverywhere(input.key));

  router.handle('remote.list', S['remote.list'], () => deps.remote.list().map(remoteView));
  router.handle('remote.add', S['remote.add'], (_e, input) => remoteView(deps.remote.add(input)));
  router.handle('remote.remove', S['remote.remove'], (_e, input) => { deps.remote.remove(input.id); });
  router.handle('remote.setEnabled', S['remote.setEnabled'], (_e, input) => remoteView(deps.remote.setEnabled(input.id, input.enabled)));
  router.handle('remote.test', S['remote.test'], (_e, input) => deps.remote.test(input.id));

  router.handle('suggestion.list', S['suggestion.list'], () => deps.assistant.listSuggestions().slice(0, 100));
  router.handle('suggestion.confirm', S['suggestion.confirm'], async (_e, input) => {
    const suggestion = deps.assistant.getSuggestion(input.id);
    if (suggestion === undefined) throw new Error('Suggestion not found');
    // "Always do this" records a rule; it still only auto-runs when the
    // orchestrator holds every permission the action needs.
    if (input.always === true) deps.assistant.addAutoExecuteRule({ actionKind: suggestion.action.kind, subject: ORCHESTRATOR_SUBJECT });
    return deps.assistant.confirm(input.id);
  });
  router.handle('suggestion.dismiss', S['suggestion.dismiss'], (_e, input) => deps.assistant.dismiss(input.id));
  router.handle('suggestion.rules', S['suggestion.rules'], () => deps.assistant.listAutoExecuteRules());
  router.handle('suggestion.removeRule', S['suggestion.removeRule'], (_e, input) => {
    deps.assistant.removeAutoExecuteRule({ actionKind: input.actionKind, subject: ORCHESTRATOR_SUBJECT });
  });

  router.handle('learning.proposals', S['learning.proposals'], () => deps.learning.listProposals().slice(0, 100));
  router.handle('learning.approve', S['learning.approve'], (_e, input) => deps.learning.approve(input.id));
  router.handle('learning.reject', S['learning.reject'], (_e, input) => deps.learning.reject(input.id));
  router.handle('learning.stats', S['learning.stats'], () => deps.learningLoop.agentStats());
  router.handle('learning.status', S['learning.status'], () => {
    if (deps.learningCron === undefined) throw new Error('Learning cron is not configured');
    return deps.learningCron.getStatus();
  });
  router.handle('learning.setConfig', S['learning.setConfig'], (_e, input) => {
    if (deps.learningCron === undefined) throw new Error('Learning cron is not configured');
    const config = deps.learningCron.setConfig(input);
    // A newly approved (or changed) Learning LLM can now process recorded answers.
    if (config.analyzerAgentId !== undefined) deps.workingStyleWriter.scheduleIfPending();
    return config;
  });
  router.handle('learning.runNow', S['learning.runNow'], () => {
    if (deps.learningCron === undefined) throw new Error('Learning cron is not configured');
    return deps.learningCron.runNow('manual');
  });
  router.handle('learning.purgeRoutingApprovals', S['learning.purgeRoutingApprovals'], () => deps.learning.purgeRoutingApprovals());
  registerWorkingStyleHandlers({
    router,
    workingStyle: deps.workingStyle,
    writer: deps.workingStyleWriter,
    learningLlm: () => deps.learningCron?.getConfig().analyzerAgentId !== undefined,
    startInterview: deps.startInterview,
  });
}
