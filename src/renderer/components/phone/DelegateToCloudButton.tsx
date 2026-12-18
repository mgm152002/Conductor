import { useEffect, useRef, useState } from 'react';
import { useHostContextStore } from '../../stores/host-context-store';
import { cn } from '../../lib/cn';
import { CheckIcon, ChevronDownIcon, ServerIcon, Spinner } from '../ui/icons';

// Per-entity Cloud delegation toggle for Work/Projects, Sandbox Agents,
// Spaces/Chats, Flows, and Workflows. Stays 100% inside the Local Conductor
// app — never switches the UI to Cloud mode — while routing execution (with
// synced files, Docker volumes, memories, and thread history) to the chosen
// Cloud host and streaming results straight back into the local UI.

export type DelegateTarget =
  | { kind: 'project'; workspaceId: string; projectName: string; threadId?: string }
  | { kind: 'agent'; sandboxAgentId: string; agentName: string }
  | { kind: 'chat'; threadId?: string; spaceId?: string; chatTitle?: string }
  | { kind: 'flow'; flowId: string; flowName: string }
  | { kind: 'workflow'; workflowId: string; workflowName: string };

function entityKey(target: DelegateTarget): string | null {
  switch (target.kind) {
    case 'project':
      return target.threadId !== undefined ? `thread:${target.threadId}` : 'work:new';
    case 'agent': return `agent:${target.sandboxAgentId}`;
    case 'chat':
      return target.threadId !== undefined ? `chat:${target.threadId}` : 'chat:new';
    case 'flow': return `flow:${target.flowId}`;
    case 'workflow': return `workflow:${target.workflowId}`;
  }
}

export function DelegateToCloudButton({ target, align = 'right' }: { target: DelegateTarget; align?: 'left' | 'right' }): React.JSX.Element | null {
  const activeRemote = useHostContextStore((s) => s.active);
  const profiles = useHostContextStore((s) => s.profiles);
  const delegations = useHostContextStore((s) => s.delegations);
  const refreshHostContext = useHostContextStore((s) => s.refresh);
  const setDelegation = useHostContextStore((s) => s.setDelegation);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const key = entityKey(target);

  useEffect(() => {
    if (activeRemote !== null) return;
    void refreshHostContext();
  }, [activeRemote, open, key, refreshHostContext]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent): void => {
      if (containerRef.current !== null && !containerRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  if (activeRemote !== null || profiles.length === 0 || key === null) return null;

  const assignedHostId = delegations[key];
  const assignedHost = assignedHostId !== undefined ? profiles.find((p) => p.id === assignedHostId) : undefined;

  async function pick(hostId: string | null): Promise<void> {
    if (key === null) return;
    setBusy(true);
    setNotice(null);
    try {
      await setDelegation(key, hostId);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function pullBack(): Promise<void> {
    if (target.kind !== 'project' || assignedHost === undefined) return;
    setBusy(true);
    setNotice(null);
    try {
      await window.conductor.remoteConductor.pullProject({ hostId: assignedHost.id, workspaceId: target.workspaceId });
      setNotice('Pulled files back');
    } catch {
      setNotice('Pull failed');
    } finally {
      setBusy(false);
    }
  }

  const scopeLabel = target.kind === 'project' ? 'Thread runs on'
    : target.kind === 'agent' ? 'Agent runs on'
      : target.kind === 'flow' ? 'Flow runs on'
        : target.kind === 'workflow' ? 'Workflow runs on'
          : 'Chat runs on';

  return (
    <div ref={containerRef} className="relative shrink-0 [-webkit-app-region:no-drag]">
      <button
        type="button"
        onClick={() => { setOpen((v) => !v); setNotice(null); }}
        title={assignedHost !== undefined ? `${scopeLabel} Cloud · ${assignedHost.name} (stays in Local UI)` : `Delegate ${target.kind} execution to a Cloud host`}
        className={cn(
          'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
          assignedHost !== undefined
            ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
            : 'border-border/60 bg-card/40 text-muted-foreground hover:border-border hover:text-foreground',
        )}
      >
        {busy ? <Spinner size={10} /> : <ServerIcon size={11} />}
        <span className="max-w-[140px] truncate">
          {assignedHost !== undefined ? `Delegated · ${assignedHost.name}` : 'Delegate'}
        </span>
        <ChevronDownIcon size={10} className={cn('transition-transform duration-150', open && 'rotate-180')} />
      </button>

      {open ? (
        <div
          role="menu"
          className={cn(
            'animate-pop-in absolute top-7 z-50 w-60 max-w-[calc(100vw-16px)] rounded-xl border border-border bg-surface-raised p-1.5 text-left shadow-pop',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          <p className="px-2 py-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{scopeLabel}</p>
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={() => { void pick(null); }}
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
          >
            <div className="min-w-0">
              <p className="font-medium">Local</p>
              <p className="text-[10px] text-muted-foreground">Run on this machine</p>
            </div>
            {assignedHost === undefined ? <CheckIcon size={13} className="shrink-0 text-emerald-500" /> : null}
          </button>

          {profiles.map((profile) => {
            const selected = assignedHost?.id === profile.id;
            return (
              <button
                key={profile.id}
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => { void pick(profile.id); }}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">Cloud · {profile.name}</p>
                  <p className="truncate font-mono text-[10px] text-muted-foreground">{profile.sshHost ?? profile.url}</p>
                </div>
                {selected ? <CheckIcon size={13} className="shrink-0 text-emerald-500" /> : null}
              </button>
            );
          })}

          {target.kind === 'project' && assignedHost !== undefined ? (
            <div className="mt-1 border-t border-border/50 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => { void pullBack(); }}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <span>Pull project files back</span>
                {notice !== null ? <span className="text-[10px] text-emerald-500">{notice}</span> : null}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
