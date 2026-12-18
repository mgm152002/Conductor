import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Network,
  Square,
} from 'lucide-react';
import { isDelegationActive, type DelegatedSubagent } from '@shared/delegation';
import type { Task } from '@shared/domain';
import { useTaskStore } from '../../stores';
import { useThreadNavigation } from '../../hooks/useThreadNavigation';
import { threadTasks } from '../../lib/threads';
import { useTaskDetails } from '../../hooks/useTaskDetails';
import { buildTimeline } from '../../lib/timeline';
import { formatDuration } from '../../lib/time';
import { isWorkingState } from '../../lib/thread-status';
import { cn } from '../../lib/cn';
import { SubagentIcon } from '../chat/AgentMark';
import { SubagentStatusDot, SubagentStatusIcon, roleBadgeClass, shortModelName, subagentStatusMeta } from '../chat/SubagentBadge';
import { MessagesTimeline } from '../chat/MessagesTimeline';
import { WorkingIndicator } from '../chat/WorkingIndicator';
import { PendingApprovalPanel } from '../chat/PendingApprovalPanel';
import { PendingQuestionPanel } from '../chat/PendingQuestionPanel';
import { ScrollToBottomButton } from '../chat/ScrollToBottomButton';
import { useAutoScroll } from '../../hooks/useAutoScroll';
import { DeskAlert, DeskEmptyState } from './controls';

function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { window.clearInterval(timer); };
  }, [active]);
  return now;
}

function ChildTurn({ task, live }: { task: Task; live: boolean }): React.JSX.Element {
  const { details } = useTaskDetails(task);
  const items = useMemo(() => buildTimeline(task, details), [task, details]);
  return <MessagesTimeline items={items} live={live} taskId={task.id} />;
}

/** Interactive subagent conversation inspector styled after T3 Code's AgentsPanel. */
export default function SubagentsPanel({
  children: subagents,
  selectedId,
  onSelect,
  onRefresh,
}: {
  children: DelegatedSubagent[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRefresh: () => void;
}): React.JSX.Element {
  const { openThread } = useThreadNavigation();
  const tasksById = useTaskStore((s) => s.tasks);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selected = useMemo(
    () => subagents.find((s) => s.id === selectedId) ?? subagents[subagents.length - 1] ?? null,
    [subagents, selectedId],
  );
  const anyActive = useMemo(() => subagents.some((s) => isDelegationActive(s.workState)), [subagents]);
  const runningCount = useMemo(
    () => subagents.filter((s) => s.workState === 'working' || s.workState === 'waiting_for_children').length,
    [subagents],
  );
  const attentionCount = useMemo(
    () => subagents.reduce((n, s) => n + s.pendingApprovals + s.pendingQuestions, 0),
    [subagents],
  );
  const now = useTick(anyActive);
  const autoScroll = useAutoScroll({ resetKey: selected?.id ?? null });
  const scrollRef = autoScroll.ref;

  // Collapse task brief when switching selected subagent.
  useEffect(() => { setBriefOpen(false); }, [selected?.id]);

  // Ensure the child's root & latest task are loaded into the task store.
  useEffect(() => {
    if (!selected) return;
    if (!tasksById[selected.childTaskId]) {
      void window.conductor.task.get(selected.childTaskId)
        .then((t) => { useTaskStore.getState().upsert(t); })
        .catch(() => undefined);
    }
    if (selected.childThreadKey !== selected.childTaskId && !tasksById[selected.childThreadKey]) {
      void window.conductor.task.get(selected.childThreadKey)
        .then((t) => { useTaskStore.getState().upsert(t); })
        .catch(() => undefined);
    }
  }, [selected, tasksById]);

  const childTurns = useMemo(() => {
    if (!selected) return [];
    const turns = threadTasks(tasksById, selected.childThreadKey);
    if (turns.length > 0) return turns;
    const single = tasksById[selected.childTaskId];
    return single ? [single] : [];
  }, [selected, tasksById]);

  const latestTurn = childTurns[childTurns.length - 1] ?? null;
  const working = selected !== null && (selected.workState === 'working' || selected.workState === 'waiting_for_children');

  async function send(): Promise<void> {
    if (!selected || !draft.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      await window.conductor.delegation.send(selected.id, draft.trim());
      setDraft('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send message to subagent.');
    } finally {
      setSending(false);
    }
  }

  async function cancel(): Promise<void> {
    if (!selected || cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      await window.conductor.delegation.cancel(selected.id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel subagent.');
    } finally {
      setCancelling(false);
    }
  }

  if (subagents.length === 0) {
    return (
      <DeskEmptyState
        icon={Network}
        title="No subagents yet"
        description={
          <>
            When an agent delegates research, reviews, tests, or parallel worktree edits via{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">delegate_task</code>, each child thread appears here live.
          </>
        }
      />
    );
  }

  const elapsedFor = (child: DelegatedSubagent): number => {
    const start = Date.parse(child.createdAt);
    if (!Number.isFinite(start)) return 0;
    const end = child.completedAt ? Date.parse(child.completedAt) : now;
    return Math.max(0, (Number.isFinite(end) ? end : now) - start);
  };

  const selectedElapsed = selected ? elapsedFor(selected) : 0;
  const selectedStatus = selected ? subagentStatusMeta(selected.workState) : null;
  const selectedModel = selected ? shortModelName(selected.model) : undefined;
  const selectedAgentLabel = selected ? (selected.agentName ?? selected.agentId ?? 'Auto') : 'Auto';

  return (
    <div className="flex h-full min-h-0 flex-col bg-background/40 text-xs">
      {/* T3-style panel summary bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[12px] font-semibold tracking-tight text-foreground">Subagents</span>
          <span className="rounded-full bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground tabular-nums">
            {subagents.length}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {attentionCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-600 tabular-nums dark:text-amber-300">
              <span className="size-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
              {attentionCount} needs input
            </span>
          ) : null}
          {runningCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/12 px-2 py-0.5 text-[10px] font-medium text-sky-600 tabular-nums dark:text-sky-300">
              <SubagentStatusDot state="working" />
              {runningCount} running
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
              <CheckCircle2 size={10} />
              All settled
            </span>
          )}
        </div>
      </div>

      {/* T3-style subagent roster */}
      <div className="max-h-52 shrink-0 overflow-y-auto border-b border-border/80 bg-muted/15 px-2 py-1.5">
        <ul className="flex flex-col gap-1" role="listbox" aria-label="Delegated subagents">
          {subagents.map((child) => {
            const active = selected?.id === child.id;
            const indent = Math.max(0, child.depth - 1) * 16;
            const childElapsed = elapsedFor(child);
            const childModel = shortModelName(child.model);
            const agentLabel = child.agentName ?? child.agentId ?? 'Auto';
            const status = subagentStatusMeta(child.workState);
            const attention = child.pendingApprovals + child.pendingQuestions;
            return (
              <li key={child.id} style={{ paddingLeft: indent }}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => { onSelect(child.id); }}
                  className={cn(
                    'group flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-all',
                    active
                      ? 'bg-card text-foreground shadow-xs ring-1 ring-border/80'
                      : 'text-muted-foreground hover:bg-muted/55 hover:text-foreground',
                    child.depth > 1 && 'relative before:absolute before:top-2 before:bottom-2 before:-left-2 before:w-px before:bg-border/70',
                  )}
                >
                  <SubagentIcon agentId={child.agentId} name={agentLabel} model={child.model} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">{child.title}</span>
                      {attention > 0 ? (
                        <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-px text-[10px] font-semibold text-amber-600 tabular-nums dark:text-amber-300">
                          {attention}
                        </span>
                      ) : null}
                      <span className="inline-flex shrink-0" title={status.label}>
                        <SubagentStatusDot state={child.workState} />
                        <span className="sr-only">{status.label}</span>
                      </span>
                      {childElapsed > 0 ? (
                        <span className="shrink-0 text-[10.5px] text-muted-foreground/80 tabular-nums">
                          {formatDuration(childElapsed)}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
                      <span className="truncate font-medium text-foreground/75">
                        {agentLabel}{childModel ? ` · ${childModel}` : ''}
                      </span>
                      <span className={cn('rounded px-1.5 py-px text-[10px] font-medium capitalize', roleBadgeClass(child.role))}>
                        {child.role}
                      </span>
                      {child.isolation === 'worktree' ? (
                        <span className="inline-flex items-center gap-0.5 rounded bg-muted/80 px-1.5 py-px text-[10px] text-muted-foreground" title="Isolated git worktree">
                          <GitBranch size={9} />
                          worktree
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Selected subagent detail & interactive timeline */}
      {selected && selectedStatus ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Subagent workspace header */}
          <div className="shrink-0 border-b border-border/80 bg-card/40 px-3 py-2.5">
            <div className="flex items-center gap-2">
              <SubagentIcon agentId={selected.agentId} name={selectedAgentLabel} model={selected.model} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold tracking-tight text-foreground" title={selected.title}>
                  {selected.title}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {isDelegationActive(selected.workState) ? (
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => { void cancel(); }}
                    className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-background/80 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                    title="Stop this subagent"
                  >
                    <Square size={9} className="fill-current" />
                    Stop
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => { void openThread({ id: selected.childTaskId, workspaceId: selected.workspaceId }); }}
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-background/80 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  title="Open as full thread"
                >
                  Open
                  <ArrowUpRight size={11} />
                </button>
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium', selectedStatus.pillClass)}>
                <SubagentStatusIcon state={selected.workState} />
                {selectedStatus.label}
              </span>
              <span className="rounded-md bg-muted/80 px-1.5 py-0.5 text-[10.5px] text-muted-foreground">
                {selectedAgentLabel}{selectedModel ? ` · ${selectedModel}` : ''}
              </span>
              <span className={cn('rounded-md px-1.5 py-0.5 text-[10.5px] font-medium capitalize', roleBadgeClass(selected.role))}>
                {selected.role}
              </span>
              {selected.isolation === 'worktree' ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-muted/80 px-1.5 py-0.5 text-[10.5px] text-muted-foreground" title="Isolated git worktree">
                  <GitBranch size={10} />
                  Worktree
                </span>
              ) : null}
              {selectedElapsed > 0 ? (
                <span className="text-[10.5px] text-muted-foreground/80 tabular-nums">
                  {formatDuration(selectedElapsed)}
                </span>
              ) : null}
            </div>

            {selected.prompt.trim() !== '' ? (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => { setBriefOpen((open) => !open); }}
                  aria-expanded={briefOpen}
                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  {briefOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  Task brief
                </button>
                {briefOpen ? (
                  <p className="mt-1.5 max-h-28 overflow-y-auto rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2 text-[11.5px] leading-relaxed whitespace-pre-wrap text-foreground/85">
                    {selected.prompt}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Interactive timeline */}
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={scrollRef} onScroll={autoScroll.onScroll} className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3.5 py-3.5">
              {childTurns.map((turn, idx) => (
                <ChildTurn
                  key={turn.id}
                  task={turn}
                  live={idx === childTurns.length - 1 && isWorkingState(turn.state)}
                />
              ))}
              {working ? (
                <WorkingIndicator
                  label={selected.workState === 'waiting_for_children' ? 'Waiting for children' : 'Working'}
                  elapsed={formatDuration(selectedElapsed)}
                />
              ) : null}
              {selected.error ? (
                <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive-foreground">
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{selected.error}</p>
                </div>
              ) : null}
            </div>
            <ScrollToBottomButton
              visible={autoScroll.showJump}
              onClick={() => { autoScroll.scrollToBottom(); }}
              streaming={working}
              compact
            />
          </div>

          {/* Inline child approvals & questions */}
          {latestTurn ? (
            <div className="shrink-0 space-y-2 border-t border-border/60 px-3 py-2 empty:hidden">
              <PendingApprovalPanel task={latestTurn} />
              <PendingQuestionPanel scopeId={latestTurn.id} />
            </div>
          ) : null}

          {error ? <DeskAlert message={error} onDismiss={() => { setError(null); }} /> : null}

          {/* T3-style docked composer */}
          <form
            className="shrink-0 border-t border-border/80 bg-surface/60 p-2.5"
            onSubmit={(e) => { e.preventDefault(); void send(); }}
          >
            <div className="flex items-center gap-1.5 rounded-xl border border-border/90 bg-background px-2.5 py-1.5 shadow-xs transition-colors focus-within:border-ring/60 focus-within:ring-2 focus-within:ring-ring/15">
              <input
                type="text"
                value={draft}
                onChange={(e) => { setDraft(e.target.value); }}
                placeholder={working ? `Steer ${selected.title}…` : `Follow up with ${selected.title}…`}
                disabled={sending}
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground placeholder:text-muted-foreground/70 focus:outline-hidden disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={!draft.trim() || sending}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-foreground px-2.5 text-[11.5px] font-medium text-background transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-35"
                title={working ? 'Steer running subagent' : 'Send message to subagent'}
              >
                <ArrowUp size={12} />
                {working ? 'Steer' : 'Send'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
