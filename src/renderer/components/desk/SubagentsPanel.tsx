import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  HelpCircle,
  Loader2,
  Send,
  ShieldAlert,
  Square,
  Users,
  XCircle,
} from 'lucide-react';
import type { DelegatedSubagent, DelegationWorkState } from '@shared/delegation';
import type { Task } from '@shared/domain';
import { useTaskStore } from '../../stores';
import { useThreadNavigation } from '../../hooks/useThreadNavigation';
import { threadTasks } from '../../lib/threads';
import { useTaskDetails } from '../../hooks/useTaskDetails';
import { buildTimeline } from '../../lib/timeline';
import { formatDuration } from '../../lib/time';
import { isWorkingState } from '../../lib/thread-status';
import { cn } from '../../lib/cn';
import { MessagesTimeline } from '../chat/MessagesTimeline';
import { WorkingIndicator } from '../chat/WorkingIndicator';
import { PendingApprovalPanel } from '../chat/PendingApprovalPanel';
import { PendingQuestionPanel } from '../chat/PendingQuestionPanel';
import { ScrollToBottomButton } from '../chat/ScrollToBottomButton';
import { useAutoScroll } from '../../hooks/useAutoScroll';
import { DeskAlert, DeskEmptyState } from './controls';

function StatusIcon({ state }: { state: DelegationWorkState }): React.JSX.Element {
  switch (state) {
    case 'working':
    case 'waiting_for_children':
      return <Loader2 size={13} className="shrink-0 animate-spin text-primary" />;
    case 'waiting_for_approval':
      return <ShieldAlert size={13} className="shrink-0 text-warning" />;
    case 'waiting_for_question':
      return <HelpCircle size={13} className="shrink-0 text-warning" />;
    case 'result_available':
      return <CheckCircle2 size={13} className="shrink-0 text-emerald-500" />;
    case 'failed':
      return <AlertCircle size={13} className="shrink-0 text-destructive" />;
    case 'cancelled':
      return <XCircle size={13} className="shrink-0 text-muted-foreground" />;
  }
}

function statusLabel(state: DelegationWorkState): string {
  switch (state) {
    case 'working': return 'Working';
    case 'waiting_for_children': return 'Waiting for children';
    case 'waiting_for_approval': return 'Needs approval';
    case 'waiting_for_question': return 'Needs answer';
    case 'result_available': return 'Completed';
    case 'failed': return 'Failed';
    case 'cancelled': return 'Cancelled';
  }
}

function ChildTurn({ task, live }: { task: Task; live: boolean }): React.JSX.Element {
  const { details } = useTaskDetails(task);
  const items = useMemo(() => buildTimeline(task, details), [task, details]);
  return <MessagesTimeline items={items} live={live} taskId={task.id} />;
}

/** Interactive subagent conversation inspector (T3 Code-style delegation panel). */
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
  const [error, setError] = useState<string | null>(null);

  const selected = useMemo(
    () => subagents.find((s) => s.id === selectedId) ?? subagents[subagents.length - 1] ?? null,
    [subagents, selectedId],
  );
  const autoScroll = useAutoScroll({ resetKey: selected?.id ?? null });
  const scrollRef = autoScroll.ref;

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
        icon={Users}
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

  const elapsedMs = selected
    ? Math.max(0, (selected.completedAt ? Date.parse(selected.completedAt) : Date.now()) - Date.parse(selected.createdAt))
    : 0;

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      {/* Lineage tree list */}
      <div className="max-h-44 shrink-0 overflow-y-auto border-b border-border bg-muted/20 p-1.5">
        <ul className="flex flex-col gap-0.5" role="listbox" aria-label="Delegated subagents">
          {subagents.map((child) => {
            const active = selected?.id === child.id;
            const indent = Math.max(0, child.depth - 1) * 14;
            return (
              <li key={child.id} style={{ paddingLeft: indent }}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => { onSelect(child.id); }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                    active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                    child.depth > 1 && 'border-l border-border/70',
                  )}
                >
                  <StatusIcon state={child.workState} />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">{child.title}</span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium capitalize text-muted-foreground">
                    {child.role}
                  </span>
                  {child.isolation === 'worktree' ? (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground" title="Isolated git worktree">
                      <GitBranch size={10} />
                      wt
                    </span>
                  ) : null}
                  {child.pendingApprovals + child.pendingQuestions > 0 ? (
                    <span className="shrink-0 rounded-full bg-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning">
                      {child.pendingApprovals + child.pendingQuestions}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Selected subagent detail & interactive timeline */}
      {selected ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
            <StatusIcon state={selected.workState} />
            <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={selected.title}>
              {selected.title}
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {selected.agentName ?? selected.agentId ?? 'Auto'}
              {selected.model ? ` · ${selected.model}` : ''}
            </span>
            <span className="text-[11px] text-muted-foreground">{statusLabel(selected.workState)}</span>
            {elapsedMs > 0 ? <span className="text-[11px] text-muted-foreground/70">{formatDuration(elapsedMs)}</span> : null}
            {!['result_available', 'failed', 'cancelled'].includes(selected.workState) ? (
              <button
                type="button"
                disabled={cancelling}
                onClick={() => { void cancel(); }}
                className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                title="Cancel this subagent"
              >
                <Square size={10} />
                Stop
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => { void openThread({ id: selected.childTaskId, workspaceId: selected.workspaceId }); }}
              className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Open as full thread"
            >
              <ExternalLink size={10} />
              Open
            </button>
          </div>

          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={scrollRef} onScroll={autoScroll.onScroll} className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-3">
              {childTurns.map((turn, idx) => (
                <ChildTurn
                  key={turn.id}
                  task={turn}
                  live={idx === childTurns.length - 1 && isWorkingState(turn.state)}
                />
              ))}
              {working ? (
                <WorkingIndicator label={selected.workState === 'waiting_for_children' ? 'Waiting for children' : 'Working'} elapsed={formatDuration(elapsedMs)} />
              ) : null}
              {selected.error ? (
                <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-destructive-foreground">
                  {selected.error}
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
            <div className="shrink-0 space-y-2 border-t border-border/60 px-2.5 py-1.5 empty:hidden">
              <PendingApprovalPanel task={latestTurn} />
              <PendingQuestionPanel scopeId={latestTurn.id} />
            </div>
          ) : null}

          {error ? <DeskAlert message={error} onDismiss={() => { setError(null); }} /> : null}

          {/* Direct message / steer composer */}
          <form
            className="flex shrink-0 items-center gap-1.5 border-t border-border bg-surface/50 p-2"
            onSubmit={(e) => { e.preventDefault(); void send(); }}
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => { setDraft(e.target.value); }}
              placeholder={working ? `Steer ${selected.title}…` : `Message ${selected.title}…`}
              disabled={sending}
              className="desk-input min-w-0 flex-1"
            />
            <button
              type="submit"
              disabled={!draft.trim() || sending}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-40"
              title={working ? 'Steer running subagent' : 'Send message to subagent'}
            >
              <Send size={11} />
              {working ? 'Steer' : 'Send'}
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
