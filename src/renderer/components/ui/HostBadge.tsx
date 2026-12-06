import { useHostContextStore } from '../../stores/host-context-store';
import { ServerIcon, Spinner } from './icons';

/**
 * Compact clickable pill indicating whether the UI is currently controlling
 * the Local machine or a Cloud / Remote Conductor host. Clicking opens the
 * Remote Conductor switcher dialog.
 */
export function HostBadge({ compact = false }: { compact?: boolean }): React.JSX.Element {
  const active = useHostContextStore((s) => s.active);
  const provision = useHostContextStore((s) => s.provision);
  const openDialog = useHostContextStore((s) => s.openDialog);

  if (provision !== null && provision.state === 'running') {
    return (
      <button
        type="button"
        onClick={openDialog}
        title={`Deploying to ${provision.sshHost}: ${provision.step} — click to view progress`}
        className="inline-flex max-w-[180px] shrink-0 items-center gap-1.5 rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-700 transition-colors hover:bg-sky-500/20 dark:text-sky-300 [-webkit-app-region:no-drag]"
      >
        <Spinner size={10} />
        <span className="truncate">{compact ? 'Deploying' : `Deploying…`}</span>
      </button>
    );
  }

  if (active !== null) {
    const ok = active.connected;
    return (
      <button
        type="button"
        onClick={openDialog}
        title={`Running in Cloud: ${active.name} (${active.url}) — click to switch`}
        className={`inline-flex max-w-[180px] shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors [-webkit-app-region:no-drag] ${
          ok
            ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
            : 'border-amber-500/35 bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
        }`}
      >
        <span className={`size-1.5 shrink-0 rounded-full ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />
        <ServerIcon size={11} className="shrink-0" />
        <span className="truncate">{compact ? 'Cloud' : `Cloud · ${active.name}`}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={openDialog}
      title="Running Locally on this machine — click to connect a Cloud VM or remote Mac"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-card/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground [-webkit-app-region:no-drag]"
    >
      <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
      <span>Local</span>
    </button>
  );
}
