import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SANDBOX_AGENT_COLORS, type AgentGroup, type SandboxAgent, type SandboxAgentInput, type SandboxStatus } from '@shared/sandbox-agents';
import type { CloudHostSandboxStatus } from '@shared/remote-conductor';
import { useAgents } from '../hooks/useAgents';
import { useAgentActivity } from '../hooks/useAgentActivity';
import { useTaskStore, useUiStore } from '../stores';
import { useHostContextStore } from '../stores/host-context-store';
import { useSandboxAgentStore } from '../stores/sandbox-agent-store';
import { threadKey } from '../lib/threads';
import { relativeTime } from '../lib/time';
import { cn } from '../lib/cn';
import { ActionPopover } from '../components/ui/ActionPopover';
import { AgentAvatar } from '../components/ui/AgentAvatar';
import { Alert, Button, Dialog, inputClassName } from '../components/ui/primitives';
import { CheckIcon, ClockIcon, DownloadIcon, PlusIcon, SearchIcon, Spinner, UsersIcon, WorkflowIcon } from '../components/ui/icons';
import { AgentDialog, TEMPLATES, message } from '../components/agents/AgentDialog';
import { AgentChat, GroupAvatar, GroupChat } from '../components/agents/AgentChats';
import { FlowEditor } from '../components/agents/FlowEditor';
import { FlowHistory } from '../components/agents/FlowHistory';
import { describeCron } from '../lib/flow-schedule';
import type { AgentFlow } from '@shared/agent-flows';

// Agents: your agents, groups and flows listed in the app sidebar, the open
// conversation (or flow) filling the screen.

const rowClass = (selected: boolean): string => cn('group/row nav-row h-8 gap-2 px-2', selected && 'text-sidebar-foreground');

function AgentRow({ agent, selected, onSelect, lastAt }: {
  agent: SandboxAgent; selected: boolean; onSelect: () => void; lastAt?: string | undefined;
}): React.JSX.Element {
  const activity = useAgentActivity(agent.id);
  return (
    <li>
      <button type="button" onClick={onSelect} aria-current={selected ? 'page' : undefined} className={rowClass(selected)}>
        <AgentAvatar agent={agent} size={20} mood={activity.mood} />
        <span className="min-w-0 flex-1 truncate">{agent.name}</span>
        {activity.mood === 'working' ? <span title="Working" className="size-1.5 shrink-0 animate-status-pulse rounded-full bg-info" />
          : activity.mood === 'waiting' ? <span title="Needs your approval" className="size-1.5 shrink-0 rounded-full bg-amber-500" />
            : lastAt !== undefined ? <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">{relativeTime(lastAt)}</span> : null}
      </button>
    </li>
  );
}

function GroupRow({ group, agents, selected, onSelect }: { group: AgentGroup; agents: SandboxAgent[]; selected: boolean; onSelect: () => void }): React.JSX.Element {
  const members = group.agentIds.map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is SandboxAgent => agent !== undefined);
  return (
    <li>
      <button type="button" onClick={onSelect} aria-current={selected ? 'page' : undefined} title={members.map((member) => member.name).join(', ')} className={rowClass(selected)}>
        <GroupAvatar members={members} size={20} ringClassName={selected ? 'ring-sidebar-row-active' : 'ring-sidebar group-hover/row:ring-sidebar-row-hover'} />
        <span className="min-w-0 flex-1 truncate">{group.name}</span>
        <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">{relativeTime(group.updatedAt)}</span>
      </button>
    </li>
  );
}

function FlowRow({ flow, selected, onSelect }: { flow: AgentFlow; selected: boolean; onSelect: () => void }): React.JSX.Element {
  const scheduled = flow.schedule?.enabled === true;
  return (
    <li>
      <button type="button" onClick={onSelect} aria-current={selected ? 'page' : undefined} title={scheduled ? describeCron(flow.schedule!.cron) : undefined} className={rowClass(selected)}>
        <WorkflowIcon size={15} />
        <span className="min-w-0 flex-1 truncate">{flow.name}</span>
        {scheduled ? <ClockIcon size={12} className="shrink-0 text-sidebar-muted-foreground" /> : null}
      </button>
    </li>
  );
}

/** One line about sandboxes; expands only when something needs doing. */
function SandboxBar({ status, onPull, onStop, onClearLogins }: { status: SandboxStatus | null; onPull: () => void; onStop: (agentId: string) => void; onClearLogins: (agentId: string) => void }): React.JSX.Element | null {
  const [confirming, setConfirming] = useState<string | null>(null);
  if (status === null) return null;
  const gib = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);
  if (status.docker !== 'ready') {
    return <p className="px-1 text-2xs text-warning">{status.docker === 'not-installed' ? 'Docker is not installed' : 'Docker is not running'}</p>;
  }
  if (status.image !== 'present') {
    return (
      <div className="flex flex-col gap-1.5">
        {status.pullError !== undefined ? <p className="text-2xs text-destructive-foreground">{status.pullError}</p> : null}
        {status.image === 'pulling' ? (
          <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(3, (status.pullProgress ?? 0) * 100)}%` }} /></div>
        ) : <Button size="sm" variant="outline" onClick={onPull} title="About 12 GB"><DownloadIcon size={13} />Download sandbox</Button>}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 px-1 text-2xs text-sidebar-muted-foreground">
      <p className="flex items-center gap-1.5">
        <span className={cn('size-1.5 rounded-full', status.running.length > 0 ? 'bg-success' : 'bg-sidebar-muted-foreground/50')} />
        {status.running.length === 0 ? 'No sandboxes running' : `${status.running.length} running`}
        {status.memory !== undefined ? <span className="ml-auto tabular-nums" title="Docker memory in use">{gib(status.memory.used)} / {gib(status.memory.total)} GB</span> : null}
      </p>
      {status.running.map((run) => (
        <p key={run.agentId} className="flex items-center gap-1.5 pl-3">
          <span className="min-w-0 flex-1 truncate">{run.agentName}{run.state !== 'ready' ? ` (${run.state})` : ''}</span>
          {confirming === run.agentId ? (
            <button type="button" onClick={() => { setConfirming(null); onClearLogins(run.agentId); }} title="Stops this sandbox and signs it out of every site" className="cursor-pointer rounded px-1 text-destructive-foreground hover:bg-sidebar-row-hover">Sign out of all sites?</button>
          ) : (
            <button type="button" onClick={() => { setConfirming(run.agentId); }} title="Forget the logins saved in this sandbox's browser" className="cursor-pointer rounded px-1 hover:bg-sidebar-row-hover hover:text-sidebar-foreground">Clear logins</button>
          )}
          <button type="button" onClick={() => { onStop(run.agentId); }} className="cursor-pointer rounded px-1 hover:bg-sidebar-row-hover hover:text-sidebar-foreground">Stop</button>
        </p>
      ))}
    </div>
  );
}

/** Running Docker sandboxes on configured Cloud hosts, with Watch / Clear logins / Stop controls. */
function CloudSandboxBar({ hosts, onStop, onClearLogins, onWatch }: {
  hosts: CloudHostSandboxStatus[];
  onStop: (hostId: string, agentId: string) => void;
  onClearLogins: (hostId: string, agentId: string) => void;
  onWatch: (hostId: string, agentId: string, label: string) => void;
}): React.JSX.Element | null {
  const [confirming, setConfirming] = useState<string | null>(null);
  if (hosts.length === 0) return null;
  const gib = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1);
  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-sidebar-border/70 pt-2">
      {hosts.map((host) => {
        const running = host.status?.running ?? [];
        const memory = host.status?.memory;
        return (
          <div key={host.hostId} className="flex flex-col gap-1 px-1 text-2xs text-sidebar-muted-foreground">
            <p className="flex items-center gap-1.5">
              <span className={cn('size-1.5 rounded-full', host.error !== undefined ? 'bg-warning' : running.length > 0 ? 'bg-emerald-500' : 'bg-sidebar-muted-foreground/50')} />
              <span className="truncate font-medium text-emerald-700 dark:text-emerald-300">Cloud · {host.hostName}</span>
              <span className="shrink-0">
                {host.error !== undefined ? 'offline' : running.length === 0 ? 'idle' : `${running.length} running`}
              </span>
              {memory !== undefined ? <span className="ml-auto shrink-0 tabular-nums" title="Cloud Docker memory in use">{gib(memory.used)} / {gib(memory.total)} GB</span> : null}
            </p>
            {running.map((run) => {
              const confirmKey = `${host.hostId}:${run.agentId}`;
              return (
                <p key={run.agentId} className="flex items-center gap-1.5 pl-3">
                  <span className="min-w-0 flex-1 truncate">{run.agentName}{run.state !== 'ready' ? ` (${run.state})` : ''}</span>
                  {run.state === 'ready' ? (
                    <button type="button" onClick={() => { onWatch(host.hostId, run.agentId, run.agentName); }} title={`Watch ${run.agentName} live on ${host.hostName}`} className="cursor-pointer rounded px-1 hover:bg-sidebar-row-hover hover:text-sidebar-foreground">Watch</button>
                  ) : null}
                  {confirming === confirmKey ? (
                    <button type="button" onClick={() => { setConfirming(null); onClearLogins(host.hostId, run.agentId); }} title="Stops this Cloud sandbox and signs it out of every site" className="cursor-pointer rounded px-1 text-destructive-foreground hover:bg-sidebar-row-hover">Sign out?</button>
                  ) : (
                    <button type="button" onClick={() => { setConfirming(confirmKey); }} title="Forget the logins saved in this Cloud sandbox's browser" className="cursor-pointer rounded px-1 hover:bg-sidebar-row-hover hover:text-sidebar-foreground">Clear</button>
                  )}
                  <button type="button" onClick={() => { onStop(host.hostId, run.agentId); }} className="cursor-pointer rounded px-1 hover:bg-sidebar-row-hover hover:text-sidebar-foreground">Stop</button>
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function NewGroupDialog({ agents, onClose, onCreated }: { agents: SandboxAgent[]; onClose: () => void; onCreated: (group: AgentGroup) => void }): React.JSX.Element {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function create(): Promise<void> {
    setBusy(true); setError(null);
    try { onCreated(await window.conductor.sandboxAgents.createGroup({ name, agentIds: picked })); onClose(); }
    catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="New group" width="max-w-md"
      footer={<>
        <Button size="md" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button size="md" variant="primary" disabled={busy || picked.length < 2} onClick={() => { void create(); }}>{busy ? <Spinner size={13} /> : null}Create group</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <input className={inputClassName} value={name} maxLength={60} placeholder="Group name (optional)" aria-label="Group name" onChange={(e) => { setName(e.target.value); }} />
        <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto" aria-label="Members">
          {agents.map((agent) => {
            const on = picked.includes(agent.id);
            return (
              <li key={agent.id}>
                <button type="button" role="checkbox" aria-checked={on} onClick={() => { setPicked(on ? picked.filter((id) => id !== agent.id) : [...picked, agent.id]); }}
                  className={cn('flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-ring', on ? 'bg-primary/10' : 'hover:bg-accent')}>
                  <AgentAvatar agent={agent} size={30} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{agent.name}</span>
                  <span className={cn('flex size-5 items-center justify-center rounded-full border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong')}>{on ? <CheckIcon size={11} /> : null}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {agents.length < 2 ? <p className="text-xs text-muted-foreground">Create at least two agents first.</p> : null}
        {error !== null ? <Alert>{error}</Alert> : null}
      </div>
    </Dialog>
  );
}

export function AgentsScreen(): React.JSX.Element {
  const agents = useSandboxAgentStore((s) => s.agents);
  const groups = useSandboxAgentStore((s) => s.groups);
  const threads = useSandboxAgentStore((s) => s.threads);
  const groupThreads = useSandboxAgentStore((s) => s.groupThreads);
  const loaded = useSandboxAgentStore((s) => s.loaded);
  const refresh = useSandboxAgentStore((s) => s.refresh);
  const tasks = useTaskStore((s) => s.tasks);
  const clis = useAgents();
  const selection = useSandboxAgentStore((s) => s.selection);
  const slot = useUiStore((s) => s.sidebarSlot);
  const select = useSandboxAgentStore((s) => s.select);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<SandboxStatus | null>(null);
  const [cloudSandboxes, setCloudSandboxes] = useState<CloudHostSandboxStatus[]>([]);
  const activeRemote = useHostContextStore((s) => s.active);
  const cloudProfiles = useHostContextStore((s) => s.profiles);
  const delegations = useHostContextStore((s) => s.delegations);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; input: SandboxAgentInput } | null>(null);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [flows, setFlows] = useState<AgentFlow[]>([]);
  const loadFlows = useCallback(async () => { try { setFlows(await window.conductor.flows.list()); } catch { /* none shown */ } }, []);
  useEffect(() => { void loadFlows(); }, [loadFlows]);
  const [deleting, setDeleting] = useState<{ kind: 'agent' | 'group' | 'flow'; id: string; name: string } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const next = await window.conductor.sandbox.status();
      setStatus((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    } catch { /* shown as unknown */ }
    if (activeRemote === null && cloudProfiles.length > 0) {
      try {
        const nextCloud = await window.conductor.remoteConductor.sandboxStatus();
        setCloudSandboxes((current) => (JSON.stringify(current) === JSON.stringify(nextCloud) ? current : nextCloud));
      } catch { /* ignore */ }
    } else {
      setCloudSandboxes([]);
    }
  }, [activeRemote, cloudProfiles.length]);
  useEffect(() => { void refresh(); void loadStatus(); }, [refresh, loadStatus]);
  // Chats without a project live in the hidden agent workspace, which the
  // project loaders skip; load them here.
  useEffect(() => {
    void window.conductor.sandboxAgents.workspace()
      .then((workspaceId) => window.conductor.task.list({ workspaceId, limit: 200 }))
      .then((list) => { useTaskStore.getState().setTasks(list); })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    const timer = window.setInterval(() => { void loadStatus(); }, status?.image === 'pulling' ? 1_500 : 8_000);
    return () => { window.clearInterval(timer); };
  }, [status?.image, loadStatus]);

  // Each agent's latest 1:1 message, for the list.
  const lastByAgent = useMemo(() => {
    const out = new Map<string, { at: string; text: string }>();
    for (const task of Object.values(tasks)) {
      const key = threadKey(task);
      const agentId = threads[key];
      if (agentId === undefined || key in groupThreads) continue;
      const prev = out.get(agentId);
      if (prev === undefined || task.updatedAt > prev.at) out.set(agentId, { at: task.updatedAt, text: task.objective.split('\n')[0] ?? '' });
    }
    return out;
  }, [tasks, threads, groupThreads]);

  const q = query.trim().toLowerCase();
  const shownGroups = groups.filter((group) => q === '' || group.name.toLowerCase().includes(q));
  const shownAgents = useMemo(() => [...agents]
    .filter((agent) => q === '' || agent.name.toLowerCase().includes(q))
    .sort((a, b) => (lastByAgent.get(b.id)?.at ?? b.createdAt).localeCompare(lastByAgent.get(a.id)?.at ?? a.createdAt)), [agents, q, lastByAgent]);
  const selectedAgent = selection?.kind === 'agent' ? agents.find((agent) => agent.id === selection.id) : undefined;
  const selectedFlowId = selection?.kind === 'flow' ? selection.id : undefined;
  const selectedFlow = selectedFlowId === undefined ? undefined : flows.find((flow) => flow.id === selectedFlowId);
  // The flow to go back to from the history.
  const lastFlow = useRef<string | undefined>(undefined);
  if (selectedFlowId !== undefined && selectedFlowId !== 'new') lastFlow.current = selectedFlowId;
  const shownFlows = flows.filter((flow) => q === '' || flow.name.toLowerCase().includes(q));
  const selectedGroup = selection?.kind === 'group' ? groups.find((group) => group.id === selection.id) : undefined;
  const defaultClis = clis.filter((cli) => cli.available && !cli.remote).map((cli) => cli.id);
  const blank = (): SandboxAgentInput => ({ name: '', description: '', instructions: '', clis: defaultClis, tools: ['browser', 'files'], approval: 'risky', color: SANDBOX_AGENT_COLORS[agents.length % SANDBOX_AGENT_COLORS.length]! });

  // Open the first conversation when nothing (or something deleted) is selected.
  const firstAgentId = shownAgents[0]?.id;
  useEffect(() => {
    if (!loaded || selectedAgent !== undefined || selectedGroup !== undefined || selectedFlowId !== undefined || selection?.kind === 'history' || firstAgentId === undefined) return;
    select({ kind: 'agent', id: firstAgentId });
  }, [loaded, selectedAgent, selectedGroup, selectedFlowId, selection?.kind, firstAgentId, select]);

  const list = (
    <div aria-label="Conversations" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-2 py-2">
        <button type="button" onClick={() => { select({ kind: 'history', id: 'all' }); }} aria-current={selection?.kind === 'history' ? 'page' : undefined} className={cn(rowClass(selection?.kind === 'history'), 'min-w-0 flex-1')}>
          <ClockIcon size={15} /><span className="flex-1">Run history</span>
        </button>
        <ActionPopover label="Create an agent, group or flow" trigger={<><PlusIcon size={13} />New</>}>
          <Button variant="ghost" onClick={() => { setEditing({ id: null, input: blank() }); }}>
            <PlusIcon size={14} />New agent
          </Button>
          <Button variant="ghost" disabled={agents.length < 2} onClick={() => { setCreatingGroup(true); }}>
            <UsersIcon size={14} />
            <span>New group{agents.length < 2 ? <span className="block text-xs text-muted-foreground">Requires two agents</span> : null}</span>
          </Button>
          <Button variant="ghost" onClick={() => { select({ kind: 'flow', id: 'new' }); }}>
            <WorkflowIcon size={14} />New flow
          </Button>
        </ActionPopover>
      </div>
      {query !== '' || agents.length + groups.length + flows.length > 8 ? (
        <div className="px-2 pb-1">
          <label className="flex h-7 items-center gap-2 rounded-md bg-sidebar-row-hover px-2 text-sidebar-muted-foreground focus-within:text-sidebar-foreground">
            <SearchIcon size={12} />
            <span className="sr-only">Search</span>
            <input value={query} onChange={(event) => { setQuery(event.target.value); }} placeholder="Search conversations" className="min-w-0 flex-1 bg-transparent text-xs text-sidebar-foreground outline-none placeholder:text-sidebar-muted-foreground" />
          </label>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {shownFlows.length > 0 ? (
          <>
            <h2 className="side-label">Flows</h2>
            <ul className="flex flex-col gap-px">
              {shownFlows.map((flow) => <FlowRow key={flow.id} flow={flow} selected={selectedFlowId === flow.id} onSelect={() => { select({ kind: 'flow', id: flow.id }); }} />)}
            </ul>
          </>
        ) : null}
        {shownGroups.length > 0 ? (
          <>
            <h2 className="side-label">Groups</h2>
            <ul className="flex flex-col gap-px">
              {shownGroups.map((group) => <GroupRow key={group.id} group={group} agents={agents} selected={selectedGroup?.id === group.id} onSelect={() => { select({ kind: 'group', id: group.id }); }} />)}
            </ul>
          </>
        ) : null}
        {shownAgents.length > 0 ? (
          <>
            <h2 className="side-label">Agents</h2>
            <ul className="flex flex-col gap-px">
              {shownAgents.map((agent) => (
                <AgentRow key={agent.id} agent={agent} selected={selectedAgent?.id === agent.id} onSelect={() => { select({ kind: 'agent', id: agent.id }); }} lastAt={lastByAgent.get(agent.id)?.at} />
              ))}
            </ul>
          </>
        ) : null}
        {loaded && agents.length === 0 ? (
          <>
            <h2 className="side-label">Start from</h2>
            <ul className="flex flex-col gap-px" aria-label="Templates">
              {TEMPLATES.map((template) => (
                <li key={template.name}>
                  <button type="button" onClick={() => { setEditing({ id: null, input: { ...template, clis: defaultClis } }); }} title={template.description} className={rowClass(false)}>
                    <AgentAvatar agent={template} size={20} />
                    <span className="min-w-0 flex-1 truncate">{template.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
      <div className="shrink-0 border-t border-sidebar-border px-3 py-2">
        <SandboxBar
          status={status}
          onPull={() => { void window.conductor.sandbox.pull().then(setStatus).catch((err: unknown) => { setError(message(err)); }); }}
          onStop={(agentId) => { void window.conductor.sandbox.stop(agentId).then(loadStatus).catch((err: unknown) => { setError(message(err)); }); }}
          onClearLogins={(agentId) => { void window.conductor.sandbox.clearBrowser(agentId).then(loadStatus).catch((err: unknown) => { setError(message(err)); }); }}
        />
        <CloudSandboxBar
          hosts={cloudSandboxes}
          onStop={(hostId, agentId) => { void window.conductor.remoteConductor.sandboxStop(hostId, agentId).then(loadStatus).catch((err: unknown) => { setError(message(err)); }); }}
          onClearLogins={(hostId, agentId) => { void window.conductor.remoteConductor.sandboxClearBrowser(hostId, agentId).then(loadStatus).catch((err: unknown) => { setError(message(err)); }); }}
          onWatch={(hostId, agentId, label) => { void window.conductor.remoteConductor.sandboxWatch(hostId, agentId, label).catch((err: unknown) => { setError(message(err)); }); }}
        />
      </div>
    </div>
  );

  return (
    <div data-screen="agents" className="flex h-full min-h-0">
      {/* The list lives in the app sidebar; when the sidebar is hidden it is hidden too (never drawn inline). */}
      {slot !== null ? createPortal(list, slot) : null}

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {error !== null ? <div className="px-4 pt-3"><Alert action={<Button size="xs" variant="ghost" onClick={() => { setError(null); }}>Dismiss</Button>}>{error}</Alert></div> : null}
        {selection?.kind === 'history' ? (
          <FlowHistory onOpenFlow={(flowId) => { select({ kind: 'flow', id: flowId }); }}
            onBack={() => { const target = flows.find((flow) => flow.id === lastFlow.current)?.id ?? flows[0]?.id; select(target !== undefined ? { kind: 'flow', id: target } : shownAgents[0] !== undefined ? { kind: 'agent', id: shownAgents[0].id } : null); }} />
        ) : selectedFlowId !== undefined && (selectedFlow !== undefined || selectedFlowId === 'new') ? (
          <FlowEditor key={selectedFlow?.id ?? 'new'} flow={selectedFlow ?? null} agents={agents}
            sandboxRunning={selectedFlow !== undefined && (
              status?.running.some((run) => run.state === 'ready' && run.agentId === `group-flow-${selectedFlow.id}`) === true
              || cloudSandboxes.some((h) => h.hostId === delegations[`flow:${selectedFlow.id}`] && h.status?.running.some((r) => r.state === 'ready' && r.agentName.toLowerCase() === selectedFlow.name.toLowerCase()) === true)
            )}
            onSaved={(flow) => { void loadFlows(); if (selectedFlowId === 'new') select({ kind: 'flow', id: flow.id }); }}
            onDeleted={() => { if (selectedFlow !== undefined) setDeleting({ kind: 'flow', id: selectedFlow.id, name: selectedFlow.name }); }}
            onOpenHistory={() => { select({ kind: 'history', id: 'all' }); }} />
        ) : selectedAgent !== undefined ? (
          <AgentChat
            agent={selectedAgent}
            sandboxRunning={
              status?.running.some((run) => run.agentId === selectedAgent.id && run.state === 'ready') === true
              || cloudSandboxes.some((h) => h.hostId === delegations[`agent:${selectedAgent.id}`] && h.status?.running.some((r) => r.state === 'ready' && r.agentName.toLowerCase() === selectedAgent.name.toLowerCase()) === true)
            }
            onEdit={() => { setEditing({ id: selectedAgent.id, input: { name: selectedAgent.name, description: selectedAgent.description, instructions: selectedAgent.instructions, clis: selectedAgent.clis, models: selectedAgent.models, tools: selectedAgent.tools, approval: selectedAgent.approval, color: selectedAgent.color, icon: selectedAgent.icon } }); }}
            onDelete={() => { setDeleting({ kind: 'agent', id: selectedAgent.id, name: selectedAgent.name }); }}
          />
        ) : selectedGroup !== undefined ? (
          <GroupChat group={selectedGroup} agents={agents} sandboxRunning={status?.running.some((run) => run.state === 'ready' && (run.agentId === `group-${selectedGroup.id}` || selectedGroup.agentIds.includes(run.agentId))) === true} onDelete={() => { setDeleting({ kind: 'group', id: selectedGroup.id, name: selectedGroup.name }); }} />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm font-semibold text-foreground">{loaded && agents.length === 0 ? 'Create your first agent' : 'Pick a conversation'}</p>
            {loaded && agents.length === 0 ? <Button size="md" variant="primary" onClick={() => { setEditing({ id: null, input: blank() }); }}><PlusIcon size={14} />New agent</Button> : null}
          </div>
        )}
      </main>

      {editing !== null ? (
        <AgentDialog open initial={editing.input} editingId={editing.id} clis={clis} onClose={() => { setEditing(null); }}
          onSaved={(agent) => { void refresh(); select({ kind: 'agent', id: agent.id }); }} />
      ) : null}
      {creatingGroup ? <NewGroupDialog agents={agents} onClose={() => { setCreatingGroup(false); }} onCreated={(group) => { void refresh(); select({ kind: 'group', id: group.id }); }} /> : null}
      <Dialog
        open={deleting !== null}
        onClose={() => { setDeleting(null); }}
        title={`Delete ${deleting?.name ?? ''}?`}
        footer={<>
          <Button size="md" variant="ghost" onClick={() => { setDeleting(null); }}>Keep</Button>
          <Button size="md" variant="destructive" onClick={() => {
            const target = deleting;
            setDeleting(null);
            if (target === null) return;
            const run = target.kind === 'agent' ? window.conductor.sandboxAgents.remove(target.id) : target.kind === 'group' ? window.conductor.sandboxAgents.removeGroup(target.id) : window.conductor.flows.remove(target.id);
            void run.then(() => { select(null); return Promise.all([refresh(), loadFlows()]); }).catch((err: unknown) => { setError(message(err)); });
          }}>Delete</Button>
        </>}
      />
    </div>
  );
}
