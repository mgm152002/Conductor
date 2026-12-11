import { useCallback, useEffect, useState } from 'react';
import type { RemoteCliId, RemoteCliStatusEntry, RemoteConductorProfile, RemoteConductorState, RemoteHostCredentialsStatus } from '@shared/remote-conductor';
import { useHostContextStore } from '../../stores/host-context-store';
import { cn } from '../../lib/cn';
import { Alert, Badge, Button, EmptyState, inputClassName } from '../ui/primitives';
import { CheckIcon, ChevronDownIcon, PlusIcon, RotateIcon, ServerIcon, Spinner, StopIcon, TrashIcon } from '../ui/icons';
import { SettingsGroup, SettingsSection } from './SettingsLayout';

// Settings → Connections → Remote hosts.
// Shows every configured cloud VM / remote Mac with smooth T3 Code-style
// accordion expand/collapse, live connection pulse, inline configuration, and
// 1-click SSH update & redeploy.

const clean = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err));

const CLI_CHOICES: ReadonlyArray<{ id: RemoteCliId; label: string }> = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'kiro', label: 'Kiro' },
];

interface Draft {
  name: string;
  url: string;
  sshHost: string;
  sshPort: string;
  sshKeyPath: string;
  token: string;
  ngrokAuthtoken: string;
  clis: RemoteCliId[];
  pullSandbox: boolean;
}

function draftFromProfile(profile: RemoteConductorProfile): Draft {
  return {
    name: profile.name,
    url: profile.url,
    sshHost: profile.sshHost ?? '',
    sshPort: profile.sshPort !== undefined ? String(profile.sshPort) : '',
    sshKeyPath: profile.sshKeyPath ?? '',
    token: '',
    ngrokAuthtoken: '',
    clis: ['codex', 'claude-code', 'opencode', 'antigravity'],
    pullSandbox: false,
  };
}

export function RemoteHostsSettings(): React.JSX.Element {
  const [state, setState] = useState<RemoteConductorState | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authInput, setAuthInput] = useState('');
  const [cliStatuses, setCliStatuses] = useState<Record<string, RemoteCliStatusEntry[]>>({});
  const [checkingCliId, setCheckingCliId] = useState<string | null>(null);
  const [syncingMcpId, setSyncingMcpId] = useState<string | null>(null);
  const [linkingMemId, setLinkingMemId] = useState<string | null>(null);
  const [remoteCreds, setRemoteCreds] = useState<Record<string, RemoteHostCredentialsStatus>>({});
  const [credsBusyId, setCredsBusyId] = useState<string | null>(null);
  const [credsFormHostId, setCredsFormHostId] = useState<string | null>(null);
  const [slackTokenDraft, setSlackTokenDraft] = useState('');
  const [slackChannelDraft, setSlackChannelDraft] = useState('');
  const [mailKeyDraft, setMailKeyDraft] = useState('');
  const [mailOwnerDraft, setMailOwnerDraft] = useState('');

  const openRemoteDialog = useHostContextStore((s) => s.openDialog);
  const provision = useHostContextStore((s) => s.provision);
  const setProvision = useHostContextStore((s) => s.setProvision);
  const cancelProvision = useHostContextStore((s) => s.cancelProvision);
  const authSession = useHostContextStore((s) => s.authSession);
  const setAuthSession = useHostContextStore((s) => s.setAuthSession);
  const refreshGlobalHost = useHostContextStore((s) => s.refresh);

  const refresh = useCallback(async () => {
    try {
      const next = await window.conductor.remoteConductor.status();
      setState(next);
    } catch (err) {
      setError(clean(err));
    }
  }, []);

  const probeCliStatus = useCallback(async (profile: RemoteConductorProfile, overrideDraft?: Draft) => {
    const sshHost = (overrideDraft?.sshHost.trim() || profile.sshHost)?.trim();
    if (sshHost === undefined || sshHost === '') return;
    setCheckingCliId(profile.id);
    const portNum = overrideDraft?.sshPort.trim() ? Number(overrideDraft.sshPort.trim()) : profile.sshPort;
    const keyPath = overrideDraft?.sshKeyPath.trim() || profile.sshKeyPath;
    try {
      const entries = await window.conductor.remoteConductor.cliStatus({
        sshHost,
        ...(portNum !== undefined && Number.isInteger(portNum) ? { sshPort: portNum } : {}),
        ...(keyPath !== undefined && keyPath !== '' ? { sshKeyPath: keyPath } : {}),
      });
      setCliStatuses((prev) => ({ ...prev, [profile.id]: entries }));
    } catch { /* non-fatal */ } finally {
      setCheckingCliId((cur) => (cur === profile.id ? null : cur));
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (provision?.state === 'ready') void refresh();
  }, [provision?.state, refresh]);
  useEffect(() => {
    if (authSession?.state === 'completed' && expandedId !== null && state !== null) {
      const profile = state.profiles.find((p) => p.id === expandedId);
      if (profile !== undefined) void probeCliStatus(profile, drafts[profile.id]);
    }
  }, [authSession?.state, expandedId, state, drafts, probeCliStatus]);

  const loadRemoteCreds = useCallback(async (hostId: string) => {
    setCredsBusyId(hostId);
    try {
      const status = await window.conductor.remoteConductor.credsStatus(hostId);
      setRemoteCreds((prev) => ({ ...prev, [hostId]: status }));
    } catch { /* non-fatal if host offline */ } finally {
      setCredsBusyId((cur) => (cur === hostId ? null : cur));
    }
  }, []);

  async function syncRemoteSlackLocal(profile: RemoteConductorProfile): Promise<void> {
    setCredsBusyId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const next = await window.conductor.remoteConductor.credsSetSlack({ id: profile.id, useLocal: true, sendOnly: true });
      setRemoteCreds((prev) => ({ ...prev, [profile.id]: next }));
      setSavedNotice(`Enabled send-only Slack streaming on ${profile.name}. Delegated threads now finish even if your laptop sleeps.`);
    } catch (err) {
      setError(clean(err));
    } finally {
      setCredsBusyId((cur) => (cur === profile.id ? null : cur));
    }
  }

  async function saveRemoteSlackManual(profile: RemoteConductorProfile): Promise<void> {
    setCredsBusyId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const next = await window.conductor.remoteConductor.credsSetSlack({
        id: profile.id,
        botToken: slackTokenDraft.trim(),
        channelId: slackChannelDraft.trim(),
        sendOnly: true,
      });
      setRemoteCreds((prev) => ({ ...prev, [profile.id]: next }));
      setSlackTokenDraft('');
      setSlackChannelDraft('');
      setCredsFormHostId(null);
      setSavedNotice(`Saved send-only Slack credentials on ${profile.name}.`);
    } catch (err) {
      setError(clean(err));
    } finally {
      setCredsBusyId((cur) => (cur === profile.id ? null : cur));
    }
  }

  async function clearRemoteSlack(profile: RemoteConductorProfile): Promise<void> {
    setCredsBusyId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const next = await window.conductor.remoteConductor.credsClearSlack(profile.id);
      setRemoteCreds((prev) => ({ ...prev, [profile.id]: next }));
      setSavedNotice(`Removed Slack credentials from ${profile.name}.`);
    } catch (err) {
      setError(clean(err));
    } finally {
      setCredsBusyId((cur) => (cur === profile.id ? null : cur));
    }
  }

  async function saveRemoteMail(profile: RemoteConductorProfile): Promise<void> {
    setCredsBusyId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const next = await window.conductor.remoteConductor.credsSetMail({
        id: profile.id,
        apiKey: mailKeyDraft.trim(),
        owner: mailOwnerDraft.trim(),
      });
      setRemoteCreds((prev) => ({ ...prev, [profile.id]: next }));
      setMailKeyDraft('');
      setMailOwnerDraft('');
      setSavedNotice(`Saved AgentMail credentials on ${profile.name}.`);
    } catch (err) {
      setError(clean(err));
    } finally {
      setCredsBusyId((cur) => (cur === profile.id ? null : cur));
    }
  }

  async function clearRemoteMail(profile: RemoteConductorProfile): Promise<void> {
    setCredsBusyId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const next = await window.conductor.remoteConductor.credsClearMail(profile.id);
      setRemoteCreds((prev) => ({ ...prev, [profile.id]: next }));
      setSavedNotice(`Removed AgentMail credentials from ${profile.name}.`);
    } catch (err) {
      setError(clean(err));
    } finally {
      setCredsBusyId((cur) => (cur === profile.id ? null : cur));
    }
  }

  function toggleExpand(profile: RemoteConductorProfile): void {
    setSavedNotice(null);
    setError(null);
    if (expandedId === profile.id) {
      setExpandedId(null);
      return;
    }
    setDrafts((prev) => (prev[profile.id] !== undefined ? prev : { ...prev, [profile.id]: draftFromProfile(profile) }));
    setExpandedId(profile.id);
    if (profile.sshHost !== undefined && cliStatuses[profile.id] === undefined) {
      void probeCliStatus(profile);
    }
    if (remoteCreds[profile.id] === undefined) {
      void loadRemoteCreds(profile.id);
    }
  }

  function updateDraft(id: string, patch: Partial<Draft>): void {
    setDrafts((prev) => {
      const cur = prev[id];
      return cur === undefined ? prev : { ...prev, [id]: { ...cur, ...patch } };
    });
  }

  function toggleDraftCli(id: string, cli: RemoteCliId): void {
    const cur = drafts[id];
    if (cur === undefined) return;
    const clis = cur.clis.includes(cli) ? cur.clis.filter((c) => c !== cli) : [...cur.clis, cli];
    updateDraft(id, { clis });
  }

  async function saveProfile(profile: RemoteConductorProfile): Promise<void> {
    const draft = drafts[profile.id];
    if (draft === undefined) return;
    setBusyId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const portNum = draft.sshPort.trim() === '' ? null : Number(draft.sshPort.trim());
      if (portNum !== null && (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535)) {
        throw new Error('SSH port must be between 1 and 65535.');
      }
      const next = await window.conductor.remoteConductor.update({
        id: profile.id,
        name: draft.name.trim() || profile.name,
        url: draft.url.trim() || profile.url,
        ...(draft.token.trim() !== '' ? { token: draft.token.trim() } : {}),
        sshHost: draft.sshHost.trim() || null,
        sshPort: portNum,
        sshKeyPath: draft.sshKeyPath.trim() || null,
      });
      setState(next);
      updateDraft(profile.id, { token: '' });
      void refreshGlobalHost();
      setSavedNotice(`Saved changes for ${draft.name.trim() || profile.name}.`);
    } catch (err) {
      setError(clean(err));
    } finally {
      setBusyId(null);
    }
  }

  async function redeployProfile(profile: RemoteConductorProfile): Promise<void> {
    const draft = drafts[profile.id] ?? draftFromProfile(profile);
    const sshHost = draft.sshHost.trim() || profile.sshHost;
    if (sshHost === undefined || sshHost === '') {
      setError('Add an SSH host first to update and redeploy over SSH.');
      return;
    }
    setError(null);
    setSavedNotice(null);
    const portNum = draft.sshPort.trim() ? Number(draft.sshPort.trim()) : profile.sshPort;
    try {
      const started = await window.conductor.remoteConductor.provisionStart({
        sshHost,
        ...(portNum !== undefined && Number.isInteger(portNum) ? { sshPort: portNum } : {}),
        ...(draft.sshKeyPath.trim() || profile.sshKeyPath ? { sshKeyPath: (draft.sshKeyPath.trim() || profile.sshKeyPath)! } : {}),
        name: draft.name.trim() || profile.name,
        clis: draft.clis,
        ...(draft.ngrokAuthtoken.trim() !== '' ? { ngrokAuthtoken: draft.ngrokAuthtoken.trim() } : {}),
        ...(draft.pullSandbox ? { pullSandbox: true } : {}),
      });
      setProvision(started);
      setExpandedId(profile.id);
    } catch (err) {
      setError(clean(err));
    }
  }

  async function connectProfile(id: string): Promise<void> {
    setBusyId(id); setError(null);
    try {
      await window.conductor.remoteConductor.connectSaved(id);
      window.location.reload();
    } catch (err) {
      setError(clean(err));
      setBusyId(null);
    }
  }

  async function disconnectActive(): Promise<void> {
    setBusyId('disconnect'); setError(null);
    try {
      await window.conductor.remoteConductor.disconnect();
      window.location.reload();
    } catch (err) {
      setError(clean(err));
      setBusyId(null);
    }
  }

  async function startCliAuth(profile: RemoteConductorProfile, cli: RemoteCliId): Promise<void> {
    const draft = drafts[profile.id] ?? draftFromProfile(profile);
    const sshHost = draft.sshHost.trim() || profile.sshHost;
    if (sshHost === undefined || sshHost === '') {
      setError('Add an SSH host first to sign into remote CLIs.');
      return;
    }
    setError(null);
    const portNum = draft.sshPort.trim() ? Number(draft.sshPort.trim()) : profile.sshPort;
    const keyPath = draft.sshKeyPath.trim() || profile.sshKeyPath;
    try {
      const session = await window.conductor.remoteConductor.cliAuthStart({
        sshHost,
        ...(portNum !== undefined && Number.isInteger(portNum) ? { sshPort: portNum } : {}),
        ...(keyPath !== undefined && keyPath !== '' ? { sshKeyPath: keyPath } : {}),
        cli,
      });
      setAuthSession(session);
      setAuthInput('');
    } catch (err) {
      setError(clean(err));
    }
  }

  async function sendCliAuthInput(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (authSession === null || authSession.state !== 'running') return;
    try {
      setAuthSession(await window.conductor.remoteConductor.cliAuthSend(authSession.id, authInput));
      setAuthInput('');
    } catch (err) {
      setError(clean(err));
    }
  }

  async function cancelCliAuth(): Promise<void> {
    if (authSession === null) return;
    try {
      setAuthSession(await window.conductor.remoteConductor.cliAuthCancel(authSession.id));
    } catch (err) {
      setError(clean(err));
    }
  }

  async function linkSharedMemory(profile: RemoteConductorProfile): Promise<void> {
    setLinkingMemId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const res = await window.conductor.remoteConductor.linkSharedMemory(profile.id);
      if (res.ok) {
        setSavedNotice(`Shared memory linked! Both Local and ${profile.name} now share live Mem0 memory (${res.url}).`);
      } else {
        setError(res.detail ?? `Could not reach Mem0 on ${profile.name}. Click Update on this host to start Mem0 + Qdrant first.`);
      }
    } catch (err) {
      setError(clean(err));
    } finally {
      setLinkingMemId(null);
    }
  }

  async function syncLocalMcp(profile: RemoteConductorProfile): Promise<void> {
    setSyncingMcpId(profile.id);
    setError(null);
    setSavedNotice(null);
    try {
      const res = await window.conductor.remoteConductor.syncMcp(profile.id);
      if (res.totalLocal === 0) {
        setSavedNotice('No portable MCP servers found in your local CLIs.');
      } else if (res.failed.length > 0) {
        setSavedNotice(`Synced ${res.synced.length}/${res.totalLocal} MCP servers to ${profile.name}. Failed: ${res.failed.map((f) => `${f.name} (${f.error})`).join(', ')}`);
      } else {
        setSavedNotice(`Synced ${res.synced.length} MCP server${res.synced.length === 1 ? '' : 's'} (${res.synced.join(', ')}) to ${profile.name}.`);
      }
    } catch (err) {
      setError(clean(err));
    } finally {
      setSyncingMcpId(null);
    }
  }

  async function removeProfile(id: string): Promise<void> {
    setBusyId(id); setError(null);
    try {
      const wasActive = state?.active?.id === id;
      const next = await window.conductor.remoteConductor.remove(id);
      if (wasActive) { window.location.reload(); return; }
      setState(next);
      if (expandedId === id) setExpandedId(null);
    } catch (err) {
      setError(clean(err));
    } finally {
      setBusyId(null);
    }
  }

  const active = state?.active ?? null;
  const profiles = state?.profiles ?? [];

  return (
    <SettingsSection
      title="Remote hosts"
      action={
        <Button size="sm" variant="primary" onClick={openRemoteDialog}>
          <PlusIcon size={13} />Add / Deploy host
        </Button>
      }
    >
      {error !== null ? <Alert>{error}</Alert> : null}
      {savedNotice !== null ? <Alert tone="info">{savedNotice}</Alert> : null}

      {/* Current runtime summary card */}
      <SettingsGroup>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="relative flex size-2.5 shrink-0">
              {active !== null && active.connected ? (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
              ) : null}
              <span className={cn('relative inline-flex size-2.5 rounded-full', active !== null ? (active.connected ? 'bg-emerald-500' : 'bg-amber-500') : 'bg-muted-foreground/50')} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {active !== null ? `Running in Cloud · ${active.name}` : 'Running Locally on this machine'}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {active !== null
                  ? `${active.url}${active.platform !== undefined ? ` · ${active.platform}` : ''}`
                  : 'Connect or deploy a remote Linux VM or macOS host to run agents and sandboxes in the cloud.'}
              </p>
            </div>
          </div>
          {active !== null ? (
            <Button size="sm" variant="outline" disabled={busyId === 'disconnect'} onClick={() => { void disconnectActive(); }}>
              Switch to Local
            </Button>
          ) : null}
        </div>
      </SettingsGroup>

      {/* Configured remote hosts list with T3 Code-style smooth accordion cards */}
      {profiles.length === 0 ? (
        <SettingsGroup>
          <div className="p-4">
            <EmptyState
              icon={<ServerIcon size={20} />}
              title="No remote hosts added yet"
              description="Deploy headless Conductor + ngrok + agent CLIs onto any cloud VM or Mac in one click over SSH."
            >
              <Button size="sm" variant="primary" onClick={openRemoteDialog}><PlusIcon size={13} />One-Click SSH Setup</Button>
            </EmptyState>
          </div>
        </SettingsGroup>
      ) : (
        <div className="flex flex-col gap-2.5">
          {profiles.map((profile) => {
            const isCurrent = active?.id === profile.id;
            const isExpanded = expandedId === profile.id;
            const draft = drafts[profile.id] ?? draftFromProfile(profile);
            const isUpdatingThis = provision !== null && provision.state === 'running' && provision.sshHost === (draft.sshHost.trim() || profile.sshHost);
            const showProvisionLog = provision !== null && provision.sshHost === (draft.sshHost.trim() || profile.sshHost);

            return (
              <div
                key={profile.id}
                className={cn(
                  'overflow-hidden rounded-xl border transition-all duration-200 ease-out',
                  isCurrent
                    ? 'border-emerald-500/40 bg-emerald-500/[0.04] shadow-xs'
                    : 'border-border/60 bg-card/40 hover:border-border hover:bg-card/60',
                )}
              >
                {/* Clickable header row */}
                <div className="flex items-center gap-3 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => { toggleExpand(profile); }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                  >
                    <div className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg border transition-colors duration-200',
                      isCurrent ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'border-border/60 bg-background/60 text-muted-foreground',
                    )}>
                      {isUpdatingThis ? <Spinner size={14} /> : <ServerIcon size={14} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">{profile.name}</span>
                        {isCurrent ? (
                          <Badge tone={active.connected ? 'success' : 'neutral'}>{active.connected ? 'Cloud · Active' : 'Reconnecting'}</Badge>
                        ) : (
                          <Badge>Cloud · Saved</Badge>
                        )}
                        {profile.sshHost !== undefined ? (
                          <span className="rounded-md border border-border/50 bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            ssh: {profile.sshHost}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{profile.url}</p>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {profile.sshHost !== undefined ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={isUpdatingThis}
                        title="Push latest Conductor build & update CLIs over SSH"
                        onClick={() => { void redeployProfile(profile); }}
                      >
                        {isUpdatingThis ? <Spinner size={11} /> : <RotateIcon size={11} />}
                        {isUpdatingThis ? 'Updating…' : 'Update'}
                      </Button>
                    ) : null}
                    {!isCurrent ? (
                      <Button size="xs" variant="primary" disabled={busyId === profile.id} onClick={() => { void connectProfile(profile.id); }}>
                        Connect
                      </Button>
                    ) : null}
                    <button
                      type="button"
                      aria-label={isExpanded ? `Collapse ${profile.name}` : `Configure ${profile.name}`}
                      onClick={() => { toggleExpand(profile); }}
                      className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <ChevronDownIcon size={14} className={cn('transition-transform duration-200 ease-out', isExpanded && 'rotate-180')} />
                    </button>
                  </div>
                </div>

                {/* Smooth T3 Code-style CSS grid-rows accordion drawer */}
                <div className={cn(
                  'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
                  isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
                )}>
                  <div className="overflow-hidden">
                    <div className="flex flex-col gap-3 border-t border-border/50 bg-background/35 px-4 py-3.5">
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">Display label</label>
                          <input className={inputClassName} value={draft.name} onChange={(e) => { updateDraft(profile.id, { name: e.target.value }); }} />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">Public / ngrok URL</label>
                          <input className={`${inputClassName} font-mono text-xs`} value={draft.url} onChange={(e) => { updateDraft(profile.id, { url: e.target.value }); }} spellCheck={false} />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">SSH host</label>
                          <input className={`${inputClassName} font-mono text-xs`} value={draft.sshHost} onChange={(e) => { updateDraft(profile.id, { sshHost: e.target.value }); }} placeholder="user@host or ~/.ssh/config alias" spellCheck={false} />
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <div className="flex flex-col gap-1">
                            <label className="text-[11px] font-medium text-muted-foreground">SSH port</label>
                            <input className={`${inputClassName} font-mono text-xs`} value={draft.sshPort} onChange={(e) => { updateDraft(profile.id, { sshPort: e.target.value }); }} placeholder="22" />
                          </div>
                          <div className="col-span-2 flex flex-col gap-1">
                            <label className="text-[11px] font-medium text-muted-foreground">SSH key path</label>
                            <input className={`${inputClassName} font-mono text-xs`} value={draft.sshKeyPath} onChange={(e) => { updateDraft(profile.id, { sshKeyPath: e.target.value }); }} placeholder="~/.ssh/id_ed25519" spellCheck={false} />
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">Replace access token <span className="font-normal">(optional)</span></label>
                          <input type="password" className={`${inputClassName} font-mono text-xs`} value={draft.token} onChange={(e) => { updateDraft(profile.id, { token: e.target.value }); }} placeholder="Optional new CONDUCTOR_ACCESS_TOKEN" autoComplete="off" />
                        </div>
                        <div className="flex flex-col gap-1">
                          <label className="text-[11px] font-medium text-muted-foreground">ngrok authtoken <span className="font-normal">(optional on update)</span></label>
                          <input type="password" className={`${inputClassName} font-mono text-xs`} value={draft.ngrokAuthtoken} onChange={(e) => { updateDraft(profile.id, { ngrokAuthtoken: e.target.value }); }} placeholder="Leave blank to keep saved token" autoComplete="off" />
                        </div>
                      </div>

                      {/* Update & Redeploy options */}
                      <div className="flex flex-col gap-2 rounded-lg border border-border/50 bg-card/30 p-2.5">
                        <span className="text-[11px] font-medium text-muted-foreground">CLIs to ensure/update on redeploy</span>
                        <div className="flex flex-wrap gap-1.5">
                          {CLI_CHOICES.map((cli) => {
                            const on = draft.clis.includes(cli.id);
                            return (
                              <button
                                key={cli.id}
                                type="button"
                                onClick={() => { toggleDraftCli(profile.id, cli.id); }}
                                className={cn(
                                  'cursor-pointer rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                                  on ? 'border-primary/40 bg-primary/15 text-foreground' : 'border-border/50 bg-background/40 text-muted-foreground hover:text-foreground',
                                )}
                              >
                                {cli.label}
                              </button>
                            );
                          })}
                        </div>
                        <label className="flex cursor-pointer items-center gap-2 text-[11px] text-muted-foreground">
                          <input type="checkbox" checked={draft.pullSandbox} onChange={(e) => { updateDraft(profile.id, { pullSandbox: e.target.checked }); }} />
                          <span>Pull latest Agent Sandbox Docker image during update</span>
                        </label>
                      </div>

                      {showProvisionLog ? (
                        <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/80 p-2.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-foreground">{provision.step}</span>
                            <div className="flex items-center gap-1.5">
                              <Badge tone={provision.state === 'ready' ? 'success' : provision.state === 'error' ? 'destructive' : 'neutral'}>{provision.state}</Badge>
                              {isUpdatingThis ? (
                                <Button size="xs" variant="ghost" onClick={() => { void cancelProvision(); }}><StopIcon size={11} />Stop</Button>
                              ) : null}
                            </div>
                          </div>
                          <pre className="max-h-32 overflow-y-auto font-mono text-[11px] leading-relaxed text-muted-foreground">
                            {provision.logs.slice(-16).join('\n')}
                          </pre>
                        </div>
                      ) : null}

                      {/* Per-host CLI Sign-In & live auth status directly from Settings */}
                      <div className="flex flex-col gap-2 rounded-lg border border-border/50 bg-card/30 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-foreground">Agent CLIs on this host</span>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-muted-foreground">Opens in this machine’s browser via SSH</span>
                            {draft.sshHost.trim() || profile.sshHost ? (
                              <Button size="xs" variant="ghost" disabled={checkingCliId === profile.id} onClick={() => { void probeCliStatus(profile, draft); }}>
                                {checkingCliId === profile.id ? <Spinner size={10} /> : <RotateIcon size={10} />}
                                Check
                              </Button>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {CLI_CHOICES.map((cli) => {
                            const statusEntry = cliStatuses[profile.id]?.find((e) => e.cli === cli.id);
                            const justSignedIn = authSession?.state === 'completed' && authSession.cli === cli.id && authSession.sshHost === (draft.sshHost.trim() || profile.sshHost);
                            const signedIn = justSignedIn || statusEntry?.signedIn === true;
                            const missing = statusEntry !== undefined && !statusEntry.installed && !justSignedIn;
                            return (
                              <button
                                key={cli.id}
                                type="button"
                                disabled={!(draft.sshHost.trim() || profile.sshHost) || authSession?.state === 'running' || missing}
                                onClick={() => { void startCliAuth(profile, cli.id); }}
                                title={signedIn ? `${cli.label} is signed in — click to re-authenticate` : missing ? `${cli.label} is not installed on this host` : `Sign in to ${cli.label} on this host`}
                                className={cn(
                                  'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                                  signedIn
                                    ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
                                    : missing
                                      ? 'border-border/40 bg-background/30 text-muted-foreground'
                                      : 'border-border/60 bg-background/60 text-foreground hover:bg-accent',
                                )}
                              >
                                {signedIn ? <CheckIcon size={12} className="text-emerald-500" /> : null}
                                <span>{signedIn ? `${cli.label} · Signed in` : missing ? `${cli.label} (not installed)` : `Sign in · ${cli.label}`}</span>
                              </button>
                            );
                          })}
                        </div>
                        {authSession !== null && authSession.sshHost === (draft.sshHost.trim() || profile.sshHost) ? (
                          <div className={cn(
                            'flex flex-col gap-1.5 rounded-lg border p-2.5',
                            authSession.state === 'completed' ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'border-border/60 bg-background/80',
                          )}>
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="flex items-center gap-1.5 font-medium text-foreground">
                                {authSession.state === 'completed' ? <CheckIcon size={13} className="text-emerald-500" /> : null}
                                {authSession.state === 'completed' ? `${authSession.cli} signed in successfully` : `${authSession.cli} sign-in`}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <Badge tone={authSession.state === 'completed' ? 'success' : authSession.state === 'error' ? 'destructive' : 'neutral'}>{authSession.state}</Badge>
                                {authSession.state === 'running' ? <Button size="xs" variant="ghost" onClick={() => { void cancelCliAuth(); }}>Stop</Button> : null}
                              </div>
                            </div>
                            {authSession.deviceCode !== undefined ? (
                              <div className="flex items-center justify-between rounded-md border border-border/60 bg-card/50 px-2 py-1">
                                <span className="text-xs text-muted-foreground">Code: <strong className="font-mono text-foreground">{authSession.deviceCode}</strong></span>
                                <Button size="xs" variant="ghost" onClick={() => { void navigator.clipboard.writeText(authSession.deviceCode!); }}>Copy</Button>
                              </div>
                            ) : null}
                            {authSession.authUrl !== undefined ? (
                              <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1">
                                <a href={authSession.authUrl} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-[11px] text-emerald-600 underline dark:text-emerald-400">
                                  {authSession.authUrl}
                                </a>
                                <Button size="xs" variant="ghost" onClick={() => { void navigator.clipboard.writeText(authSession.authUrl!); }}>Copy URL</Button>
                              </div>
                            ) : null}
                            {authSession.forwardedPort !== undefined ? (
                              <p className="text-[11px] text-muted-foreground">SSH callback tunnel active on localhost:{authSession.forwardedPort}</p>
                            ) : null}
                            <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-card/40 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
                              {authSession.logs.slice(-18).join('\n')}
                            </pre>
                            {authSession.state === 'running' ? (
                              <form className="flex gap-1.5" onSubmit={(e) => { void sendCliAuthInput(e); }}>
                                <input className={`${inputClassName} flex-1 font-mono text-xs`} value={authInput} onChange={(e) => { setAuthInput(e.target.value); }} placeholder="Paste auth code or click Send to press Enter…" />
                                <Button size="xs" variant="primary" type="submit">Send</Button>
                              </form>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {/* Remote Credentials (Sleep-proof Send-Only Slack & Mail) */}
                      <div className="flex flex-col gap-2 rounded-lg border border-border/50 bg-card/30 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-medium text-foreground">Remote credentials</span>
                            <span className="text-[10px] text-muted-foreground">Stored on this Cloud host for sleep-proof Slack streaming</span>
                          </div>
                          <Button size="xs" variant="ghost" disabled={credsBusyId === profile.id} onClick={() => { void loadRemoteCreds(profile.id); }}>
                            {credsBusyId === profile.id ? <Spinner size={10} /> : <RotateIcon size={10} />}
                            Refresh
                          </Button>
                        </div>

                        {(() => {
                          const creds = remoteCreds[profile.id];
                          const slackCfg = creds?.slack;
                          const mailCfg = creds?.mail;
                          const busy = credsBusyId === profile.id;
                          return (
                            <div className="flex flex-col gap-2">
                              {/* Slack row */}
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/40 bg-background/50 px-2.5 py-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                                  <span className="font-medium text-foreground">Slack</span>
                                  {slackCfg?.configured ? (
                                    <Badge tone="success">
                                      {slackCfg.sendOnly ? 'Send-only' : 'Connected'}
                                      {slackCfg.channelId ? ` · ${slackCfg.channelId}` : ''}
                                    </Badge>
                                  ) : (
                                    <Badge>Not set</Badge>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {creds?.localSlackAvailable ? (
                                    <Button size="xs" variant="outline" disabled={busy} onClick={() => { void syncRemoteSlackLocal(profile); }}>
                                      Sync local (send-only)
                                    </Button>
                                  ) : null}
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => { setCredsFormHostId((cur) => (cur === `slack:${profile.id}` ? null : `slack:${profile.id}`)); }}
                                  >
                                    {slackCfg?.configured ? 'Replace' : 'Set token'}
                                  </Button>
                                  {slackCfg?.configured ? (
                                    <Button size="xs" variant="ghost" className="text-destructive-foreground" disabled={busy} onClick={() => { void clearRemoteSlack(profile); }}>
                                      Revoke
                                    </Button>
                                  ) : null}
                                </div>
                              </div>

                              {credsFormHostId === `slack:${profile.id}` ? (
                                <div className="grid grid-cols-1 gap-2 rounded-md border border-border/50 bg-background/70 p-2 sm:grid-cols-2">
                                  <input
                                    type="password"
                                    className={`${inputClassName} font-mono text-xs`}
                                    value={slackTokenDraft}
                                    onChange={(e) => { setSlackTokenDraft(e.target.value); }}
                                    placeholder="Slack Bot Token (xoxb-...)"
                                    autoComplete="off"
                                  />
                                  <div className="flex gap-1.5">
                                    <input
                                      className={`${inputClassName} flex-1 font-mono text-xs`}
                                      value={slackChannelDraft}
                                      onChange={(e) => { setSlackChannelDraft(e.target.value); }}
                                      placeholder="Channel ID (C0123456789)"
                                      spellCheck={false}
                                    />
                                    <Button size="xs" variant="primary" disabled={busy || !slackTokenDraft.trim() || !slackChannelDraft.trim()} onClick={() => { void saveRemoteSlackManual(profile); }}>
                                      Save
                                    </Button>
                                  </div>
                                </div>
                              ) : null}

                              {/* AgentMail row */}
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/40 bg-background/50 px-2.5 py-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                                  <span className="font-medium text-foreground">AgentMail</span>
                                  {mailCfg?.configured ? (
                                    <Badge tone="success">{mailCfg.inbox ?? mailCfg.owner ?? 'Connected'}</Badge>
                                  ) : (
                                    <Badge>Not set</Badge>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => { setCredsFormHostId((cur) => (cur === `mail:${profile.id}` ? null : `mail:${profile.id}`)); }}
                                  >
                                    {mailCfg?.configured ? 'Replace' : 'Set key'}
                                  </Button>
                                  {mailCfg?.configured ? (
                                    <Button size="xs" variant="ghost" className="text-destructive-foreground" disabled={busy} onClick={() => { void clearRemoteMail(profile); }}>
                                      Revoke
                                    </Button>
                                  ) : null}
                                </div>
                              </div>

                              {credsFormHostId === `mail:${profile.id}` ? (
                                <div className="grid grid-cols-1 gap-2 rounded-md border border-border/50 bg-background/70 p-2 sm:grid-cols-2">
                                  <input
                                    type="password"
                                    className={`${inputClassName} font-mono text-xs`}
                                    value={mailKeyDraft}
                                    onChange={(e) => { setMailKeyDraft(e.target.value); }}
                                    placeholder="AgentMail API key"
                                    autoComplete="off"
                                  />
                                  <div className="flex gap-1.5">
                                    <input
                                      className={`${inputClassName} flex-1 font-mono text-xs`}
                                      value={mailOwnerDraft}
                                      onChange={(e) => { setMailOwnerDraft(e.target.value); }}
                                      placeholder="Owner email"
                                      spellCheck={false}
                                    />
                                    <Button size="xs" variant="primary" disabled={busy || !mailKeyDraft.trim() || !mailOwnerDraft.trim()} onClick={() => { void saveRemoteMail(profile); }}>
                                      Save
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex items-center gap-1.5">
                          <Button size="xs" variant="outline" disabled={linkingMemId === profile.id} onClick={() => { void linkSharedMemory(profile); }}>
                            {linkingMemId === profile.id ? <Spinner size={11} /> : null}
                            Link Shared Memory
                          </Button>
                          <Button size="xs" variant="outline" disabled={syncingMcpId === profile.id} onClick={() => { void syncLocalMcp(profile); }}>
                            {syncingMcpId === profile.id ? <Spinner size={11} /> : <RotateIcon size={11} />}
                            Sync local MCPs
                          </Button>
                          <Button size="xs" variant="ghost" className="text-destructive-foreground" disabled={busyId === profile.id} onClick={() => { void removeProfile(profile.id); }}>
                            <TrashIcon size={12} />Remove
                          </Button>
                        </div>
                        <div className="flex items-center gap-2">
                          {isUpdatingThis ? (
                            <Button size="xs" variant="outline" onClick={() => { void cancelProvision(); }}>
                              <StopIcon size={11} />Stop
                            </Button>
                          ) : (
                            <Button size="xs" variant="outline" disabled={!(draft.sshHost.trim() || profile.sshHost)} onClick={() => { void redeployProfile(profile); }}>
                              <RotateIcon size={11} />Update & Redeploy
                            </Button>
                          )}
                          <Button size="xs" variant="primary" disabled={busyId === profile.id} onClick={() => { void saveProfile(profile); }}>
                            Save changes
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </SettingsSection>
  );
}
