import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { DagWorkflow, Workspace, WorkflowTestReport } from '@shared/domain';
import type { WorkflowHistoryRun, WorkflowHistoryStep } from '@shared/automation-contract';
import { cn } from '../../lib/cn';
import { DelegateToCloudButton } from '../phone/DelegateToCloudButton';
import { MenuSelect } from '../ui/MenuSelect';
import { Alert, Badge, Button, EmptyState } from '../ui/primitives';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  HistoryIcon,
  ListChecksIcon,
  PauseIcon,
  PlayIcon,
  RotateIcon,
} from '../ui/icons';

interface WorkflowRunHistoryTabProps {
  selected: DagWorkflow | null;
  dirty: boolean;
  workspaces: Workspace[];
  workspaceId: string;
  workspaceError: string | null;
  busy: boolean;
  testReport: WorkflowTestReport | null;
  history: WorkflowHistoryRun[];
  onWorkspaceChange: (workspaceId: string) => void;
  onRun: () => void;
  onValidate: () => void;
  onPauseRun?: (taskId: string) => void;
  onResumeRun?: (taskId: string) => void;
  onRefreshHistory: () => void;
  onGoToSteps: () => void;
}

const RUN_STATUS_META: Record<WorkflowHistoryRun['status'], { label: string; dot: string; tone: 'success' | 'destructive' | 'info' | 'warning' | 'neutral' }> = {
  completed: { label: 'Completed', dot: 'bg-success', tone: 'success' },
  failed: { label: 'Failed', dot: 'bg-destructive', tone: 'destructive' },
  aborted: { label: 'Aborted', dot: 'bg-destructive', tone: 'destructive' },
  running: { label: 'Running', dot: 'bg-info animate-status-pulse', tone: 'info' },
  paused: { label: 'Paused', dot: 'bg-warning', tone: 'warning' },
  waiting_for_approval: { label: 'Approval needed', dot: 'bg-warning', tone: 'warning' },
  blocked: { label: 'Blocked', dot: 'bg-warning', tone: 'warning' },
};

const STEP_OUTCOME_TONE: Record<WorkflowHistoryStep['outcome'], 'success' | 'destructive' | 'info' | 'warning' | 'neutral'> = {
  succeeded: 'success',
  failed: 'destructive',
  running: 'info',
  pending: 'neutral',
  skipped: 'neutral',
  cancelled: 'warning',
};

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatDuration(startIso: string | null, endIso: string | null): string {
  if (!startIso || !endIso) return '—';
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (Number.isNaN(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function WorkflowRunHistoryTab({
  selected,
  dirty,
  workspaces,
  workspaceId,
  workspaceError,
  busy,
  testReport,
  history,
  onWorkspaceChange,
  onRun,
  onValidate,
  onPauseRun,
  onResumeRun,
  onRefreshHistory,
  onGoToSteps,
}: WorkflowRunHistoryTabProps): React.JSX.Element {
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});

  if (!selected) {
    return (
      <EmptyState
        icon={<PlayIcon size={18} />}
        title="Save this workflow before running"
        description="Running and validating operate on a saved workflow version. Save your draft to create v1."
      >
        <Button variant="primary" size="sm" onClick={onGoToSteps}>
          Return to steps
        </Button>
      </EmptyState>
    );
  }

  const passedCount = testReport ? testReport.results.filter((item) => item.outcome === 'pass').length : 0;
  const failedCount = testReport ? testReport.results.length - passedCount : 0;

  return (
    <div className="space-y-6">
      {/* Run & Validate controls */}
      <section aria-label="Run saved workflow" className="space-y-3 rounded-xl border border-border bg-background/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">Run saved version v{selected.version}</h3>
            <p className="mt-0.5 text-2xs text-muted-foreground">
              Dependency steps execute in order; branches, loops, and retries are saved but not executed yet.
            </p>
          </div>
          <DelegateToCloudButton
            align="right"
            target={{ kind: 'workflow', workflowId: selected.workflowId, workflowName: selected.name }}
          />
        </div>

        {dirty ? (
          <Alert tone="warning">
            You have unsaved edits in the editor. Running executes saved v{selected.version}; save a new version first to include your changes.
          </Alert>
        ) : null}

        {workspaceError ? <Alert tone="destructive">{workspaceError}</Alert> : null}

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
          <label className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-2xs font-medium text-muted-foreground">Project</span>
            <MenuSelect
              variant="box"
              className="justify-between"
              label="Project"
              disabled={busy}
              value={workspaceId}
              onChange={onWorkspaceChange}
              options={workspaces.length === 0
                ? [{ value: '', label: 'Create a project first', disabled: true }]
                : workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))}
            />
          </label>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button variant="outline" size="md" disabled={busy || !workspaceId} onClick={onValidate}>
              <ListChecksIcon size={14} />
              Validate
            </Button>
            <Button variant="primary" size="md" disabled={busy || !workspaceId} onClick={onRun}>
              <PlayIcon size={13} />
              Run v{selected.version}
            </Button>
          </div>
        </div>
      </section>

      {/* Validation report */}
      {testReport ? (
        <section role="status" aria-label="Configuration validation report" className="overflow-hidden rounded-xl border border-border bg-background/40">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/75 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-foreground">Configuration validation</h3>
              <Badge tone={failedCount === 0 ? 'success' : 'destructive'}>
                {failedCount === 0 ? <CheckIcon size={11} /> : null}
                {failedCount === 0 ? 'Passed' : `${failedCount} failed`}
              </Badge>
            </div>
            <span className="text-2xs text-muted-foreground tabular-nums">{testReport.durationMs} ms</span>
          </header>

          {testReport.results.length === 0 ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">No validation criteria reported.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-2xs text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Criterion</th>
                    <th className="px-4 py-2 font-medium">Detail</th>
                    <th className="px-4 py-2 text-right font-medium">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {testReport.results.map((result, index) => (
                    <tr key={`${result.criterionId}-${index}`}>
                      <td className="px-4 py-2 font-mono text-2xs text-foreground">{result.criterionId}</td>
                      <td className="px-4 py-2 text-muted-foreground">{result.detail || 'No detail provided'}</td>
                      <td className="px-4 py-2 text-right">
                        <Badge tone={result.outcome === 'pass' ? 'success' : 'destructive'}>
                          {result.outcome === 'pass' ? 'Pass' : 'Fail'}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* Execution history */}
      <section aria-label="Workflow execution history" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-foreground">Execution history</h3>
            <span className="text-2xs text-muted-foreground tabular-nums">{history.length}</span>
          </div>
          <Button variant="ghost" size="xs" disabled={busy} onClick={onRefreshHistory}>
            <RotateIcon size={12} />
            Refresh
          </Button>
        </div>

        {history.length === 0 ? (
          <div className="rounded-xl border border-border bg-background/40">
            <EmptyState
              icon={<HistoryIcon size={18} />}
              title="No workflow runs recorded yet"
              description="Run this workflow above to track step outcomes, timings, and task approvals here."
            />
          </div>
        ) : (
          <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-background/40">
            {history.map((run, runIndex) => {
              const meta = RUN_STATUS_META[run.status] ?? { label: run.status, dot: 'bg-muted-foreground', tone: 'neutral' as const };
              const open = expandedRuns[run.id] ?? (runIndex === 0 && run.history.length > 0);
              const succeeded = run.history.filter((step) => step.outcome === 'succeeded').length;
              return (
                <div key={run.id} className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 transition-colors hover:bg-accent/40">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setExpandedRuns((prev) => ({ ...prev, [run.id]: !open }))}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {open ? <ChevronDownIcon size={13} className="shrink-0 text-muted-foreground" /> : <ChevronRightIcon size={13} className="shrink-0 text-muted-foreground" />}
                      <span className={cn('size-2 shrink-0 rounded-full', meta.dot)} aria-hidden="true" />
                      <span className="text-xs font-medium text-foreground">{meta.label}</span>
                      <Badge className="tabular-nums">v{run.version}</Badge>
                      {run.history.length > 0 ? (
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {succeeded}/{run.history.length} {run.history.length === 1 ? 'step' : 'steps'}
                        </span>
                      ) : null}
                      <span className="ml-auto hidden text-2xs text-muted-foreground tabular-nums sm:inline">
                        {formatTime(run.startedAt)}
                      </span>
                    </button>
                    {run.taskId && (run.status === 'running' || run.status === 'waiting_for_approval') && onPauseRun ? (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => onPauseRun(run.taskId!)}
                      >
                        <PauseIcon size={11} />
                        Pause
                      </Button>
                    ) : null}
                    {run.taskId && run.status === 'paused' && onResumeRun ? (
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={busy}
                        onClick={() => onResumeRun(run.taskId!)}
                      >
                        <PlayIcon size={11} />
                        Resume
                      </Button>
                    ) : null}
                    {run.taskId ? (
                      <Link
                        to="/active-tasks"
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-2xs text-primary hover:bg-accent"
                      >
                        <span>Task {run.taskId.slice(0, 8)}</span>
                        <ExternalLinkIcon size={10} />
                      </Link>
                    ) : null}
                  </div>

                  {open ? (
                    <div className="border-t border-border/50 bg-card/60">
                      {run.history.length === 0 ? (
                        <p className="px-4 py-2.5 text-2xs text-muted-foreground">No step events recorded for this run.</p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-border/50 text-2xs text-muted-foreground">
                                <th className="px-4 py-2 font-medium">Step</th>
                                <th className="px-3 py-2 font-medium">Outcome</th>
                                <th className="px-3 py-2 text-right font-medium">Iter</th>
                                <th className="px-3 py-2 text-right font-medium">Attempts</th>
                                <th className="px-3 py-2 text-right font-medium">Duration</th>
                                <th className="px-4 py-2 font-medium">Recovery / detail</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border/40">
                              {run.history.map((step, index) => (
                                <tr key={`${step.stepId}-${index}`}>
                                  <td className="px-4 py-2 font-mono text-2xs text-foreground">{step.stepId}</td>
                                  <td className="px-3 py-2">
                                    <Badge tone={STEP_OUTCOME_TONE[step.outcome] ?? 'neutral'}>{step.outcome}</Badge>
                                  </td>
                                  <td className="px-3 py-2 text-right text-2xs text-muted-foreground tabular-nums">{step.iteration ?? '—'}</td>
                                  <td className="px-3 py-2 text-right text-2xs text-muted-foreground tabular-nums">{step.attempts ?? '—'}</td>
                                  <td className="px-3 py-2 text-right text-2xs text-muted-foreground tabular-nums" title={step.startedAt ? `${step.startedAt} → ${step.endedAt ?? 'running'}` : undefined}>
                                    {formatDuration(step.startedAt, step.endedAt)}
                                  </td>
                                  <td className="px-4 py-2 text-2xs text-muted-foreground">
                                    {[step.recoveryAction, step.detail].filter(Boolean).join(' · ') || '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
