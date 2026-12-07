import { useCallback, useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { RemoteCliId, RemoteConductorState } from '@shared/remote-conductor';
import { useHostContextStore } from '../../stores/host-context-store';
import { Alert, Badge, Button, Dialog, inputClassName } from '../ui/primitives';
import { ServerIcon, Spinner, StopIcon, TrashIcon } from '../ui/icons';

// Remote Conductor dialog:
//   - One-Click SSH Setup: provision any cloud Linux VM or remote Mac over SSH
//     (persists form fields, CLI selections, and live deploy progress across close).
//   - URL / Saved: connect via ngrok pairing link or access token.
// Per-host CLI sign-in, configuration, and 1-click updates live in Settings → Remote hosts.

const clean = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err));

const CLI_OPTIONS: ReadonlyArray<{ id: RemoteCliId; label: string }> = [
  { id: 'codex', label: 'Codex CLI' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'kiro', label: 'Kiro CLI' },
];

type Tab = 'ssh' | 'connect';

export function RemoteConductorDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('ssh');
  const [state, setState] = useState<RemoteConductorState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Manual URL connect state
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [name, setName] = useState('');

  // Persisted SSH deploy form & job state
  const sshForm = useHostContextStore((s) => s.sshForm);
  const patchSshForm = useHostContextStore((s) => s.patchSshForm);
  const provision = useHostContextStore((s) => s.provision);
  const setProvision = useHostContextStore((s) => s.setProvision);
  const cancelProvision = useHostContextStore((s) => s.cancelProvision);

  const ids = {
    url: useId(), token: useId(), name: useId(),
    sshHost: useId(), sshPort: useId(), sshKey: useId(), sshLabel: useId(),
    ngrokTok: useId(), ngrokDom: useId(),
  };

  const refresh = useCallback(async () => {
    try {
      setState(await window.conductor.remoteConductor.status());
    } catch (err) { setError(clean(err)); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (provision?.state === 'ready') void refresh();
  }, [provision?.state, refresh]);

  function toggleCli(id: RemoteCliId): void {
    const next = sshForm.selectedClis.includes(id)
      ? sshForm.selectedClis.filter((item) => item !== id)
      : [...sshForm.selectedClis, id];
    patchSshForm({ selectedClis: next });
  }

  async function handleProvision(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!sshForm.sshHost.trim()) return;
    setError(null);
    const apiKeys: Record<string, string> = {};
    if (sshForm.openaiKey.trim()) apiKeys['OPENAI_API_KEY'] = sshForm.openaiKey.trim();
    if (sshForm.anthropicKey.trim()) apiKeys['ANTHROPIC_API_KEY'] = sshForm.anthropicKey.trim();
    if (sshForm.geminiKey.trim()) apiKeys['GEMINI_API_KEY'] = sshForm.geminiKey.trim();
    const portNum = sshForm.sshPort.trim() ? Number(sshForm.sshPort.trim()) : undefined;
    try {
      const started = await window.conductor.remoteConductor.provisionStart({
        sshHost: sshForm.sshHost.trim(),
        ...(portNum !== undefined && Number.isInteger(portNum) ? { sshPort: portNum } : {}),
        ...(sshForm.sshKeyPath.trim() ? { sshKeyPath: sshForm.sshKeyPath.trim() } : {}),
        ...(sshForm.sshLabel.trim() ? { name: sshForm.sshLabel.trim() } : {}),
        clis: sshForm.selectedClis,
        ...(sshForm.ngrokAuthtoken.trim() ? { ngrokAuthtoken: sshForm.ngrokAuthtoken.trim() } : {}),
        ...(sshForm.ngrokDomain.trim() ? { ngrokDomain: sshForm.ngrokDomain.trim() } : {}),
        ...(sshForm.pullSandbox ? { pullSandbox: true } : {}),
        ...(Object.keys(apiKeys).length > 0 ? { apiKeys } : {}),
      });
      setProvision(started);
    } catch (err) {
      setError(clean(err));
    }
  }

  async function handleConnect(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!url.trim()) return;
    setBusy(true); setError(null);
    try {
      await window.conductor.remoteConductor.connect({
        url: url.trim(),
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
      });
      window.location.reload();
    } catch (err) {
      setError(clean(err));
      setBusy(false);
    }
  }

  async function handleConnectSaved(id: string): Promise<void> {
    setBusy(true); setError(null);
    try {
      await window.conductor.remoteConductor.connectSaved(id);
      window.location.reload();
    } catch (err) {
      setError(clean(err));
      setBusy(false);
    }
  }

  async function handleDisconnect(): Promise<void> {
    setBusy(true); setError(null);
    try {
      await window.conductor.remoteConductor.disconnect();
      window.location.reload();
    } catch (err) {
      setError(clean(err));
      setBusy(false);
    }
  }

  async function handleRemove(id: string): Promise<void> {
    setBusy(true); setError(null);
    try {
      const wasActive = state?.active?.id === id;
      const next = await window.conductor.remoteConductor.remove(id);
      if (wasActive) { window.location.reload(); return; }
      setState(next);
    } catch (err) {
      setError(clean(err));
    } finally {
      setBusy(false);
    }
  }

  function openHostSettings(): void {
    onClose();
    navigate('/settings/remote-hosts');
  }

  const active = state?.active ?? null;
  const profiles = state?.profiles ?? [];
  const isDeploying = provision?.state === 'running';

  const tabClass = (t: Tab): string =>
    `flex-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${tab === t ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'}`;

  return (
    <Dialog open onClose={onClose} title="Remote Conductor" width="max-w-lg"
      footer={<>
        <Button size="md" variant="ghost" onClick={openHostSettings}>Manage in Settings</Button>
        {active !== null ? (
          <Button size="md" variant="ghost" disabled={busy} onClick={() => { void handleDisconnect(); }}>Switch to Local</Button>
        ) : null}
        <Button size="md" variant="ghost" onClick={onClose}>Close</Button>
      </>}>
      <div className="flex flex-col gap-3.5">
        {error !== null ? <Alert>{error}</Alert> : null}

        {active !== null ? (
          <div className="rounded-xl border border-border/60 bg-card/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ServerIcon size={14} className="shrink-0 text-emerald-500" />
                <span className="truncate text-sm font-medium text-foreground">{active.name}</span>
              </div>
              <Badge tone={active.connected ? 'success' : 'destructive'}>{active.connected ? 'Cloud · Connected' : 'Reconnecting'}</Badge>
            </div>
            <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{active.url}</p>
            {active.hostname !== undefined || active.platform !== undefined ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{[active.hostname, active.platform].filter(Boolean).join(' · ')}</p>
            ) : null}
            {active.error !== undefined ? <p className="mt-1 text-xs text-destructive-foreground">{active.error}</p> : null}
          </div>
        ) : null}

        <div className="flex gap-1 rounded-xl border border-border/50 bg-card/30 p-1">
          <button type="button" className={tabClass('ssh')} onClick={() => { setTab('ssh'); }}>One-Click SSH Setup</button>
          <button type="button" className={tabClass('connect')} onClick={() => { setTab('connect'); }}>URL / Saved ({profiles.length})</button>
        </div>

        {tab === 'ssh' ? (
          <div className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">
              Deploy headless Conductor + Docker + ngrok + selected agent CLIs onto any cloud Linux VM or remote Mac over SSH. Sign into CLIs per host in <strong>Settings → Remote hosts</strong>.
            </p>
            <form className="flex flex-col gap-2.5" onSubmit={(e) => { void handleProvision(e); }}>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 flex flex-col gap-1">
                  <label htmlFor={ids.sshHost} className="text-xs font-medium text-foreground">SSH host</label>
                  <input id={ids.sshHost} className={`${inputClassName} font-mono text-xs`} value={sshForm.sshHost} onChange={(e) => { patchSshForm({ sshHost: e.target.value }); }} placeholder="ubuntu@my-vm or ~/.ssh/config alias" spellCheck={false} />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={ids.sshLabel} className="text-xs font-medium text-foreground">Label</label>
                  <input id={ids.sshLabel} className={inputClassName} value={sshForm.sshLabel} onChange={(e) => { patchSshForm({ sshLabel: e.target.value }); }} placeholder="Cloud VM" />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={ids.ngrokTok} className="text-xs font-medium text-foreground">ngrok authtoken <span className="font-normal text-muted-foreground">(optional if already configured on host)</span></label>
                <input id={ids.ngrokTok} type="password" className={`${inputClassName} font-mono text-xs`} value={sshForm.ngrokAuthtoken} onChange={(e) => { patchSshForm({ ngrokAuthtoken: e.target.value }); }} placeholder="From dashboard.ngrok.com" autoComplete="off" />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">Agent CLIs to install</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {CLI_OPTIONS.map((cli) => (
                    <label key={cli.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/50 bg-card/30 px-2.5 py-1.5 text-xs">
                      <input type="checkbox" checked={sshForm.selectedClis.includes(cli.id)} onChange={() => { toggleCli(cli.id); }} />
                      <span className="min-w-0 truncate font-medium text-foreground">{cli.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/50 bg-card/30 px-2.5 py-1.5 text-xs">
                <input type="checkbox" checked={sshForm.pullSandbox} onChange={(e) => { patchSshForm({ pullSandbox: e.target.checked }); }} />
                <span className="text-foreground">Pre-pull Agent Sandbox Docker image <span className="text-muted-foreground">(~12 GB; Docker is always installed automatically)</span></span>
              </label>

              <button type="button" className="self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => { patchSshForm({ showAdvanced: !sshForm.showAdvanced }); }}>
                {sshForm.showAdvanced ? 'Hide advanced options' : 'Advanced (SSH port/key, ngrok domain, API keys)'}
              </button>

              {sshForm.showAdvanced ? (
                <div className="flex flex-col gap-2 rounded-xl border border-border/50 bg-card/20 p-2.5">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="flex flex-col gap-1">
                      <label htmlFor={ids.sshPort} className="text-[11px] font-medium text-muted-foreground">SSH Port</label>
                      <input id={ids.sshPort} className={`${inputClassName} font-mono text-xs`} value={sshForm.sshPort} onChange={(e) => { patchSshForm({ sshPort: e.target.value }); }} placeholder="22" />
                    </div>
                    <div className="col-span-2 flex flex-col gap-1">
                      <label htmlFor={ids.sshKey} className="text-[11px] font-medium text-muted-foreground">SSH Key Path</label>
                      <input id={ids.sshKey} className={`${inputClassName} font-mono text-xs`} value={sshForm.sshKeyPath} onChange={(e) => { patchSshForm({ sshKeyPath: e.target.value }); }} placeholder="~/.ssh/id_ed25519" spellCheck={false} />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor={ids.ngrokDom} className="text-[11px] font-medium text-muted-foreground">Static ngrok domain</label>
                    <input id={ids.ngrokDom} className={`${inputClassName} font-mono text-xs`} value={sshForm.ngrokDomain} onChange={(e) => { patchSshForm({ ngrokDomain: e.target.value }); }} placeholder="my-box.ngrok-free.app" spellCheck={false} />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input type="password" className={`${inputClassName} font-mono text-xs`} value={sshForm.openaiKey} onChange={(e) => { patchSshForm({ openaiKey: e.target.value }); }} placeholder="OPENAI_API_KEY" autoComplete="off" />
                    <input type="password" className={`${inputClassName} font-mono text-xs`} value={sshForm.anthropicKey} onChange={(e) => { patchSshForm({ anthropicKey: e.target.value }); }} placeholder="ANTHROPIC_API_KEY" autoComplete="off" />
                    <input type="password" className={`${inputClassName} font-mono text-xs`} value={sshForm.geminiKey} onChange={(e) => { patchSshForm({ geminiKey: e.target.value }); }} placeholder="GEMINI_API_KEY" autoComplete="off" />
                  </div>
                </div>
              ) : null}

              <div className="flex items-center gap-2">
                <Button size="md" variant="primary" type="submit" className="flex-1" disabled={!sshForm.sshHost.trim() || isDeploying}>
                  {isDeploying ? <Spinner size={13} /> : null}
                  {isDeploying ? provision.step : 'Deploy & Connect over SSH'}
                </Button>
                {isDeploying ? (
                  <Button size="md" variant="outline" type="button" onClick={() => { void cancelProvision(); }}>
                    <StopIcon size={12} />Stop
                  </Button>
                ) : null}
              </div>
            </form>

            {provision !== null ? (
              <div className="flex flex-col gap-2 rounded-xl border border-border/60 bg-card/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">{provision.step}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge tone={provision.state === 'ready' ? 'success' : provision.state === 'error' ? 'destructive' : 'neutral'}>{provision.state}</Badge>
                    {isDeploying ? (
                      <Button size="xs" variant="ghost" onClick={() => { void cancelProvision(); }}>Stop</Button>
                    ) : null}
                  </div>
                </div>
                {provision.publicUrl !== undefined ? (
                  <p className="truncate font-mono text-xs text-emerald-600 dark:text-emerald-400">Web UI: {provision.publicUrl}</p>
                ) : null}
                <pre className="max-h-36 overflow-y-auto rounded-lg bg-background/70 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
                  {provision.logs.slice(-20).join('\n')}
                </pre>
                {provision.state === 'ready' ? (
                  <div className="flex gap-2">
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => {
                      const match = profiles.find((p) => p.sshHost === provision.sshHost || p.url === provision.publicUrl);
                      if (match !== undefined) { void handleConnectSaved(match.id); }
                      else { window.location.reload(); }
                    }}>Open Remote Host</Button>
                    <Button size="sm" variant="outline" onClick={openHostSettings}>Sign in to CLIs (Settings)</Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === 'connect' ? (
          <div className="flex flex-col gap-3.5">
            <form className="flex flex-col gap-2.5" onSubmit={(e) => { void handleConnect(e); }}>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.url} className="text-xs font-medium text-foreground">Pairing link or Host URL</label>
                <input id={ids.url} className={`${inputClassName} font-mono text-xs`} value={url} onChange={(e) => { setUrl(e.target.value); }} placeholder="https://xxxx.ngrok-free.app/#pair=..." spellCheck={false} />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.token} className="text-xs font-medium text-foreground">Access token <span className="font-normal text-muted-foreground">(optional if using pairing link)</span></label>
                <input id={ids.token} type="password" className={`${inputClassName} font-mono text-xs`} value={token} onChange={(e) => { setToken(e.target.value); }} placeholder="CONDUCTOR_ACCESS_TOKEN" autoComplete="off" />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.name} className="text-xs font-medium text-foreground">Label <span className="font-normal text-muted-foreground">(optional)</span></label>
                <input id={ids.name} className={inputClassName} value={name} onChange={(e) => { setName(e.target.value); }} placeholder="GPU server" />
              </div>
              <Button size="md" variant="primary" type="submit" disabled={busy || !url.trim()}>
                {busy ? <Spinner size={13} /> : null}Connect to remote host
              </Button>
            </form>

            {profiles.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs font-medium text-muted-foreground">Saved remote hosts</p>
                <ul className="flex flex-col gap-1.5">
                  {profiles.map((profile) => {
                    const isCurrent = active?.id === profile.id;
                    return (
                      <li key={profile.id} className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-card/30 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-foreground">{profile.name}</p>
                          <p className="truncate font-mono text-[11px] text-muted-foreground">{profile.url}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {isCurrent ? (
                            <Badge tone="success">Active</Badge>
                          ) : (
                            <Button size="xs" variant="outline" disabled={busy} onClick={() => { void handleConnectSaved(profile.id); }}>Connect</Button>
                          )}
                          <Button size="icon-sm" variant="ghost" aria-label={`Remove ${profile.name}`} disabled={busy} onClick={() => { void handleRemove(profile.id); }}><TrashIcon size={12} /></Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
