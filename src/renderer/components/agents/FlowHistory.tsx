import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FlowNodeStatus, FlowRun } from '@shared/agent-flows';
import { relativeTime } from '../../lib/time';
import { cn } from '../../lib/cn';
import { describeFlowActivity } from '../../lib/flow-run-progress';
import { useApprovalStore } from '../../stores';
import { ScopedPendingApprovals } from '../chat/PendingApprovalPanel';
import { Alert, Button, EmptyState } from '../ui/primitives';
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  GlobeIcon,
  PauseIcon,
  PlayIcon,
  Spinner,
  StopIcon,
  WorkflowIcon,
} from '../ui/icons';
import { RunMarkdown } from './RunMarkdown';
import { message } from './AgentDialog';

type Item = FlowRun & { flowName: string; labels: Record<string, string> };
type StatusFilter = 'all' | 'running' | 'paused' | 'done' | 'failed';

const STATUS_TEXT: Record<FlowNodeStatus, string> = {
  waiting: 'Waiting',
  running: 'Working…',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
};

const dotClass = (status: FlowNodeStatus | FlowRun['status']): string =>
  status === 'running'
    ? 'bg-info'
    : status === 'paused'
      ? 'bg-warning'
      : status === 'done'
        ? 'bg-success'
        : status === 'failed'
          ? 'bg-destructive'
          : 'bg-muted-foreground/35';

const duration = (run: FlowRun): string => {
  const end = run.finishedAt !== null ? new Date(run.finishedAt).getTime() : Date.now();
  const seconds = Math.max(0, Math.round((end - new Date(run.startedAt).getTime()) / 1000));
  return seconds < 60
    ? `${seconds}s`
    : seconds < 3600
      ? `${Math.round(seconds / 60)} min`
      : `${(seconds / 3600).toFixed(1)} h`;
};

/** Every flow run, newest first: what each step did and said. Runs are kept here, not in the agents' chats. */
export function FlowHistory({
  onOpenFlow,
  onBack,
}: {
  onOpenFlow: (flowId: string) => void;
  onBack: () => void;
}): React.JSX.Element {
  const [runs, setRuns] = useState<Item[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [stopping, setStopping] = useState<string | null>(null);
  const [pausing, setPausing] = useState<string | null>(null);
  const [rerunning, setRerunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const approvals = useApprovalStore((s) => s.pending);
  const awaitingApproval = useMemo(() => new Set(approvals.map((request) => request.taskId)), [approvals]);

  const load = useCallback(async () => {
    try {
      setRuns(await window.conductor.flows.history());
    } catch (err) {
      setError(message(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const liveCount = runs?.filter((run) => run.status === 'running').length ?? 0;
  const live = liveCount > 0;

  useEffect(() => {
    const refresh = (): void => {
      void load();
    };
    const timer = window.setInterval(refresh, live ? 2_000 : 10_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [live, load]);

  async function stop(runId: string): Promise<void> {
    setStopping(runId);
    setError(null);
    try {
      await window.conductor.flows.stopRun(runId);
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      setStopping(null);
    }
  }

  async function pause(runId: string): Promise<void> {
    setPausing(runId);
    setError(null);
    try {
      await window.conductor.flows.pauseRun(runId);
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      setPausing(null);
    }
  }

  async function resume(runId: string): Promise<void> {
    setPausing(runId);
    setError(null);
    try {
      await window.conductor.flows.resumeRun(runId);
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      setPausing(null);
    }
  }

  async function rerun(run: Item): Promise<void> {
    setRerunning(run.id);
    setError(null);
    try {
      await window.conductor.flows.run(run.flowId, run.input);
      await load();
    } catch (err) {
      setError(message(err));
    } finally {
      setRerunning(null);
    }
  }

  const visibleRuns = useMemo(() => {
    if (runs === null) return null;
    if (filter === 'all') return runs;
    return runs.filter((run) => run.status === filter);
  }, [runs, filter]);

  const filters: Array<{ id: StatusFilter; label: string; count: number }> = useMemo(() => {
    if (runs === null) return [];
    return [
      { id: 'all', label: 'All', count: runs.length },
      { id: 'running', label: 'Running', count: runs.filter((r) => r.status === 'running').length },
      { id: 'paused', label: 'Paused', count: runs.filter((r) => r.status === 'paused').length },
      { id: 'done', label: 'Finished', count: runs.filter((r) => r.status === 'done').length },
      { id: 'failed', label: 'Failed', count: runs.filter((r) => r.status === 'failed').length },
    ];
  }, [runs]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="window-header flex shrink-0 items-center gap-1.5 border-b border-border/60 px-4">
        <Button size="icon-sm" variant="ghost" aria-label="Back to workflows" title="Back" onClick={onBack} className="size-7">
          <ArrowLeftIcon size={14} />
        </Button>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
            <WorkflowIcon size={14} />
            <span>Flows</span>
          </span>
          <span className="text-muted-foreground/45" aria-hidden="true">
            /
          </span>
          <h2 className="min-w-0 truncate text-[13px] font-medium text-foreground">Run history</h2>
        </div>
        {live ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-info tabular-nums">
            <Spinner size={12} />
            <span>{liveCount === 1 ? '1 running' : `${liveCount} running`}</span>
          </span>
        ) : null}
      </header>

      {error !== null ? (
        <div className="px-4 pt-3">
          <Alert
            action={
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setError(null);
                }}
              >
                Dismiss
              </Button>
            }
          >
            {error}
          </Alert>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]">
        <div className="mx-auto w-full max-w-[46rem] px-5 pt-6 pb-12 sm:px-6">
          {runs === null ? (
            <div className="flex justify-center p-10">
              <Spinner size={18} />
            </div>
          ) : runs.length === 0 ? (
            <EmptyState
              icon={<WorkflowIcon size={20} />}
              title="No runs yet"
              description="Runs of your flows appear here, newest first."
            />
          ) : (
            <div className="flex flex-col gap-3">
              {runs.length > 1 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                  <span className="text-2xs font-medium text-muted-foreground tabular-nums">
                    {visibleRuns?.length ?? 0} {(visibleRuns?.length ?? 0) === 1 ? 'run' : 'runs'}
                  </span>
                  <div role="tablist" aria-label="Filter runs by status" className="flex items-center gap-1">
                    {filters
                      .filter((item) => item.id === 'all' || item.count > 0)
                      .map((item) => {
                        const active = filter === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => {
                              setFilter(item.id);
                            }}
                            className={cn(
                              'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                              active
                                ? 'bg-accent text-foreground'
                                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                            )}
                          >
                            <span>{item.label}</span>
                            {item.id !== 'all' ? (
                              <span className="text-3xs text-muted-foreground tabular-nums">{item.count}</span>
                            ) : null}
                          </button>
                        );
                      })}
                  </div>
                </div>
              ) : null}

              {visibleRuns !== null && visibleRuns.length === 0 ? (
                <div className="rounded-2xl border border-border/80 bg-card px-5 py-8 text-center text-xs text-muted-foreground">
                  No matching runs.
                </div>
              ) : (
                <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/80 bg-card">
                  {(visibleRuns ?? []).map((run) => {
                    const expanded = open === run.id;
                    const needsApproval = run.nodes.some(
                      (node) => node.status === 'running' && node.taskId !== null && awaitingApproval.has(node.taskId),
                    );
                    const doneSteps = run.nodes.filter((n) => n.status === 'done').length;
                    const anotherLive = runs.some((other) => other.flowId === run.flowId && (other.status === 'running' || other.status === 'paused'));
                    const activity = run.status === 'running'
                      ? describeFlowActivity(run, (node) => run.labels[node.nodeId] ?? run.labels[node.stepId] ?? 'Working on a step')
                      : undefined;

                    return (
                      <li key={run.id} className="group/run">
                        <div className="flex min-h-14 items-center gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.025]">
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-expanded={expanded}
                            onClick={() => {
                              setOpen(expanded ? null : run.id);
                            }}
                          >
                            <ChevronRightIcon
                              size={13}
                              className={cn(
                                'shrink-0 text-muted-foreground/75 transition-transform duration-150',
                                expanded && 'rotate-90 text-foreground',
                              )}
                            />
                            {run.status === 'running' ? (
                              <Spinner size={12} className="shrink-0 text-info" />
                            ) : (
                              <span
                                aria-hidden="true"
                                className={cn('size-2 shrink-0 rounded-full', dotClass(run.status))}
                              />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2">
                                <span className="truncate text-[13px] font-medium text-foreground">
                                  {run.flowName}
                                </span>
                                {needsApproval ? (
                                  <span className="shrink-0 rounded-full bg-warning/15 px-1.5 py-px text-3xs font-medium text-warning">
                                    Approval needed
                                  </span>
                                ) : null}
                              </span>
                              <span className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">
                                {run.status === 'running'
                                  ? 'Running'
                                  : run.status === 'paused'
                                    ? 'Paused'
                                    : run.status === 'done'
                                      ? 'Finished'
                                      : 'Failed or stopped'}
                                {' · '}
                                {run.trigger === 'watch' ? 'watched' : run.trigger === 'schedule' ? 'scheduled' : 'manual'}
                                {run.nodes.length > 0 ? ` · ${doneSteps}/${run.nodes.length} steps` : ''}
                                {' · '}
                                {relativeTime(run.startedAt)}
                                {' · '}
                                {duration(run)}
                              </span>
                              {activity !== undefined ? (
                                <span className="mt-0.5 block truncate text-xs text-info" title={activity}>{activity}</span>
                              ) : null}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1">
                            {run.status === 'running' ? (
                              <>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  title="Watch the flow’s browser live"
                                  onClick={() => {
                                    window.conductor.sandbox.openFlowViewer(run.flowId).catch((err: unknown) => {
                                      setError(message(err));
                                    });
                                  }}
                                >
                                  <GlobeIcon size={12} />
                                  Watch
                                </Button>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={pausing === run.id || stopping === run.id}
                                  onClick={() => {
                                    void pause(run.id);
                                  }}
                                >
                                  {pausing === run.id ? <Spinner size={11} /> : <PauseIcon size={11} />}
                                  Pause
                                </Button>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={stopping === run.id || pausing === run.id}
                                  onClick={() => {
                                    void stop(run.id);
                                  }}
                                >
                                  {stopping === run.id ? <Spinner size={11} /> : <StopIcon size={9} />}
                                  Stop
                                </Button>
                              </>
                            ) : run.status === 'paused' ? (
                              <>
                                <Button
                                  size="xs"
                                  variant="primary"
                                  disabled={pausing === run.id || stopping === run.id}
                                  onClick={() => {
                                    void resume(run.id);
                                  }}
                                >
                                  {pausing === run.id ? <Spinner size={11} /> : <PlayIcon size={11} />}
                                  Resume
                                </Button>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={stopping === run.id || pausing === run.id}
                                  onClick={() => {
                                    void stop(run.id);
                                  }}
                                >
                                  {stopping === run.id ? <Spinner size={11} /> : <StopIcon size={9} />}
                                  Stop
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={rerunning === run.id || anotherLive}
                                title="Start this flow again with the same input"
                                onClick={() => {
                                  void rerun(run);
                                }}
                              >
                                {rerunning === run.id ? <Spinner size={11} /> : <PlayIcon size={11} />}
                                Run again
                              </Button>
                            )}
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => {
                                onOpenFlow(run.flowId);
                              }}
                            >
                              Open
                            </Button>
                          </div>
                        </div>

                        {expanded ? (
                          <div className="border-t border-border/60 bg-background/55 px-4 py-4 sm:px-6">
                            {run.input.trim() !== '' ? (
                              <div className="mb-4 rounded-xl border border-border/60 bg-card/60 px-3 py-2">
                                <p className="mb-1 text-3xs font-medium text-muted-foreground">Run input</p>
                                <p className="line-clamp-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground/80">
                                  {run.input}
                                </p>
                              </div>
                            ) : null}

                            <ol className="m-0 flex list-none flex-col gap-4 p-0">
                              {run.nodes.map((node, idx) => {
                                const isLast = idx === run.nodes.length - 1;
                                return (
                                  <li key={node.nodeId} className="relative flex gap-3">
                                    <div className="flex flex-col items-center pt-1.5">
                                      {node.status === 'running' ? (
                                        <Spinner size={11} className="shrink-0 text-info" />
                                      ) : (
                                        <span
                                          aria-hidden="true"
                                          className={cn('size-2 shrink-0 rounded-full', dotClass(node.status))}
                                        />
                                      )}
                                      {!isLast ? (
                                        <span
                                          aria-hidden="true"
                                          className="mt-1.5 w-px flex-1 bg-border/70"
                                        />
                                      ) : null}
                                    </div>

                                    <div className="min-w-0 flex-1 pb-1">
                                      <div className="flex items-baseline justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-1.5">
                                          <span className="truncate text-[13px] font-medium text-foreground">
                                            {run.labels[node.nodeId] ?? 'Step'}
                                          </span>
                                          {node.batchIndex !== undefined && node.batchTotal !== undefined ? (
                                            <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-3xs text-muted-foreground tabular-nums">
                                              batch {node.batchIndex}/{node.batchTotal}
                                            </span>
                                          ) : node.attempt > 1 ? (
                                            <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-3xs text-muted-foreground tabular-nums">
                                              rev {node.attempt - 1}
                                            </span>
                                          ) : null}
                                        </div>
                                        <span
                                          className={cn(
                                            'shrink-0 text-2xs tabular-nums',
                                            node.status === 'failed'
                                              ? 'text-destructive-foreground'
                                              : node.status === 'running'
                                                ? 'text-info'
                                                : 'text-muted-foreground',
                                          )}
                                        >
                                          {STATUS_TEXT[node.status]}
                                        </span>
                                      </div>

                                      {node.note !== '' ? (
                                        <p
                                          className={cn(
                                            'mt-1 text-xs leading-relaxed',
                                            node.status === 'failed'
                                              ? 'text-destructive-foreground'
                                              : 'text-muted-foreground',
                                          )}
                                        >
                                          {node.note}
                                        </p>
                                      ) : null}

                                      {node.status === 'running' && node.taskId !== null ? (
                                        <div className="mt-2">
                                          <ScopedPendingApprovals taskId={node.taskId} />
                                        </div>
                                      ) : null}

                                      {node.output !== '' ? (
                                        <div className="mt-2 max-h-80 overflow-y-auto rounded-xl border border-border/60 bg-card/75 px-3.5 py-2.5 text-[13px] leading-relaxed">
                                          <RunMarkdown text={node.output} />
                                        </div>
                                      ) : null}
                                    </div>
                                  </li>
                                );
                              })}
                            </ol>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
