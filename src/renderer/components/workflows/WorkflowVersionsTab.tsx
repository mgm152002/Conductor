import type { DagWorkflow } from '@shared/domain';
import { cn } from '../../lib/cn';
import { Alert, Badge, Button, EmptyState } from '../ui/primitives';
import { HistoryIcon, PencilIcon, PlayIcon } from '../ui/icons';
import { summarizeTriggers } from './workflow-draft';

interface WorkflowVersionsTabProps {
  selected: DagWorkflow | null;
  versions: DagWorkflow[];
  busy: boolean;
  onSelectVersion: (workflow: DagWorkflow) => void;
  onEditSteps: () => void;
  onGoToRun: () => void;
}

export function WorkflowVersionsTab({
  selected,
  versions,
  busy,
  onSelectVersion,
  onEditSteps,
  onGoToRun,
}: WorkflowVersionsTabProps): React.JSX.Element {
  if (!selected) {
    return (
      <EmptyState
        icon={<HistoryIcon size={18} />}
        title="No saved versions yet"
        description="Save this workflow once to create v1. Every subsequent save retains all earlier versions."
      >
        <Button variant="primary" size="sm" onClick={onEditSteps}>
          Continue editing
        </Button>
      </EmptyState>
    );
  }

  const ordered = [...versions].sort((a, b) => b.version - a.version);
  const latestVersion = ordered[0]?.version ?? selected.version;
  const viewingOlder = selected.version !== latestVersion;

  return (
    <div className="space-y-5">
      {viewingOlder ? (
        <Alert tone="warning">
          Viewing v{selected.version} (latest is v{latestVersion}). Saving from this version creates v{latestVersion + 1} without overwriting prior versions.
        </Alert>
      ) : null}

      <section className="space-y-2.5" aria-label="Saved versions">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">Version history</h3>
            <p className="text-2xs text-muted-foreground">Select any version to inspect its steps, edit from it, or run it.</p>
          </div>
          <span className="text-2xs text-muted-foreground tabular-nums">
            {ordered.length} {ordered.length === 1 ? 'version' : 'versions'}
          </span>
        </div>

        <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-background/40" aria-label="Workflow versions">
          {ordered.map((version) => {
            const isViewing = version.version === selected.version;
            const isLatest = version.version === latestVersion;
            return (
              <li key={`${version.workflowId}-v${version.version}`}>
                <button
                  type="button"
                  aria-pressed={isViewing}
                  disabled={busy}
                  onClick={() => onSelectVersion(version)}
                  className={cn(
                    'flex w-full cursor-pointer flex-wrap items-center gap-2 px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50',
                    isViewing ? 'bg-accent text-foreground' : 'hover:bg-accent/50',
                  )}
                >
                  <span className="text-xs font-semibold text-foreground tabular-nums">v{version.version}</span>
                  {isLatest ? <Badge tone="success">Latest</Badge> : null}
                  {isViewing ? <Badge tone="primary">Viewing</Badge> : null}
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    {version.steps.length} {version.steps.length === 1 ? 'step' : 'steps'}
                  </span>
                  <span className="text-2xs text-muted-foreground" aria-hidden="true">·</span>
                  <span className="text-2xs text-muted-foreground">{summarizeTriggers(version.triggers)}</span>
                  <span className="ml-auto text-2xs text-muted-foreground tabular-nums">
                    {new Date(version.createdAt).toLocaleString()}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Summary of currently loaded version */}
      <section aria-label={`Version ${selected.version} summary`} className="space-y-3 rounded-xl border border-border bg-background/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">Snapshot · v{selected.version}</h3>
            <p className="text-2xs text-muted-foreground">
              Created {new Date(selected.createdAt).toLocaleString()} · Recovery: {selected.errorRecovery.kind}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="xs" onClick={onEditSteps}>
              <PencilIcon size={12} />
              Edit in Steps
            </Button>
            <Button variant="primary" size="xs" onClick={onGoToRun}>
              <PlayIcon size={12} />
              Run v{selected.version}
            </Button>
          </div>
        </div>

        <ol className="divide-y divide-border/50 rounded-lg border border-border/60 bg-card/60">
          {selected.steps.map((step, index) => (
            <li key={`${step.id}-${index}`} className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 px-3 py-2 text-xs">
              <span className="text-2xs font-medium text-muted-foreground tabular-nums">{index + 1}.</span>
              <code className="font-mono text-2xs font-medium text-foreground">{step.id}</code>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{step.description}</span>
              <code className="shrink-0 font-mono text-3xs text-muted-foreground">{step.requiredCapability}</code>
              {step.dependsOn.length > 0 ? (
                <span className="shrink-0 font-mono text-3xs text-muted-foreground">← {step.dependsOn.join(', ')}</span>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
