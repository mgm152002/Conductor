import { useState } from 'react';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_DELAY_MINUTES,
  DEFAULT_MAX_BATCHES,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_REPLY_HOURS,
  DEFAULT_WATCH_INTERVAL_MINUTES,
  type AgentFlow,
  type FlowBatchErrorPolicy,
  type FlowBatchMode,
  type FlowBranch,
  type FlowEdge,
  type FlowNode,
  type FlowNodeStatus,
  type FlowRun,
  type FlowSchedule,
  type FlowWatcherState,
  type FlowWatchMode,
} from '@shared/agent-flows';
import type { SandboxAgent } from '@shared/sandbox-agents';
import type { AgentOption } from '@shared/integrations-contract';
import { buildCron, describeCron, readCron, WEEKDAYS, type ScheduleKind } from '../../lib/flow-schedule';
import { relativeTime } from '../../lib/time';
import { cn } from '../../lib/cn';
import { AgentAvatar } from '../ui/AgentAvatar';
import { Alert, Button, Switch, inputClassName, textareaClassName } from '../ui/primitives';
import {
  ArrowRightIcon,
  ChevronDownIcon,
  ClockIcon,
  EyeIcon,
  ForkIcon,
  LayersIcon,
  ListChecksIcon,
  MailIcon,
  MessageIcon,
  RotateIcon,
  Spinner,
  TrashIcon,
  XIcon,
} from '../ui/icons';
import { MenuSelect } from '../ui/MenuSelect';
import { AgentMark } from '../chat/AgentMark';
import { ModelEffortPicker } from '../chat/ModelEffortPicker';
import { ScopedPendingApprovals } from '../chat/PendingApprovalPanel';
import { MailPanel } from './MailPanel';
import { SlackPanel } from './SlackPanel';
import { RunMarkdown } from './RunMarkdown';
import { FLOW_STATUS_DOT, FLOW_STATUS_TEXT, type FlowSelection } from './FlowCanvas';
import { flowStepLabel, latestAttempt } from '../../lib/flow-run-progress';

const ROW_BUTTON =
  'flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-normal text-foreground/85 transition-colors hover:bg-black/[0.035] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring dark:hover:bg-white/[0.08]';

const FIELD_LABEL = 'text-2xs font-medium text-muted-foreground';

function InspectorSection({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-label={title} className="border-border/60 px-3.5 py-3 not-first:border-t">
      <div className="mb-2 flex min-h-5 items-center justify-between gap-2">
        <h3 className="truncate text-2xs font-medium text-muted-foreground select-none">{title}</h3>
        {aside !== undefined ? <div className="shrink-0">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

function ScheduleSection({
  schedule,
  onChange,
  nextRunAt,
}: {
  schedule: FlowSchedule | null;
  onChange: (value: FlowSchedule | null) => void;
  nextRunAt: string | null;
}): React.JSX.Element {
  const preset = readCron(schedule?.cron ?? '0 9 * * *');
  const set = (patch: Partial<typeof preset>): void => {
    const next = { ...preset, ...patch };
    onChange({ cron: buildCron(next), enabled: schedule?.enabled ?? true });
  };
  return (
    <InspectorSection
      title="Schedule"
      aside={
        <Switch
          label="Run on a schedule"
          checked={schedule?.enabled === true}
          onChange={(on) => {
            onChange({ cron: schedule?.cron ?? '0 9 * * *', enabled: on });
          }}
        />
      }
    >
      {schedule !== null ? (
        <div className="flex flex-col gap-2">
          <MenuSelect
            variant="box"
            label="Repeat"
            value={preset.kind}
            onChange={(value) => {
              set({ kind: value as ScheduleKind });
            }}
            options={[
              { value: 'minutes', label: 'Every few minutes' },
              { value: 'hourly', label: 'Every hour' },
              { value: 'daily', label: 'Every day' },
              { value: 'weekdays', label: 'Weekdays' },
              { value: 'weekly', label: 'Every week' },
              { value: 'custom', label: 'Custom (cron)' },
            ]}
          />
          {preset.kind === 'minutes' ? (
            <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Every (minutes)</span>
              <input
                type="number"
                min={1}
                max={59}
                aria-label="Minutes"
                className={cn(inputClassName, 'w-20 tabular-nums')}
                value={preset.every}
                onChange={(e) => {
                  set({ every: Number(e.target.value) });
                }}
              />
            </label>
          ) : null}
          {preset.kind === 'weekly' ? (
            <MenuSelect
              variant="box"
              label="Day"
              value={String(preset.day)}
              onChange={(value) => {
                set({ day: Number(value) });
              }}
              options={WEEKDAYS.map((day, i) => ({ value: String(i), label: day }))}
            />
          ) : null}
          {preset.kind === 'daily' || preset.kind === 'weekdays' || preset.kind === 'weekly' ? (
            <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>Time</span>
              <input
                type="time"
                aria-label="Time"
                className={cn(inputClassName, 'w-36 tabular-nums')}
                value={preset.time}
                onChange={(e) => {
                  set({ time: e.target.value });
                }}
              />
            </label>
          ) : null}
          {preset.kind === 'hourly' ? (
            <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>At minute</span>
              <input
                type="number"
                min={0}
                max={59}
                aria-label="Minute"
                className={cn(inputClassName, 'w-20 tabular-nums')}
                value={Number(preset.time.slice(3))}
                onChange={(e) => {
                  set({ time: `09:${String(Number(e.target.value) || 0).padStart(2, '0')}` });
                }}
              />
            </label>
          ) : null}
          {preset.kind === 'custom' ? (
            <input
              aria-label="Cron expression"
              className={cn(inputClassName, 'font-mono text-xs')}
              placeholder="minute hour day month weekday"
              value={schedule.cron}
              onChange={(e) => {
                onChange({ cron: e.target.value, enabled: schedule.enabled });
              }}
            />
          ) : null}
          <p className="flex items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
            <ClockIcon size={11} className="shrink-0 opacity-75" />
            <span className="min-w-0 truncate">
              {describeCron(schedule.cron)}
              {schedule.enabled && nextRunAt !== null
                ? ` · next ${new Date(nextRunAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
                : ''}
              {!schedule.enabled ? ' · paused' : ''}
            </span>
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Run manually, or toggle on to run automatically.</p>
      )}
    </InspectorSection>
  );
}

function ChannelsSection({
  mailReady,
  slackReady,
  onMailChange,
  onSlackChange,
}: {
  mailReady: boolean;
  slackReady: boolean;
  onMailChange: (status: { configured: boolean }) => void;
  onSlackChange: (status: { configured: boolean }) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<'email' | 'slack' | null>(null);
  return (
    <section aria-label="Channels" className="border-t border-border/60 px-2 py-2">
      <div className="mb-1 flex min-h-6 items-center justify-between px-2.5">
        <h3 className="text-2xs font-medium text-muted-foreground select-none">Channels</h3>
      </div>

      <button
        type="button"
        aria-expanded={expanded === 'email'}
        onClick={() => {
          setExpanded((cur) => (cur === 'email' ? null : 'email'));
        }}
        className={ROW_BUTTON}
      >
        <MailIcon size={14} className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">Email</span>
        <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <span
            aria-hidden="true"
            className={cn('size-1.5 rounded-full', mailReady ? 'bg-success' : 'bg-muted-foreground/35')}
          />
          {mailReady ? 'Connected' : 'Set up'}
        </span>
        <ChevronDownIcon
          size={13}
          className={cn('shrink-0 text-muted-foreground transition-transform', expanded !== 'email' && '-rotate-90')}
        />
      </button>
      {expanded === 'email' ? (
        <div className="mx-1.5 mt-1 mb-2 rounded-xl border border-border/60 bg-background/60 p-3">
          <MailPanel onChange={onMailChange} />
        </div>
      ) : null}

      <button
        type="button"
        aria-expanded={expanded === 'slack'}
        onClick={() => {
          setExpanded((cur) => (cur === 'slack' ? null : 'slack'));
        }}
        className={ROW_BUTTON}
      >
        <MessageIcon size={14} className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">Slack</span>
        <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <span
            aria-hidden="true"
            className={cn('size-1.5 rounded-full', slackReady ? 'bg-success' : 'bg-muted-foreground/35')}
          />
          {slackReady ? 'Connected' : 'Set up'}
        </span>
        <ChevronDownIcon
          size={13}
          className={cn('shrink-0 text-muted-foreground transition-transform', expanded !== 'slack' && '-rotate-90')}
        />
      </button>
      {expanded === 'slack' ? (
        <div className="mx-1.5 mt-1 mb-1 rounded-xl border border-border/60 bg-background/60 p-3">
          <SlackPanel onChange={onSlackChange} />
        </div>
      ) : null}
    </section>
  );
}

function StepOutput({ run, nodeId }: { run: FlowRun | undefined; nodeId: string }): React.JSX.Element | null {
  const state = latestAttempt(run, nodeId);
  if (state === undefined) return null;
  const revision = run?.nodes.filter((item) => item.stepId === nodeId && item.batchIndex === state.batchIndex).indexOf(state) ?? 0;
  return (
    <div className="flex flex-col gap-2">
      {state.status === 'running' && state.taskId !== null ? <ScopedPendingApprovals taskId={state.taskId} /> : null}
      <div className="rounded-xl border border-border/70 bg-background/60 p-3">
        <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
          <span aria-hidden="true" className={cn('size-1.5 rounded-full', FLOW_STATUS_DOT[state.status])} />
          <span>
            {run?.status === 'running' ? 'Current run' : 'Last run'} · {FLOW_STATUS_TEXT[state.status]}
            {state.batchIndex !== undefined && state.batchTotal !== undefined ? ` · batch ${state.batchIndex}/${state.batchTotal}` : ''}
            {revision > 0 ? ` · revision ${revision}` : ''}
          </span>
        </p>
        {state.note !== '' ? <p className="mt-1.5 text-xs text-destructive-foreground">{state.note}</p> : null}
        {state.output !== '' ? (
          <div className="mt-2 max-h-56 overflow-y-auto text-xs leading-relaxed">
            <RunMarkdown text={state.output} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

type WatcherCheck = { status: string; summary: string; runId?: string };

function WatcherStatus({
  nodeId,
  state,
  canCheck,
  onCheck,
}: {
  nodeId: string;
  state: FlowWatcherState | undefined;
  canCheck: boolean;
  onCheck: FlowInspectorProps['onCheckWatcher'];
}): React.JSX.Element {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<WatcherCheck>();

  async function check(): Promise<void> {
    if (!canCheck || onCheck === undefined) return;
    setChecking(true);
    setResult(undefined);
    try {
      setResult(await onCheck(nodeId));
    } catch (err) {
      setResult({ status: 'error', summary: err instanceof Error ? err.message : String(err) });
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background/60 p-3 text-2xs text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <span>{state?.hasBaseline ? 'Baseline saved' : 'No baseline yet'}</span>
        <Button
          size="xs"
          variant="outline"
          disabled={!canCheck || onCheck === undefined || checking}
          onClick={() => {
            void check();
          }}
        >
          {checking ? <Spinner size={11} /> : <RotateIcon size={11} />}
          Check now
        </Button>
      </div>
      <dl className="grid grid-cols-[1fr_auto] gap-1">
        <dt>Last checked</dt>
        <dd>{state?.lastCheckedAt ? relativeTime(state.lastCheckedAt) : 'Never'}</dd>
        <dt>Last changed</dt>
        <dd>{state?.lastChangedAt ? relativeTime(state.lastChangedAt) : 'Never'}</dd>
      </dl>
      {state?.lastError ? <p className="break-words text-destructive-foreground">{state.lastError}</p> : null}
      <div role="status" className={cn('empty:hidden break-words', result?.status === 'error' && 'text-destructive-foreground')}>
        {result?.summary}
      </div>
    </div>
  );
}

export interface FlowInspectorProps {
  flow: AgentFlow | null;
  input: string;
  schedule: FlowSchedule | null;
  nodes: FlowNode[];
  edges: FlowEdge[];
  agents: SandboxAgent[];
  agentById: Map<string, SandboxAgent>;
  clis: AgentOption[];
  runs: FlowRun[];
  currentRun: FlowRun | undefined;
  dirty?: boolean;
  watcherStates?: FlowWatcherState[];
  onCheckWatcher?: (nodeId: string) => Promise<WatcherCheck | undefined>;
  selected: FlowSelection;
  mailReady: boolean;
  slackReady: boolean;
  floatingOverlay: boolean;
  statusOf: (nodeId: string) => FlowNodeStatus | undefined;
  onUpdateInput: (value: string) => void;
  onUpdateSchedule: (schedule: FlowSchedule | null) => void;
  onPatchNode: (id: string, patch: { [K in keyof FlowNode]?: FlowNode[K] | undefined }) => void;
  onRemoveNode: (id: string) => void;
  onSetEdgeWhen: (when: FlowBranch | undefined) => void;
  onRemoveEdge: (index: number) => void;
  onClearSelection: () => void;
  onCloseInspector: () => void;
  onOpenHistory: () => void;
  onMailChange: (status: { configured: boolean }) => void;
  onSlackChange: (status: { configured: boolean }) => void;
}

export function FlowInspector({
  flow,
  input,
  schedule,
  nodes,
  edges,
  agents,
  agentById,
  clis,
  runs,
  currentRun,
  dirty = false,
  watcherStates,
  onCheckWatcher,
  selected,
  mailReady,
  slackReady,
  floatingOverlay,
  statusOf,
  onUpdateInput,
  onUpdateSchedule,
  onPatchNode,
  onRemoveNode,
  onSetEdgeWhen,
  onRemoveEdge,
  onClearSelection,
  onCloseInspector,
  onOpenHistory,
  onMailChange,
  onSlackChange,
}: FlowInspectorProps): React.JSX.Element {
  const node = selected?.kind === 'node' ? nodes.find((item) => item.id === selected.id) : undefined;
  const selectedEdge = selected?.kind === 'edge' ? edges[selected.index] : undefined;
  const edgeSource = selectedEdge === undefined ? undefined : nodes.find((item) => item.id === selectedEdge.from);
  const edgeTarget = selectedEdge === undefined ? undefined : nodes.find((item) => item.id === selectedEdge.to);
  const branchable = edgeSource?.kind === 'reply' || edgeSource?.kind === 'review' || edgeSource?.kind === 'condition';

  const predecessors =
    node === undefined
      ? []
      : edges
          .filter((edge) => edge.to === node.id)
          .map((edge) => nodes.find((item) => item.id === edge.from))
          .filter((item): item is FlowNode => item !== undefined);

  const stepLabel = (item: FlowNode): string => flowStepLabel(item, agentById);

  const nodeAgent =
    node !== undefined && (node.kind === undefined || node.kind === 'agent')
      ? agentById.get(node.agentId)
      : undefined;
  const watcherState = node?.kind === 'watch' && flow !== null
    ? watcherStates?.find((state) => state.nodeId === node.id && state.url === node.watchUrl?.trim())
    : undefined;
  const canCheckWatcher = flow !== null && !dirty && Boolean(node?.watchUrl?.trim());

  return (
    <aside
      aria-label="Details"
      className={cn(
        'pointer-events-auto z-20 flex max-h-full w-[304px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-border/80 bg-card',
        floatingOverlay ? 'shadow-pop' : 'shadow-xs/5',
      )}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        {node !== undefined ? (
          <div className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-border/60 px-3.5 py-2.5">
              {node.kind === 'review' ? (
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                  <ListChecksIcon size={12} />
                </span>
              ) : node.kind === 'reply' ? (
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                  <MailIcon size={12} />
                </span>
              ) : node.kind === 'condition' ? (
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                  <ForkIcon size={12} />
                </span>
              ) : node.kind === 'delay' ? (
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                  <ClockIcon size={12} />
                </span>
              ) : node.kind === 'notify' ? (
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                  <MessageIcon size={12} />
                </span>
              ) : node.kind === 'watch' || node.kind === 'batch' ? (
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                  {node.kind === 'watch' ? <EyeIcon size={12} /> : <LayersIcon size={12} />}
                </span>
              ) : nodeAgent !== undefined ? (
                <AgentAvatar agent={nodeAgent} size={20} />
              ) : null}
              <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{stepLabel(node)}</h3>
              <button
                type="button"
                aria-label="Back to flow details"
                title="Back to flow details"
                onClick={onClearSelection}
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <XIcon size={13} />
              </button>
            </div>

            <section aria-label="Step" className="flex flex-col gap-3 px-3.5 py-3">
              {node.kind === 'watch' ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Pin a GitHub repo, job board, webpage, or JSON feed. Conductor polls the URL and runs this flow with newly added items.
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className={FIELD_LABEL}>Active</span>
                    <Switch
                      label="Watcher active"
                      checked={node.watchEnabled !== false}
                      onChange={(watchEnabled) => {
                        onPatchNode(node.id, { watchEnabled });
                      }}
                    />
                  </div>
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>URL</span>
                    <input
                      type="url"
                      className={inputClassName}
                      value={node.watchUrl ?? ''}
                      placeholder="https://github.com/SimplifyJobs/Summer2027-Internships"
                      onChange={(e) => {
                        onPatchNode(node.id, { watchUrl: e.target.value });
                      }}
                    />
                  </label>
                  <div className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Mode</span>
                    <MenuSelect
                      variant="box"
                      label="Watch mode"
                      value={node.watchMode ?? 'auto'}
                      onChange={(value) => {
                        onPatchNode(node.id, { watchMode: value as FlowWatchMode });
                      }}
                      options={[
                        { value: 'auto', label: 'Auto-detect' },
                        { value: 'github', label: 'GitHub repo / file' },
                        { value: 'webpage', label: 'Web page diff' },
                        { value: 'json', label: 'JSON feed' },
                      ]}
                    />
                  </div>
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Poll interval (minutes)</span>
                    <input
                      type="number"
                      min={1}
                      max={60 * 24}
                      className={cn(inputClassName, 'tabular-nums')}
                      value={node.watchIntervalMinutes ?? DEFAULT_WATCH_INTERVAL_MINUTES}
                      onChange={(e) => {
                        const minutes = Math.max(1, Math.min(60 * 24, Math.round(Number(e.target.value) || DEFAULT_WATCH_INTERVAL_MINUTES)));
                        onPatchNode(node.id, { watchIntervalMinutes: minutes });
                      }}
                    />
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: '5m', minutes: 5 },
                      { label: '15m', minutes: 15 },
                      { label: '30m', minutes: 30 },
                      { label: '1h', minutes: 60 },
                      { label: '6h', minutes: 360 },
                    ].map((preset) => (
                      <Button
                        key={preset.minutes}
                        size="xs"
                        variant={(node.watchIntervalMinutes ?? DEFAULT_WATCH_INTERVAL_MINUTES) === preset.minutes ? 'primary' : 'outline'}
                        onClick={() => {
                          onPatchNode(node.id, { watchIntervalMinutes: preset.minutes });
                        }}
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Change filter</span>
                    <input
                      className={cn(inputClassName, 'font-mono text-xs')}
                      value={node.watchFilter ?? ''}
                      placeholder="e.g. intern|backend (regex, optional)"
                      onChange={(e) => {
                        onPatchNode(node.id, { watchFilter: e.target.value });
                      }}
                    />
                  </label>
                  {watcherState !== undefined || canCheckWatcher ? (
                    <WatcherStatus
                      key={`${flow?.id}:${node.id}:${node.watchUrl?.trim()}`}
                      nodeId={node.id}
                      state={watcherState}
                      canCheck={canCheckWatcher}
                      onCheck={onCheckWatcher}
                    />
                  ) : null}
                </>
              ) : node.kind === 'batch' ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Splits the upstream agent’s output into small batches. Downstream steps run one batch at a time so each model handles fewer items.
                  </p>
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Batch size</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      className={cn(inputClassName, 'tabular-nums')}
                      value={node.batchSize ?? DEFAULT_BATCH_SIZE}
                      onChange={(e) => {
                        const batchSize = Math.max(1, Math.min(50, Math.round(Number(e.target.value) || DEFAULT_BATCH_SIZE)));
                        onPatchNode(node.id, { batchSize });
                      }}
                    />
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {[1, 3, 5, 10].map((batchSize) => (
                      <Button
                        key={batchSize}
                        size="xs"
                        variant={(node.batchSize ?? DEFAULT_BATCH_SIZE) === batchSize ? 'primary' : 'outline'}
                        onClick={() => {
                          onPatchNode(node.id, { batchSize });
                        }}
                      >
                        {batchSize}
                      </Button>
                    ))}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Input format</span>
                    <MenuSelect
                      variant="box"
                      label="Batch input format"
                      value={node.batchMode ?? 'auto'}
                      onChange={(value) => {
                        onPatchNode(node.id, { batchMode: value as FlowBatchMode });
                      }}
                      options={[
                        { value: 'auto', label: 'Auto-detect' },
                        { value: 'json', label: 'JSON array' },
                        { value: 'markdown', label: 'Markdown table or list' },
                        { value: 'lines', label: 'One item per line' },
                        { value: 'delimiter', label: 'Custom delimiter' },
                      ]}
                    />
                  </div>
                  {node.batchMode === 'delimiter' ? (
                    <label className="flex flex-col gap-1.5">
                      <span className={FIELD_LABEL}>Custom delimiter</span>
                      <input
                        className={cn(inputClassName, 'font-mono text-xs')}
                        value={node.batchDelimiter ?? ''}
                        placeholder="---"
                        onChange={(e) => {
                          onPatchNode(node.id, { batchDelimiter: e.target.value });
                        }}
                      />
                    </label>
                  ) : null}
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Max batches</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      className={cn(inputClassName, 'tabular-nums')}
                      value={node.maxBatches ?? DEFAULT_MAX_BATCHES}
                      onChange={(e) => {
                        const maxBatches = Math.max(1, Math.min(100, Math.round(Number(e.target.value) || DEFAULT_MAX_BATCHES)));
                        onPatchNode(node.id, { maxBatches });
                      }}
                    />
                  </label>
                  <div className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>On batch error</span>
                    <MenuSelect
                      variant="box"
                      label="On batch error"
                      value={node.onBatchError ?? 'continue'}
                      onChange={(value) => {
                        onPatchNode(node.id, { onBatchError: value as FlowBatchErrorPolicy });
                      }}
                      options={[
                        { value: 'continue', label: 'Continue remaining batches' },
                        { value: 'stop', label: 'Stop the flow' },
                      ]}
                    />
                  </div>
                  <p className="text-2xs leading-relaxed text-muted-foreground">
                    Downstream steps automatically receive the current batch. Prompts can use <code>{'{{batch}}'}</code>,{' '}
                    <code>{'{{batch_index}}'}</code>, and <code>{'{{batch_total}}'}</code>.
                  </p>
                </>
              ) : node.kind === 'condition' ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Tests the previous step’s output and continues down the matching arrow (<code className="font-mono text-2xs">match</code> or <code className="font-mono text-2xs">else</code>).
                  </p>
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Match pattern (regex or text)</span>
                    <input
                      className={cn(inputClassName, 'font-mono text-xs')}
                      value={node.condition ?? ''}
                      placeholder="Leave blank to check non-empty"
                      onChange={(e) => {
                        onPatchNode(node.id, { condition: e.target.value });
                      }}
                    />
                  </label>
                  <p className="text-2xs text-muted-foreground">
                    Click any arrow leaving this step to pick whether it follows <span className="font-mono">match</span> or <span className="font-mono">else</span>.
                  </p>
                </>
              ) : node.kind === 'delay' ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Pauses this flow before starting the next step, passing the previous step’s output through.
                  </p>
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Wait duration (minutes)</span>
                    <input
                      type="number"
                      min={1}
                      max={60 * 24 * 7}
                      className={cn(inputClassName, 'tabular-nums')}
                      value={node.waitMinutes ?? DEFAULT_DELAY_MINUTES}
                      onChange={(e) => {
                        const mins = Math.max(1, Math.min(60 * 24 * 7, Math.round(Number(e.target.value) || DEFAULT_DELAY_MINUTES)));
                        onPatchNode(node.id, { waitMinutes: mins });
                      }}
                    />
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: '5m', mins: 5 },
                      { label: '15m', mins: 15 },
                      { label: '30m', mins: 30 },
                      { label: '1h', mins: 60 },
                      { label: '6h', mins: 360 },
                      { label: '24h', mins: 1440 },
                    ].map((preset) => (
                      <Button
                        key={preset.mins}
                        size="xs"
                        variant={(node.waitMinutes ?? DEFAULT_DELAY_MINUTES) === preset.mins ? 'primary' : 'outline'}
                        onClick={() => {
                          onPatchNode(node.id, { waitMinutes: preset.mins });
                        }}
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                </>
              ) : node.kind === 'notify' ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Sends a direct Email or Slack message without running an agent turn. Keeps replies in the same workflow thread.
                  </p>
                  <div className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Channel</span>
                    <MenuSelect
                      variant="box"
                      label="Notification channel"
                      value={node.channel ?? 'auto'}
                      onChange={(value) => {
                        onPatchNode(node.id, { channel: value as 'auto' | 'email' | 'slack' });
                      }}
                      options={[
                        { value: 'auto', label: 'Auto (Email & Slack)' },
                        { value: 'email', label: 'Email only' },
                        { value: 'slack', label: 'Slack only' },
                      ]}
                    />
                  </div>
                  <label className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Subject (optional)</span>
                    <input
                      className={inputClassName}
                      value={node.subject ?? ''}
                      placeholder="e.g. Daily summary"
                      onChange={(e) => {
                        onPatchNode(node.id, { subject: e.target.value });
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={FIELD_LABEL}>Message</span>
                      <span className="font-mono text-3xs text-muted-foreground">{'{{previous}}'} · {'{{input}}'}</span>
                    </div>
                    <textarea
                      rows={4}
                      className={textareaClassName}
                      value={node.prompt}
                      placeholder="Leave blank to send the previous step’s output"
                      onChange={(e) => {
                        onPatchNode(node.id, { prompt: e.target.value });
                      }}
                    />
                  </label>
                </>
              ) : node.kind === 'reply' || node.kind === 'review' ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {node.kind === 'review'
                      ? 'Waits for your email or Slack feedback, confirms its action in the same thread, then routes the workflow.'
                      : 'Waits for your email or Slack reply in the workflow thread, then passes it on.'}
                  </p>
                  <div className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Channel</span>
                    <MenuSelect
                      variant="box"
                      label="Channel"
                      value={node.channel ?? 'auto'}
                      onChange={(value) => {
                        onPatchNode(node.id, { channel: value === 'auto' ? undefined : (value as 'email' | 'slack') });
                      }}
                      options={[
                        { value: 'auto', label: 'Email or Slack (auto)' },
                        { value: 'email', label: 'Email (AgentMail)' },
                        { value: 'slack', label: 'Slack thread' },
                      ]}
                    />
                  </div>
                  <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>Give up after (hours)</span>
                    <input
                      type="number"
                      min={1}
                      max={336}
                      aria-label="Hours to wait"
                      className={cn(inputClassName, 'w-20 tabular-nums')}
                      value={node.waitHours ?? DEFAULT_REPLY_HOURS}
                      onChange={(e) => {
                        onPatchNode(node.id, {
                          waitHours: Math.max(1, Math.round(Number(e.target.value)) || DEFAULT_REPLY_HOURS),
                        });
                      }}
                    />
                  </label>
                  {node.kind === 'review' ? (
                    <>
                      <div className="flex flex-col gap-1.5">
                        <span className={FIELD_LABEL}>Feedback routing</span>
                        <MenuSelect
                          variant="box"
                          label="Feedback routing CLI"
                          value={node.cli ?? ''}
                          onChange={(value) => {
                            onPatchNode(node.id, {
                              cli: value || undefined,
                              model: undefined,
                              effort: undefined,
                              loopTo: undefined,
                            });
                          }}
                          options={[
                            { value: '', label: 'Fixed target and keyword matching' },
                            ...clis
                              .filter((c) => !c.remote)
                              .map((c) => ({ value: c.id, label: c.name, disabled: !c.available })),
                          ]}
                        />
                        {node.cli !== undefined ? (
                          <>
                            <div className="[&>div]:flex-col [&>div]:items-stretch [&>div>div]:basis-auto">
                              <ModelEffortPicker
                                variant="box"
                                agentId={node.cli}
                                label="Feedback routing"
                                value={{
                                  ...(node.model !== undefined ? { model: node.model } : {}),
                                  ...(node.effort !== undefined ? { effort: node.effort } : {}),
                                }}
                                onChange={(choice) => {
                                  onPatchNode(node.id, { model: choice.model, effort: choice.effort });
                                }}
                              />
                            </div>
                            <p className="text-2xs leading-relaxed text-muted-foreground">
                              Reads the workflow and your feedback, then routes to the next step or an earlier step to revise.
                            </p>
                          </>
                        ) : null}
                      </div>

                      <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>Max revision rounds</span>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          aria-label="Revision rounds"
                          className={cn(inputClassName, 'w-20 tabular-nums')}
                          value={node.maxRounds ?? DEFAULT_MAX_ROUNDS}
                          onChange={(e) => {
                            onPatchNode(node.id, {
                              maxRounds: Math.min(10, Math.max(1, Math.round(Number(e.target.value)) || DEFAULT_MAX_ROUNDS)),
                            });
                          }}
                        />
                      </label>

                      <div className="flex flex-col gap-1.5">
                        <span className={FIELD_LABEL}>On timeout</span>
                        <MenuSelect
                          variant="box"
                          label="If no review comes"
                          value={node.onTimeout ?? 'fail'}
                          onChange={(value) => {
                            onPatchNode(node.id, { onTimeout: value as 'fail' | 'approve' });
                          }}
                          options={[
                            { value: 'fail', label: 'Fail the flow' },
                            { value: 'approve', label: 'Proceed as approved' },
                          ]}
                        />
                      </div>

                      {node.cli !== undefined ? null : predecessors.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          <span className={FIELD_LABEL}>Send work back to</span>
                          <MenuSelect
                            variant="box"
                            label="Send work back to"
                            value={node.loopTo ?? ''}
                            onChange={(value) => {
                              onPatchNode(node.id, { loopTo: value === '' ? undefined : value });
                            }}
                            options={[
                              { value: '', label: 'Nowhere — just decide' },
                              ...predecessors.map((item) => ({ value: item.id, label: stepLabel(item) })),
                            ]}
                          />
                        </div>
                      ) : (
                        <p className="text-2xs leading-relaxed text-muted-foreground">
                          Draw an arrow from the step you want reviewed into this one to send work back.
                        </p>
                      )}
                    </>
                  ) : null}

                  {(node.channel === 'email' && !mailReady) ||
                  (node.channel === 'slack' && !slackReady) ||
                  ((node.channel ?? 'auto') === 'auto' && !mailReady && !slackReady) ? (
                    <div className="flex flex-col gap-2.5">
                      <Alert tone="warning">
                        {node.channel === 'slack'
                          ? 'Slack isn’t connected yet, so this step can’t be answered. Connect your Slack bot below.'
                          : node.channel === 'email'
                            ? 'Email isn’t connected yet, so this step can’t be answered. Connect AgentMail below.'
                            : 'Connect Email (AgentMail) or Slack below so this step can receive your reply.'}
                      </Alert>
                      {node.channel !== 'slack' ? (
                        <div className="rounded-xl border border-border/60 bg-background/60 p-3">
                          <MailPanel onChange={onMailChange} />
                        </div>
                      ) : null}
                      {node.channel !== 'email' ? (
                        <div className="rounded-xl border border-border/60 bg-background/60 p-3">
                          <SlackPanel onChange={onSlackChange} />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <div className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Agent</span>
                    <MenuSelect
                      variant="box"
                      label="Agent"
                      value={node.agentId}
                      onChange={(value) => {
                        onPatchNode(node.id, { agentId: value });
                      }}
                      options={agents.map((agent) => ({
                        value: agent.id,
                        label: agent.name,
                        mark: <AgentAvatar agent={agent} size={16} />,
                      }))}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <span className={FIELD_LABEL}>Runs on</span>
                    <MenuSelect
                      variant="box"
                      label="CLI for this step"
                      value={node.cli ?? ''}
                      onChange={(value) => {
                        onPatchNode(node.id, {
                          cli: value === '' ? undefined : value,
                          model: undefined,
                          effort: undefined,
                        });
                      }}
                      options={[
                        {
                          value: '',
                          label: 'The agent’s own order',
                          hint:
                            (agentById.get(node.agentId)?.clis ?? [])
                              .map((id) => clis.find((c) => c.id === id)?.name ?? id)
                              .join(' → ') || 'none',
                        },
                        ...clis
                          .filter((c) => !c.remote)
                          .map((c) => ({
                            value: c.id,
                            label: c.name,
                            disabled: !c.available,
                            ...(c.available ? {} : { hint: 'not available' }),
                            mark: <AgentMark agentId={c.id} name={c.name} size={14} />,
                          })),
                      ]}
                    />
                    {(node.cli ?? agentById.get(node.agentId)?.clis[0]) !== undefined ? (
                      <div className="[&>div]:flex-col [&>div]:items-stretch [&>div>div]:basis-auto">
                        <ModelEffortPicker
                          variant="box"
                          agentId={(node.cli ?? agentById.get(node.agentId)?.clis[0])!}
                          label="Step model"
                          value={{
                            ...(node.model !== undefined ? { model: node.model } : {}),
                            ...(node.effort !== undefined ? { effort: node.effort } : {}),
                          }}
                          onChange={(choice) => {
                            onPatchNode(node.id, { model: choice.model, effort: choice.effort });
                          }}
                        />
                      </div>
                    ) : null}
                    <p className="text-2xs leading-relaxed text-muted-foreground">
                      {node.model === undefined && node.effort === undefined
                        ? 'Model and effort follow Auto or the agent’s default.'
                        : 'Overrides the agent’s default model for this step.'}
                    </p>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <span className={FIELD_LABEL}>Instructions</span>
                      <span className="font-mono text-3xs text-muted-foreground">{'{{input}}'}</span>
                    </div>
                    <textarea
                      aria-label="What this step does"
                      rows={6}
                      className={cn(textareaClassName, 'text-[13px] leading-relaxed')}
                      value={node.prompt}
                      placeholder="What should this agent do? Use {{input}} for the flow's input."
                      onChange={(e) => {
                        onPatchNode(node.id, { prompt: e.target.value });
                      }}
                    />
                  </div>
                </>
              )}

              {statusOf(node.id) !== undefined ? <StepOutput run={currentRun} nodeId={node.id} /> : null}
            </section>

            <div className="border-t border-border/60 px-2 py-2">
              <button
                type="button"
                onClick={() => {
                  onRemoveNode(node.id);
                }}
                className={cn(ROW_BUTTON, 'text-destructive-foreground hover:text-destructive-foreground')}
              >
                <TrashIcon size={14} className="shrink-0" />
                <span>Remove step</span>
              </button>
            </div>
          </div>
        ) : selected?.kind === 'edge' && selectedEdge !== undefined ? (
          <div className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-border/60 px-3.5 py-2.5">
              <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">Connection</h3>
              <button
                type="button"
                aria-label="Back to flow details"
                title="Back to flow details"
                onClick={onClearSelection}
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <XIcon size={13} />
              </button>
            </div>

            <section aria-label="Arrow" className="flex flex-col gap-3 px-3.5 py-3">
              {edgeSource !== undefined && edgeTarget !== undefined ? (
                <div className="flex items-center gap-1.5 rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs text-foreground/85">
                  <span className="min-w-0 truncate">{stepLabel(edgeSource)}</span>
                  <ArrowRightIcon size={12} className="shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">{stepLabel(edgeTarget)}</span>
                </div>
              ) : null}

              {branchable && edgeSource !== undefined ? (
                selectedEdge.when === undefined ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="self-start"
                    onClick={() => {
                      onSetEdgeWhen({
                        label: edgeSource.kind === 'review' ? 'approve' : edgeSource.kind === 'condition' ? 'match' : 'approved',
                      });
                    }}
                  >
                    {edgeSource.kind === 'condition' ? 'Branch on condition' : 'Branch on the reply'}
                  </Button>
                ) : (
                  <>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {edgeSource.kind === 'condition'
                        ? 'Only continues along this connection when the condition selects this branch.'
                        : 'Only continues along this connection when the reply matches.'}
                    </p>
                    {edgeSource.kind === 'review' ? (
                      <div className="flex flex-col gap-1.5">
                        <span className={FIELD_LABEL}>Continues on</span>
                        <MenuSelect
                          variant="box"
                          label="Continues on"
                          value={selectedEdge.when.label}
                          onChange={(value) => {
                            onSetEdgeWhen({ ...selectedEdge.when, label: value });
                          }}
                          options={[
                            { value: 'approve', label: 'approve — keep going' },
                            { value: 'revise', label: 'revise — send back' },
                          ]}
                        />
                      </div>
                    ) : edgeSource.kind === 'condition' ? (
                      <div className="flex flex-col gap-1.5">
                        <span className={FIELD_LABEL}>Continues on</span>
                        <MenuSelect
                          variant="box"
                          label="Continues on"
                          value={selectedEdge.when.label}
                          onChange={(value) => {
                            onSetEdgeWhen({ ...selectedEdge.when, label: value });
                          }}
                          options={[
                            { value: 'match', label: 'match — pattern matched' },
                            { value: 'else', label: 'else — did not match' },
                          ]}
                        />
                      </div>
                    ) : (
                      <label className="flex flex-col gap-1.5">
                        <span className={FIELD_LABEL}>Branch name</span>
                        <input
                          className={inputClassName}
                          value={selectedEdge.when.label}
                          placeholder="e.g. approved"
                          onChange={(e) => {
                            onSetEdgeWhen({ ...selectedEdge.when, label: e.target.value });
                          }}
                        />
                      </label>
                    )}
                    <label className="flex flex-col gap-1.5">
                      <span className={FIELD_LABEL}>Reply pattern</span>
                      <input
                        className={cn(inputClassName, 'font-mono text-xs')}
                        value={selectedEdge.when.match ?? ''}
                        placeholder={
                          edgeSource.kind === 'review' ? 'optional — verdicts decide' : 'e.g. approve|ship it'
                        }
                        onChange={(e) => {
                          const match = e.target.value;
                          onSetEdgeWhen(
                            match.trim() === ''
                              ? { label: selectedEdge.when!.label }
                              : { label: selectedEdge.when!.label, match },
                          );
                        }}
                      />
                    </label>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="self-start"
                      onClick={() => {
                        onSetEdgeWhen(undefined);
                      }}
                    >
                      Remove condition
                    </Button>
                  </>
                )
              ) : (
                <p className="text-xs text-muted-foreground">
                  Runs the target step as soon as the source step finishes.
                </p>
              )}
            </section>

            <div className="border-t border-border/60 px-2 py-2">
              <button
                type="button"
                onClick={() => {
                  onRemoveEdge(selected.index);
                }}
                className={cn(ROW_BUTTON, 'text-destructive-foreground hover:text-destructive-foreground')}
              >
                <TrashIcon size={14} className="shrink-0" />
                <span>Remove arrow</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col">
            {floatingOverlay ? (
              <div className="flex items-center justify-between border-b border-border/60 px-3.5 py-2">
                <span className="text-2xs font-medium text-muted-foreground">Flow details</span>
                <button
                  type="button"
                  aria-label="Close details"
                  onClick={onCloseInspector}
                  className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <XIcon size={13} />
                </button>
              </div>
            ) : null}

            <InspectorSection
              title="Input"
              aside={<span className="font-mono text-3xs text-muted-foreground">{'{{input}}'}</span>}
            >
              <textarea
                aria-label="Flow input"
                rows={5}
                className={cn(textareaClassName, 'text-[13px] leading-relaxed')}
                value={input}
                placeholder="Details for this run (e.g. roles or topics). Steps read it as {{input}}."
                onChange={(e) => {
                  onUpdateInput(e.target.value);
                }}
              />
            </InspectorSection>

            <ScheduleSection
              schedule={schedule}
              nextRunAt={flow?.nextRunAt ?? null}
              onChange={onUpdateSchedule}
            />

            <ChannelsSection
              mailReady={mailReady}
              slackReady={slackReady}
              onMailChange={onMailChange}
              onSlackChange={onSlackChange}
            />

            {flow !== null ? (
              <section aria-label="Runs" className="border-t border-border/60 px-2 py-2">
                <div className="mb-1 flex min-h-6 items-center justify-between px-2.5">
                  <h3 className="text-2xs font-medium text-muted-foreground select-none">Recent runs</h3>
                  {runs.length > 0 ? (
                    <button
                      type="button"
                      onClick={onOpenHistory}
                      className="cursor-pointer text-2xs text-muted-foreground transition-colors hover:text-foreground"
                    >
                      All
                    </button>
                  ) : null}
                </div>
                {runs.length === 0 ? (
                  <p className="px-2.5 py-1.5 text-xs text-muted-foreground">No runs yet.</p>
                ) : (
                  <ul className="m-0 flex list-none flex-col p-0">
                    {runs.slice(0, 5).map((run) => (
                      <li key={run.id}>
                        <button type="button" onClick={onOpenHistory} className={ROW_BUTTON}>
                          <span
                            className={cn(
                              'size-1.5 shrink-0 rounded-full',
                              run.status === 'running'
                                ? 'bg-info animate-status-pulse'
                                : run.status === 'done'
                                  ? 'bg-success'
                                  : 'bg-destructive',
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {run.status === 'running' ? 'Running' : run.status === 'done' ? 'Finished' : 'Failed'}
                            <span className="text-muted-foreground">
                              {' '}
                              · {run.trigger === 'watch' ? 'watched' : run.trigger === 'schedule' ? 'scheduled' : 'manual'}
                            </span>
                          </span>
                          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                            {relativeTime(run.startedAt)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
          </div>
        )}
      </div>
    </aside>
  );
}
