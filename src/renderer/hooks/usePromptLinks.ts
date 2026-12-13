import { useEffect, useRef } from 'react';
import { parsePromptLink, promptLinkUrl, type PromptLink } from '@shared/conversation';
import type { AgentOption } from '@shared/integrations-contract';
import type { Workspace } from '@shared/domain';
import type { ComposerSeed } from '../stores/ui-store';
import { useUiStore, useWorkspaceStore } from '../stores';
import { useHostContextStore } from '../stores/host-context-store';
import { useThreadNavigation } from './useThreadNavigation';

// conductor://prompt links arrive from the main process (validated there and
// again here). Each opens a new-thread draft prefilled for review; nothing is
// ever sent automatically, and a draft already in progress is never replaced.

/** Re-validate a link payload received over IPC. */
export function promptLinkFrom(payload: unknown): PromptLink | null {
  if (payload === null || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  if (typeof p.text !== 'string') return null;
  if ((p.project !== undefined && typeof p.project !== 'string') || (p.model !== undefined && typeof p.model !== 'string') || (p.pr !== undefined && typeof p.pr !== 'number')) return null;
  return parsePromptLink(promptLinkUrl({
    text: p.text, ...(typeof p.project === 'string' ? { project: p.project } : {}), ...(typeof p.model === 'string' ? { model: p.model } : {}), ...(typeof p.pr === 'number' ? { pr: p.pr } : {}),
  }));
}

/** Which project, agent and model a link names, among what exists here. */
export function resolvePromptLink(link: PromptLink, workspaces: readonly Workspace[], agents: readonly AgentOption[]): {
  workspace?: Workspace; agentId?: string; model?: string; notes: string[];
} {
  const notes: string[] = [];
  const name = link.project?.toLowerCase();
  const workspace = link.project === undefined ? undefined : workspaces.find((w) => w.id === link.project) ?? workspaces.find((w) => w.name.toLowerCase() === name);
  if (link.project !== undefined && workspace === undefined) notes.push(`Project “${link.project}” was not found.`);
  const available = agents.filter((a) => a.available);
  let agentId: string | undefined;
  let model: string | undefined;
  if (link.model !== undefined) {
    const slash = link.model.indexOf('/');
    if (available.some((a) => a.id === link.model)) agentId = link.model;
    else if (slash > 0 && available.some((a) => a.id === link.model!.slice(0, slash))) {
      agentId = link.model.slice(0, slash);
      model = link.model.slice(slash + 1) || undefined;
    } else notes.push(`Agent or model “${link.model}” is not available; choose one before sending.`);
  }
  return { ...(workspace ? { workspace } : {}), ...(agentId ? { agentId } : {}), ...(model ? { model } : {}), notes };
}

export function usePromptLinks(): void {
  const { newThread } = useThreadNavigation();
  const navigate = useRef(newThread);
  navigate.current = newThread;
  useEffect(() => {
    const bridge = window.conductor.conversation;
    if (bridge === undefined) return undefined;
    const open = async (link: PromptLink): Promise<void> => {
      const ui = useUiStore.getState();
      const host = useHostContextStore.getState().active;
      if (localStorage.getItem('conductor.drafts.' + (host?.url ?? 'local') + '.new')) {
        ui.setNotice('A prompt link was opened, but a new-thread draft is in progress. Stash or send it, then open the link again.');
        return;
      }
      const agents = await window.conductor.agents.list().catch((): AgentOption[] => []);
      const { workspace, agentId, model, notes } = resolvePromptLink(link, useWorkspaceStore.getState().workspaces, agents);
      let text = link.text;
      let attachment: ComposerSeed['attachment'];
      if (link.pr !== undefined) {
        const pr = workspace !== undefined ? await window.conductor.github.getPr({ workspaceId: workspace.id, number: link.pr }).catch(() => undefined) : undefined;
        if (pr !== undefined) attachment = { name: `pr-${link.pr}.md`, markdown: `# Pull request #${pr.detail.number}: ${pr.detail.title}\n\n${pr.detail.url}\n\nBranch ${pr.detail.headBranch} → ${pr.detail.baseBranch}\n\n${pr.detail.body}` };
        else text = `${text}\n\nPull request #${link.pr}`;
      }
      ui.setComposerSeed({
        workspaceId: workspace?.id ?? useWorkspaceStore.getState().activeWorkspaceId ?? '', text,
        ...(attachment !== undefined ? { attachment } : {}), ...(agentId !== undefined ? { agentId } : {}), ...(model !== undefined ? { model } : {}),
      });
      await navigate.current(workspace?.id);
      ui.setNotice(['Opened a prompt link as a draft. Review it before sending.', ...notes].join(' '));
    };
    void bridge.pendingPromptLink().then((link) => { if (link !== null) void open(link); }).catch(() => undefined);
    return window.conductor.on('prompt.link', (payload) => {
      const link = promptLinkFrom(payload);
      if (link !== null) void open(link);
    });
  }, []);
}
