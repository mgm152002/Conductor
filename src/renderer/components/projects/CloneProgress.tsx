import { useEffect, useRef, useState } from 'react';
import type { CloneJob } from '@shared/desk';
import { useHostContextStore } from '../../stores/host-context-store';
import { useWorkspaceStore } from '../../stores';
import { useThreadNavigation } from '../../hooks/useThreadNavigation';
import { Button } from '../ui/primitives';

const PHASE: Record<CloneJob['phase'], string> = {
  starting: 'Starting', counting: 'Counting objects', compressing: 'Compressing objects',
  receiving: 'Receiving objects', resolving: 'Resolving deltas', checkout: 'Checking out files',
};

/**
 * Background clones started from Add Project. Each runs in the main process
 * and reports over `desk.clone`; this toast keeps showing progress after the
 * dialog closes, registers the finished project in the sidebar (and indexes
 * it when asked) and lets a running clone be cancelled.
 */
export function CloneProgress(): React.JSX.Element | null {
  const local = useHostContextStore((s) => s.active === null);
  const { newThread } = useThreadNavigation();
  const [jobs, setJobs] = useState<CloneJob[]>([]);
  const finished = useRef(new Set<string>());

  useEffect(() => {
    if (!local) return;
    let alive = true;
    const upsert = (job: CloneJob): void => {
      setJobs((list) => [...list.filter((j) => j.id !== job.id), job].sort((a, b) => a.startedAt.localeCompare(b.startedAt)));
      if (job.state !== 'done' || !job.workspaceId || finished.current.has(job.id)) return;
      finished.current.add(job.id);
      const workspaceId = job.workspaceId;
      void window.conductor.workspace.list().then((all) => {
        const workspace = all.find((w) => w.id === workspaceId);
        if (workspace) useWorkspaceStore.getState().upsert(workspace);
      }).catch(() => undefined);
      // The project exists either way; indexing can be retried from Connections.
      if (job.index) void window.conductor.connectors.createFolder({ name: job.name, rootPath: job.target, workspaceId }).catch(() => undefined);
    };
    void window.conductor.desk.clone({ op: 'list' }).then((list) => { if (alive) list.forEach(upsert); }).catch(() => undefined);
    const off = window.conductor.on('desk.clone', (payload) => { if (alive) upsert(payload as CloneJob); });
    return () => { alive = false; off(); };
  }, [local]);

  const dismiss = (id: string): void => {
    setJobs((list) => list.filter((j) => j.id !== id));
    void window.conductor.desk.clone({ op: 'dismiss', id }).catch(() => undefined);
  };
  if (jobs.length === 0) return null;
  return <div className="fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2" aria-live="polite">
    {jobs.map((job) => <div key={job.id} role="status" className="rounded-lg border border-border bg-surface-raised p-3 text-xs shadow-lg">
      <div className="flex items-center gap-2">
        <strong className="min-w-0 flex-1 truncate" title={job.url}>Cloning {job.name}</strong>
        <span className="text-muted-foreground">{job.state === 'running' ? `${job.percent}%` : job.state === 'done' ? 'Done' : job.state === 'cancelled' ? 'Cancelled' : 'Failed'}</span>
      </div>
      {job.state === 'running' && <>
        <div className="mt-2 h-1.5 overflow-hidden rounded bg-accent" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.percent} aria-label={`Clone progress for ${job.name}`}>
          <div className="h-full bg-primary transition-[width]" style={{ width: `${job.percent}%` }} />
        </div>
        <p className="mt-1 text-muted-foreground">{PHASE[job.phase]}{job.phase !== 'starting' ? ` · ${job.phasePercent}%` : ''}</p>
      </>}
      {job.state === 'failed' && <p className="mt-1 break-words text-destructive-foreground">{job.error ?? 'git clone failed'}</p>}
      {job.state === 'cancelled' && <p className="mt-1 text-muted-foreground">The partial folder was removed.</p>}
      <div className="mt-2 flex justify-end gap-2">
        {job.state === 'running'
          ? <Button size="sm" variant="ghost" onClick={() => { void window.conductor.desk.clone({ op: 'cancel', id: job.id }).catch(() => undefined); }}>Cancel</Button>
          : <Button size="sm" variant="ghost" onClick={() => { dismiss(job.id); }}>Dismiss</Button>}
        {job.state === 'done' && job.workspaceId && <Button size="sm" variant="primary" onClick={() => { const id = job.workspaceId!; dismiss(job.id); void newThread(id); }}>Open project</Button>}
      </div>
    </div>)}
  </div>;
}
