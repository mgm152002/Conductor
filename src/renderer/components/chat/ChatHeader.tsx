import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Task, Workspace } from '@shared/domain';
import { isDelegationActive } from '@shared/delegation';
import { useApprovalStore, useQuestionStore, useTaskStore, useThreadTierStore, useUiStore } from '../../stores';
import { threadStatus, threadTitle } from '../../lib/thread-status';
import { threadKey, threadTasks } from '../../lib/threads';
import { classifyThreadTier, formatSnoozeCountdown } from '../../lib/thread-tiers';
import { prNumberFromUrl, prPath } from '../../lib/pull-request';
import { SnoozePickerDialog } from '../threads/SnoozePickerDialog';
import { cn } from '../../lib/cn';
import { Button, Dialog } from '../ui/primitives';
import { CheckIcon, ClockIcon, MonitorIcon, PanelRightIcon, PencilIcon, PlayIcon, PullRequestIcon, RotateIcon } from '../ui/icons';
import { RenameThreadDialog } from '../threads/RenameThreadDialog';
import { EntityIcon } from '../ui/EntityIcon';
import { HostBadge } from '../ui/HostBadge';
import { DelegateToCloudButton } from '../phone/DelegateToCloudButton';
import { useThreadSandboxAgent } from '../../stores/sandbox-agent-store';
import { AgentAvatar } from '../ui/AgentAvatar';
import { AutoSettleToggle } from '../threads/Organization';
import { useDelegations } from '../../hooks/useDelegations';
import { useThreadNavigation } from '../../hooks/useThreadNavigation';
import { useT } from '../../lib/i18n';

// The thread header: project / thread breadcrumb, a status pill, the
// recovery actions that apply to the current state, and the details toggle.

export function ChatHeader({ project, task, title }: { project: Workspace | undefined; task: Task | null; title?: Task }): React.JSX.Element {
  const t = useT();
  const { openThread } = useThreadNavigation();
  const { lineage } = useDelegations(task !== null ? (task.threadId ?? task.id) : undefined);
  const pending = useApprovalStore((s) => s.pending);
  const pendingQuestions = useQuestionStore((s) => s.pending);
  const taskMap = useTaskStore((s) => s.tasks);
  const tierPref = useThreadTierStore((s) => (task !== null ? s.prefs[threadKey(title ?? task)] : undefined));
  const detailsOpen = useUiStore((s) => s.detailsOpen);
  const setDetailsOpen = useUiStore((s) => s.setDetailsOpen);
  const sandboxAgent = useThreadSandboxAgent(task !== null ? threadKey(title ?? task) : null);
  const [busy, setBusy] = useState<'retry' | 'resume' | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Snooze timer for the open thread: fire exactly at `snoozedUntil` so the
  // header flips from Snoozed to Needs attention ("Snooze ended") when the
  // snooze ends, without waiting for some other state change to re-render.
  useEffect(() => {
    if (tierPref?.mode !== 'snoozed' || tierPref.snoozedUntil === undefined) return;
    const until = Date.parse(tierPref.snoozedUntil);
    if (Number.isNaN(until)) return;
    const delay = until - Date.now();
    if (delay <= 0) { setNow(Date.now()); return; }
    const timer = window.setTimeout(() => { setNow(Date.now()); }, Math.min(delay, 2_147_483_647));
    return () => { window.clearTimeout(timer); };
  }, [tierPref]);
  const navigate = useNavigate();
  const [snoozing, setSnoozing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmResume, setConfirmResume] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasActiveSubagents = lineage.children.some((child) => isDelegationActive(child.workState));
  const status = task !== null ? threadStatus(task, pending.some((request) => request.taskId === task.id), hasActiveSubagents) : null;
  // The thread's tier, so a finished thread can be marked settled (or
  // snoozed / woken) from the thread itself, not only from the sidebar.
  const tierInfo = ((): ReturnType<typeof classifyThreadTier> | null => {
    if (task === null) return null;
    const key = threadKey(title ?? task);
    const tasksInThread = threadTasks(taskMap, key);
    const latest = tasksInThread[tasksInThread.length - 1] ?? task;
    const ids = new Set(tasksInThread.map((item) => item.id));
    return classifyThreadTier(
      { key, root: title ?? task, latest, tasks: tasksInThread.length > 0 ? tasksInThread : [task] },
      tierPref,
      {
        hasPendingApproval: pending.some((request) => ids.has(request.taskId)),
        hasPendingQuestion: pendingQuestions.some((request) => ids.has(request.taskId)),
        hasActiveSubagents,
      },
      now,
    );
  })();
  const snoozeCountdown = tierPref?.mode === 'snoozed' && tierPref.snoozedUntil !== undefined
    ? formatSnoozeCountdown(tierPref.snoozedUntil, now)
    : null;

  async function refresh(id: string): Promise<void> {
    useTaskStore.getState().upsert(await window.conductor.task.get(id));
    useTaskStore.getState().bumpDetails(id);
  }

  async function retry(): Promise<void> {
    if (task === null) return;
    setBusy('retry'); setError(null);
    try { await window.conductor.task.retry(task.id); await refresh(task.id); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not retry task'); }
    finally { setBusy(null); }
  }

  async function resume(confirmed: boolean): Promise<void> {
    if (task === null) return;
    setBusy('resume'); setError(null);
    try {
      const result = await window.conductor.resume.act({ taskId: task.id, action: 'resume', ...(confirmed ? { confirmed: true } : {}) });
      if (result.status === 'confirmation_required') { setConfirmResume(true); return; }
      setConfirmResume(false);
      await refresh(task.id);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not resume task'); }
    finally { setBusy(null); }
  }

  return (
    <header className="window-header flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-4 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
        {project !== undefined ? (
          <span className="flex min-w-0 max-w-[40%] items-center gap-1.5 text-muted-foreground" title={project.rootPath}>
            <EntityIcon icon={project.icon ?? null} name={project.name} kind="project" size={16} active />
            <span className="max-w-40 truncate">{project.name}</span>
          </span>
        ) : null}
        <HostBadge />
        {project !== undefined || task !== null ? (
          <DelegateToCloudButton
            target={{
              kind: 'project',
              workspaceId: project?.id ?? task!.workspaceId,
              projectName: project?.name ?? 'General',
              ...(task !== null ? { threadId: task.threadId ?? task.id } : {}),
            }}
          />
        ) : null}
        {task !== null ? (
          <>
            <span className="text-muted-foreground/50" aria-hidden="true">/</span>
            <h1 className="min-w-0 truncate font-medium text-foreground" title={(title ?? task).objective}>{threadTitle(title ?? task)}</h1>
            {lineage.parent !== undefined ? (
              <button
                type="button"
                onClick={() => { void openThread({ id: lineage.parent!.parentThreadKey, workspaceId: task.workspaceId }); }}
                className="ml-1 inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-2xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                title={`Delegated ${lineage.parent.role} subagent — click to return to parent thread`}
              >
                ← {lineage.parent.parentTitle.slice(0, 28)}
              </button>
            ) : null}
            {sandboxAgent !== undefined ? (
              <span className="ml-1 flex shrink-0 items-center gap-1.5 rounded-full border border-border py-0.5 pr-2 pl-0.5 text-2xs font-medium text-foreground" title={`Run by ${sandboxAgent.name}, with its own sandbox`}>
                <AgentAvatar agent={sandboxAgent} size={20} mood={status?.active === true ? (task?.state === 'WAITING_FOR_APPROVAL' || pending.some((request) => request.taskId === task?.id) ? 'waiting' : 'working') : task?.state === 'COMPLETED' ? 'done' : task?.state === 'FAILED' ? 'error' : 'idle'} />{sandboxAgent.name}
              </span>
            ) : null}
          </>
        ) : (
          <h1 className="sr-only">New thread</h1>
        )}
        {status !== null ? (
          <span className={cn('ml-1.5 flex h-5 shrink-0 items-center gap-1.5 rounded-full bg-current/10 px-2 text-2xs font-medium', status.colorClass)}>
            <span className={cn('size-1.5 rounded-full', status.dotClass, status.pulse && tierInfo?.tier !== 'snoozed' && 'animate-status-pulse')} />
            {tierInfo?.tier === 'needs-attention' ? tierInfo.attentionLabel : tierInfo?.tier === 'snoozed' ? (snoozeCountdown !== null ? t('thread.snoozedWakes', { when: snoozeCountdown }) : t('tier.snoozed')) : tierInfo?.tier === 'settled' ? t('tier.settled') : status.label}
          </span>
        ) : null}
      </div>
      {error !== null ? <span role="alert" className="max-w-64 truncate text-2xs text-destructive-foreground" title={error}>{error}</span> : null}
      {sandboxAgent !== undefined && task !== null ? (
        <Button size="sm" variant="outline" title="Watch the agent’s sandbox desktop and browser live" onClick={() => {
          setError(null);
          void window.conductor.sandbox.openViewer(sandboxAgent.id).catch((err: unknown) => { setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not open the sandbox'); });
        }}>
          <MonitorIcon size={13} />{t('thread.watch')}
        </Button>
      ) : null}
      {task !== null && project !== undefined && task.state === 'COMPLETED' && !hasActiveSubagents && (title ?? task)?.prUrl === undefined ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          title="Commit this thread's worktree, push its branch, and open a pull request"
          onClick={() => {
            setBusy('retry'); setError(null);
            void window.conductor.github.createPr({ workspaceId: task.workspaceId, threadId: threadKey(title ?? task) })
              .then(async (result) => {
                if (result.status === 'no-changes') setError('No changes to file a PR for');
                await refresh((title ?? task).id);
              })
              .catch((err: unknown) => { setError(err instanceof Error ? err.message : 'Could not file pull request'); })
              .finally(() => { setBusy(null); });
          }}
        >
          <PullRequestIcon size={13} /> {t('thread.filePr')}
        </Button>
      ) : null}
      {(title ?? task)?.prUrl !== undefined ? (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Open pull request ${(title ?? task)!.prNumber !== undefined ? `#${(title ?? task)!.prNumber} ` : ''}in the PR reader`}
          title={`Pull request${(title ?? task)!.prState !== undefined ? ` · ${(title ?? task)!.prState}` : ''} — open in the PR reader`}
          onClick={() => {
            const prNumber = (title ?? task)!.prNumber ?? prNumberFromUrl((title ?? task)!.prUrl);
            if (prNumber !== null && task !== null) navigate(prPath(task.workspaceId, prNumber));
          }}
          className={cn((title ?? task)!.prState === 'merged' ? 'text-violet-500' : (title ?? task)!.prState === 'closed' ? 'text-destructive' : 'text-success')}
        >
          <PullRequestIcon size={13} />
          {(title ?? task)!.prNumber !== undefined ? `#${(title ?? task)!.prNumber}` : 'PR'}
        </Button>
      ) : null}
      {task !== null && tierInfo !== null ? (
        <>
          {tierInfo.tier !== 'settled' ? (
            <Button size="icon" variant="ghost" aria-label={`Mark thread as settled: ${threadTitle(title ?? task)}`} title={t('thread.markSettled')} onClick={() => { useThreadTierStore.getState().markSettled(threadKey(title ?? task), task.updatedAt); }}>
              <CheckIcon size={14} />
            </Button>
          ) : null}
          {tierInfo.tier === 'snoozed' || tierInfo.tier === 'settled' ? (
            <Button size="icon" variant="ghost" aria-label={tierInfo.tier === 'snoozed' ? `Wake thread: ${threadTitle(title ?? task)}` : `Move thread back to Needs attention: ${threadTitle(title ?? task)}`} title={tierInfo.tier === 'snoozed' ? t('thread.wake') : t('thread.unsettle')} onClick={() => { useThreadTierStore.getState().clear(threadKey(title ?? task)); }}>
              <RotateIcon size={14} />
            </Button>
          ) : (
            <Button size="icon" variant="ghost" aria-label={`Snooze thread: ${threadTitle(title ?? task)}`} title={t('thread.snooze')} onClick={() => { setSnoozing(true); }}>
              <ClockIcon size={14} />
            </Button>
          )}
          <AutoSettleToggle id={threadKey(title ?? task)} always />
        </>
      ) : null}
      {task !== null && snoozing ? (
        <SnoozePickerDialog
          open
          onClose={() => { setSnoozing(false); }}
          onSnooze={(until) => { useThreadTierStore.getState().snooze(threadKey(title ?? task), task.updatedAt, until); }}
        />
      ) : null}
      {task !== null ? (
        <Button size="icon" variant="ghost" aria-label={`Rename thread: ${threadTitle(title ?? task)}`} title={t('thread.rename')} onClick={() => { setRenaming(true); }}>
          <PencilIcon size={14} />
        </Button>
      ) : null}
      {task !== null && renaming ? (
        <RenameThreadDialog
          key={threadKey(title ?? task)}
          threadId={threadKey(title ?? task)}
          currentTitle={threadTitle(title ?? task)}
          open
          onClose={() => { setRenaming(false); }}
        />
      ) : null}
      {task?.state === 'BLOCKED' ? (
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { void retry(); }}><RotateIcon size={13} />{busy === 'retry' ? 'Retrying…' : t('thread.retry')}</Button>
      ) : null}
      {task !== null && (task.state === 'RECOVERABLE_INTERRUPTION' || task.state === 'BLOCKED') ? (
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { void resume(false); }}><PlayIcon size={12} />{busy === 'resume' ? 'Resuming…' : t('thread.resume')}</Button>
      ) : null}
      {task !== null ? (
        <Button size="icon" variant="ghost" aria-label={detailsOpen ? t('thread.hideDetails') : t('thread.showDetails')} aria-pressed={detailsOpen} title="Plan, checks, files and context" onClick={() => { setDetailsOpen(!detailsOpen); }} className={cn(detailsOpen && 'bg-accent text-foreground')}>
          <PanelRightIcon size={16} />
        </Button>
      ) : null}
      <Dialog
        open={confirmResume}
        onClose={() => { setConfirmResume(false); }}
        title="Confirm resume"
        description="Resuming may repeat an action that already had effects (for example writing files or running commands). Review the work log before continuing."
        footer={<>
          <Button size="md" variant="ghost" onClick={() => { setConfirmResume(false); }}>Keep paused</Button>
          <Button size="md" variant="primary" disabled={busy !== null} onClick={() => { void resume(true); }}>Confirm resume</Button>
        </>}
      />
    </header>
  );
}
