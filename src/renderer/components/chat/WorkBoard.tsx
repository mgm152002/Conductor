import {ImportSession} from './ImportSession';
import { GENERAL_WORKSPACE_ID } from '@shared/domain';
import { useComposerStore, useUiStore, useWorkspaceStore } from '../../stores';
import { sandboxAgentIdFrom, useSandboxAgentStore } from '../../stores/sandbox-agent-store';
import { AgentSetupNotice } from './AgentSetupNotice';
import { Mem0OfflineNotice } from './Mem0OfflineNotice';
import { Composer } from './Composer';
import { HostBadge } from '../ui/HostBadge';
import { DelegateToCloudButton } from '../phone/DelegateToCloudButton';
import { useT } from '../../lib/i18n';

// Where Work opens: a header and the composer for a new thread, centred.
// Threads themselves are listed by project in the sidebar.
export function WorkBoard(): React.JSX.Element {
  const planMode = useUiStore((s) => s.planMode);
  const t = useT();
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const project = workspaces.find((w) => w.id === activeWorkspaceId);
  const agentId = useComposerStore((s) => s.agentId);
  const sandboxAgents = useSandboxAgentStore((s) => s.agents);
  const sandboxAgent = sandboxAgents.find((a) => a.id === sandboxAgentIdFrom(agentId));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="window-header flex shrink-0 items-center gap-2.5 px-4">
        <h1 className="text-[13px] font-medium text-foreground">{t('work.title')}</h1>
        <HostBadge />
        <div className="[-webkit-app-region:no-drag]"><ImportSession/></div>
        <DelegateToCloudButton
          target={sandboxAgent !== undefined
            ? { kind: 'agent', sandboxAgentId: sandboxAgent.id, agentName: sandboxAgent.name }
            : { kind: 'project', workspaceId: project?.id ?? GENERAL_WORKSPACE_ID, projectName: project?.name ?? 'General' }}
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto px-5 pb-[12vh]">
        <div className="mx-auto w-full max-w-(--chat-max)">
          <h1 className="mb-6 w-full text-center text-2xl font-normal tracking-tight text-foreground sm:text-3xl">{t('work.heading')}</h1>
          <AgentSetupNotice />
          <Mem0OfflineNotice />
          <Composer task={null} autoFocus variant="hero" />
          {planMode ? <p className="mt-2 text-center text-2xs text-muted-foreground">{t('work.planHint')}</p> : null}
        </div>
      </div>
    </div>
  );
}
