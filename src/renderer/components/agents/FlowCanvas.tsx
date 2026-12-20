import { useMemo } from 'react';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_DELAY_MINUTES,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_REPLY_HOURS,
  DEFAULT_WATCH_INTERVAL_MINUTES,
  type FlowEdge,
  type FlowNode,
  type FlowNodeStatus,
} from '@shared/agent-flows';
import type { SandboxAgent } from '@shared/sandbox-agents';
import { FLOW_TEMPLATES, type FlowTemplate } from '@shared/flow-templates';
import { cn } from '../../lib/cn';
import { AgentAvatar } from '../ui/AgentAvatar';
import { Button } from '../ui/primitives';
import {
  ClockIcon,
  EyeIcon,
  ForkIcon,
  LayersIcon,
  ListChecksIcon,
  MailIcon,
  MessageIcon,
  PlusIcon,
  SparklesIcon,
  Spinner,
  WorkflowIcon,
} from '../ui/icons';
import { MenuSelect } from '../ui/MenuSelect';

export const REPLY_STEP_ID = '__reply__';
export const REVIEW_STEP_ID = '__review__';
export const CONDITION_STEP_ID = '__condition__';
export const DELAY_STEP_ID = '__delay__';
export const NOTIFY_STEP_ID = '__notify__';
export const WATCH_STEP_ID = '__watch__';
export const BATCH_STEP_ID = '__batch__';
export const NODE_W = 244;
export const NODE_H = 96;

export const FLOW_STATUS_TEXT: Record<FlowNodeStatus, string> = {
  waiting: 'Waiting',
  running: 'Working',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const FLOW_STATUS_DOT: Record<FlowNodeStatus, string> = {
  waiting: 'bg-muted-foreground/40',
  running: 'bg-info animate-status-pulse',
  done: 'bg-success',
  failed: 'bg-destructive',
  skipped: 'bg-muted-foreground/30',
};

export type FlowSelection =
  | { kind: 'node'; id: string }
  | { kind: 'edge'; index: number }
  | null;

const edgePath = (from: { x: number; y: number }, to: { x: number; y: number }): string => {
  const bend = Math.max(44, Math.abs(to.x - from.x) / 2);
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`;
};

function shortWatchUrl(url: string): string {
  let label = url;
  try {
    const { host, pathname } = new URL(url);
    label = host === '' ? url : host + pathname.replace(/\/$/, '');
  } catch {
    // Keep the draft visible while the URL is being edited.
  }
  return label.length > 34 ? `${label.slice(0, 31)}...` : label;
}

interface FlowCanvasProps {
  canvasRef: React.RefObject<HTMLDivElement | null>;
  nodes: FlowNode[];
  edges: FlowEdge[];
  agents: SandboxAgent[];
  agentById: Map<string, SandboxAgent>;
  selected: FlowSelection;
  connecting: { from: string; x: number; y: number } | null;
  describe: string;
  drafting: boolean;
  statusOf: (nodeId: string) => FlowNodeStatus | undefined;
  onSelect: (selection: FlowSelection) => void;
  onDragNode: (event: React.PointerEvent, node: FlowNode) => void;
  onStartConnect: (event: React.PointerEvent, node: FlowNode) => void;
  onAddStep: (agentId: string) => void;
  onRemoveNode: (id: string) => void;
  onRemoveEdge: (index: number) => void;
  onDescribeChange: (value: string) => void;
  onBuildFromText: () => void;
  onStartFromTemplate: (template: FlowTemplate) => void;
}

export function FlowCanvas({
  canvasRef,
  nodes,
  edges,
  agents,
  agentById,
  selected,
  connecting,
  describe,
  drafting,
  statusOf,
  onSelect,
  onDragNode,
  onStartConnect,
  onAddStep,
  onRemoveNode,
  onRemoveEdge,
  onDescribeChange,
  onBuildFromText,
  onStartFromTemplate,
}: FlowCanvasProps): React.JSX.Element {
  const size = useMemo(
    () => ({
      w: Math.max(840, ...nodes.map((node) => node.x + NODE_W + 120)),
      h: Math.max(500, ...nodes.map((node) => node.y + NODE_H + 140)),
    }),
    [nodes],
  );

  const nodePos = (id: string): FlowNode | undefined => nodes.find((item) => item.id === id);
  const canBuild = !drafting && describe.trim().length >= 3 && agents.length > 0;

  return (
    <div
      className="relative min-w-0 flex-1 overflow-auto bg-background outline-none"
      aria-label="Flow canvas"
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onSelect(null);
      }}
      onKeyDown={(e) => {
        const tag = (e.target as HTMLElement).tagName;
        if (tag === 'TEXTAREA' || tag === 'INPUT') return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
          if (selected?.kind === 'node') onRemoveNode(selected.id);
          else if (selected?.kind === 'edge') onRemoveEdge(selected.index);
        } else if (e.key === 'Escape' && selected !== null) {
          onSelect(null);
        }
      }}
    >
      <div
        ref={canvasRef}
        className="relative min-h-full min-w-full"
        style={{
          width: nodes.length === 0 ? '100%' : size.w,
          height: nodes.length === 0 ? '100%' : size.h,
          backgroundImage:
            'radial-gradient(color-mix(in srgb, var(--color-muted-foreground) 16%, transparent) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) onSelect(null);
        }}
      >
        {nodes.length > 0 ? (
          <>
            <svg className="pointer-events-none absolute inset-0" width={size.w} height={size.h} aria-hidden="true">
              <defs>
                <marker
                  id="flow-arrow"
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d="M1 1.5 L9 5 L1 8.5 z" fill="currentColor" />
                </marker>
              </defs>
              {edges.map((edge, index) => {
                const a = nodePos(edge.from);
                const b = nodePos(edge.to);
                if (a === undefined || b === undefined) return null;
                const d = edgePath({ x: a.x + NODE_W, y: a.y + NODE_H / 2 }, { x: b.x, y: b.y + NODE_H / 2 });
                const isSelected = selected?.kind === 'edge' && selected.index === index;
                return (
                  <g
                    key={`${edge.from}-${edge.to}`}
                    className={cn(
                      'transition-colors',
                      isSelected ? 'text-foreground' : 'text-muted-foreground/45 hover:text-muted-foreground/80',
                    )}
                  >
                    <path
                      d={d}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={isSelected ? 1.75 : 1.25}
                      markerEnd="url(#flow-arrow)"
                    />
                    <path
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={16}
                      className="cursor-pointer"
                      style={{ pointerEvents: 'stroke' }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: 'edge', index });
                      }}
                    />
                  </g>
                );
              })}
              {connecting !== null && nodePos(connecting.from) !== undefined ? (
                <path
                  d={edgePath(
                    { x: nodePos(connecting.from)!.x + NODE_W, y: nodePos(connecting.from)!.y + NODE_H / 2 },
                    connecting,
                  )}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  className="text-foreground/70"
                />
              ) : null}
            </svg>

            {/* Branch condition labels rendered at each conditional edge midpoint */}
            {edges.map((edge, index) => {
              if (edge.when === undefined) return null;
              const a = nodePos(edge.from);
              const b = nodePos(edge.to);
              if (a === undefined || b === undefined) return null;
              const mx = (a.x + NODE_W + b.x) / 2;
              const my = (a.y + b.y + NODE_H) / 2;
              const isSelected = selected?.kind === 'edge' && selected.index === index;
              return (
                <button
                  key={`label-${edge.from}-${edge.to}`}
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onSelect({ kind: 'edge', index });
                  }}
                  style={{ left: mx, top: my - 16 }}
                  className={cn(
                    'absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border px-2 py-0.5 text-3xs font-medium leading-tight transition-colors',
                    isSelected
                      ? 'border-foreground/40 bg-surface-raised text-foreground'
                      : 'border-border/80 bg-card text-muted-foreground hover:border-border-strong hover:text-foreground',
                  )}
                >
                  {edge.when.label}
                </button>
              );
            })}

            {nodes.map((item) => {
              const isReply = item.kind === 'reply';
              const isReview = item.kind === 'review';
              const isCondition = item.kind === 'condition';
              const isDelay = item.kind === 'delay';
              const isNotify = item.kind === 'notify';
              const isWatch = item.kind === 'watch';
              const isBatch = item.kind === 'batch';
              const isBuiltIn = isReply || isReview || isCondition || isDelay || isNotify || isWatch || isBatch;
              const agent = isBuiltIn ? undefined : agentById.get(item.agentId);
              const status = statusOf(item.id);
              const isSelected = selected?.kind === 'node' && selected.id === item.id;
              const delayMins = item.waitMinutes ?? DEFAULT_DELAY_MINUTES;
              const delayText = delayMins >= 60 && delayMins % 60 === 0 ? `${delayMins / 60} h` : `${delayMins} min`;
              const watchUrl = item.watchUrl?.trim();
              const batchSize = item.batchSize ?? DEFAULT_BATCH_SIZE;
              const title = isReview
                ? 'Review my reply'
                : isReply
                  ? 'Wait for your reply'
                  : isCondition
                    ? 'Branch on output'
                    : isDelay
                      ? `Wait ${delayText}`
                      : isNotify
                        ? 'Send notification'
                        : isWatch
                          ? (item.watchEnabled === false ? 'Watch URL (paused)' : 'Watch URL')
                          : isBatch
                            ? 'Batch loader'
                            : agent?.name ?? 'Missing agent';
              const subtitle = isReview
                ? `Approve continues; send-back re-runs (up to ${item.maxRounds ?? DEFAULT_MAX_ROUNDS} rounds)`
                : isReply
                  ? `Pauses until you answer (up to ${item.waitHours ?? DEFAULT_REPLY_HOURS} h)`
                  : isCondition
                    ? (item.condition?.trim() ? `Matches /${item.condition.trim()}/i` : 'Checks if previous output is non-empty')
                    : isDelay
                      ? `Pauses the flow for ${delayText} before continuing`
                      : isNotify
                        ? (item.prompt.trim() || item.subject?.trim() || 'Sends previous step output via Email or Slack')
                        : isWatch
                          ? (watchUrl ? `${shortWatchUrl(watchUrl)} · every ${item.watchIntervalMinutes ?? DEFAULT_WATCH_INTERVAL_MINUTES}m` : 'Pin a URL or GitHub repo to watch')
                          : isBatch
                            ? `Runs ${batchSize} ${batchSize === 1 ? 'item' : 'items'} per batch · ${item.batchMode ?? 'auto'}`
                            : item.prompt.trim() === ''
                              ? 'Add instructions for this step'
                              : item.prompt;

              return (
                <div
                  key={item.id}
                  data-node-id={item.id}
                  onPointerDown={(e) => {
                    onDragNode(e, item);
                  }}
                  className={cn(
                    'group/node absolute flex cursor-grab touch-none select-none flex-col justify-between rounded-2xl border bg-card px-3.5 py-3 transition-colors active:cursor-grabbing',
                    isSelected
                      ? 'border-foreground/40 bg-surface-raised shadow-pop'
                      : 'border-border/80 hover:border-border-strong',
                    status === 'skipped' && 'opacity-55',
                  )}
                  style={{ left: item.x, top: item.y, width: NODE_W, height: NODE_H }}
                >
                  {!isWatch ? (
                    <span
                      data-handle
                      title="Receives work from previous steps"
                      className={cn(
                        'absolute top-1/2 -left-[5px] size-2.5 -translate-y-1/2 rounded-full border bg-background transition-colors',
                        isSelected ? 'border-foreground/50' : 'border-border-strong group-hover/node:border-muted-foreground',
                      )}
                    />
                  ) : null}
                  <span
                    data-handle
                    role="button"
                    aria-label={`Draw an arrow from ${title}`}
                    title="Drag to another step to connect"
                    onPointerDown={(e) => {
                      onStartConnect(e, item);
                    }}
                    className={cn(
                      'absolute top-1/2 -right-[5px] size-2.5 -translate-y-1/2 cursor-crosshair rounded-full border bg-background transition-all hover:scale-150 hover:border-foreground hover:bg-foreground',
                      isSelected ? 'border-foreground/60' : 'border-border-strong group-hover/node:border-muted-foreground',
                    )}
                  />

                  <div className="flex items-center gap-2">
                    {isReview ? (
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                        <ListChecksIcon size={12} />
                      </span>
                    ) : isReply ? (
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                        <MailIcon size={12} />
                      </span>
                    ) : isCondition ? (
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                        <ForkIcon size={12} />
                      </span>
                    ) : isDelay ? (
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                        <ClockIcon size={12} />
                      </span>
                    ) : isNotify ? (
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                        <MessageIcon size={12} />
                      </span>
                    ) : isWatch || isBatch ? (
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-muted-foreground">
                        {isWatch ? <EyeIcon size={12} /> : <LayersIcon size={12} />}
                      </span>
                    ) : agent !== undefined ? (
                      <AgentAvatar agent={agent} size={20} />
                    ) : (
                      <span className="size-5 shrink-0 rounded-md bg-muted" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{title}</span>
                    {status !== undefined ? (
                      <span
                        className={cn(
                          'flex shrink-0 items-center gap-1 text-2xs tabular-nums',
                          status === 'failed'
                            ? 'text-destructive-foreground'
                            : status === 'running'
                              ? 'text-info'
                              : 'text-muted-foreground',
                        )}
                      >
                        {status === 'running' ? (
                          <Spinner size={10} />
                        ) : (
                          <span aria-hidden="true" className={cn('size-1.5 rounded-full', FLOW_STATUS_DOT[status])} />
                        )}
                        {FLOW_STATUS_TEXT[status]}
                      </span>
                    ) : null}
                  </div>

                  <p className="line-clamp-2 text-xs leading-[1.45] text-muted-foreground">{subtitle}</p>
                </div>
              );
            })}
          </>
        ) : (
          <div
            className="flex min-h-full flex-col items-center justify-center px-6 py-10"
            onPointerDown={(e) => {
              e.stopPropagation();
            }}
          >
            <div className="flex w-full max-w-xl flex-col items-center gap-5">
              <div className="flex flex-col items-center gap-1.5 text-center">
                <span className="mb-1 flex size-9 items-center justify-center rounded-xl border border-border/80 bg-card text-muted-foreground">
                  <WorkflowIcon size={17} />
                </span>
                <h2 className="text-[15px] font-medium tracking-[-0.01em] text-foreground">Describe the flow you want</h2>
                <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                  Explain the routine in plain language and Conductor will wire the agents, handoffs, and review steps.
                </p>
              </div>

              <div className="composer-glass shadow-composer flex w-full flex-col rounded-2xl border border-border/80 bg-card transition-colors focus-within:border-border-strong">
                <textarea
                  aria-label="Describe the flow"
                  rows={4}
                  value={describe}
                  onChange={(e) => {
                    onDescribeChange(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canBuild) {
                      e.preventDefault();
                      onBuildFromText();
                    }
                  }}
                  placeholder="Every weekday at 9, have the researcher find new backend internships, tailor a resume for each, email me the list, and apply to the ones I approve."
                  className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/75"
                />
                <div className="flex items-center justify-between gap-2 px-3 pt-1 pb-2.5">
                  <span className="px-1 text-2xs text-muted-foreground/80">
                    {agents.length === 0 ? 'Create an agent first to build flows' : '⌘↵ to generate'}
                  </span>
                  <Button
                    size="sm"
                    variant={canBuild ? 'primary' : 'secondary'}
                    disabled={!canBuild}
                    onClick={onBuildFromText}
                    className={cn(!canBuild && 'bg-foreground/10 text-muted-foreground')}
                  >
                    {drafting ? <Spinner size={12} /> : <SparklesIcon size={12} />}
                    {drafting ? 'Building…' : 'Build flow'}
                  </Button>
                </div>
              </div>

              {FLOW_TEMPLATES.length > 0 ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <span className="text-2xs text-muted-foreground">Or start from</span>
                  {FLOW_TEMPLATES.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      disabled={agents.length === 0}
                      title={template.summary}
                      onClick={() => {
                        onStartFromTemplate(template);
                      }}
                      className="cursor-pointer rounded-full border border-border/75 bg-card px-3 py-1 text-xs font-medium text-foreground/85 transition-colors hover:border-border-strong hover:bg-surface-raised hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-45"
                    >
                      {template.title}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* Floating bottom-left step adder bar */}
      <div
        className={cn(
          'sticky bottom-3 left-3 z-10 inline-flex w-fit items-center gap-2 rounded-full border border-border/80 bg-card/95 p-1 shadow-pop backdrop-blur-md',
          nodes.length > 0 && 'pr-3',
        )}
      >
        <MenuSelect
          label="Add a step"
          value=""
          onChange={(value) => {
            if (value !== '') onAddStep(value);
          }}
          className="h-7 rounded-full bg-transparent text-foreground hover:bg-accent"
          options={[
            {
              value: '',
              label: agents.length === 0 ? 'Add control step' : 'Add step',
              mark: <PlusIcon size={13} />,
            },
            ...agents.map((agent) => ({
              value: agent.id,
              label: agent.name,
              mark: <AgentAvatar agent={agent} size={16} />,
            })),
            { value: WATCH_STEP_ID, label: 'Watch URL / GitHub', hint: 'Trigger when new items appear', mark: <EyeIcon size={13} /> },
            { value: BATCH_STEP_ID, label: 'Batch loader', hint: 'Loop downstream in small batches', mark: <LayersIcon size={13} /> },
            { value: CONDITION_STEP_ID, label: 'Branch on output', hint: 'Route by keyword or regex', mark: <ForkIcon size={13} /> },
            { value: DELAY_STEP_ID, label: 'Wait / Delay', hint: 'Pause before next step', mark: <ClockIcon size={13} /> },
            { value: NOTIFY_STEP_ID, label: 'Send notification', hint: 'Email or Slack message', mark: <MessageIcon size={13} /> },
            { value: REPLY_STEP_ID, label: 'Wait for my reply', hint: 'Pause for email or Slack', mark: <MailIcon size={13} /> },
            { value: REVIEW_STEP_ID, label: 'Review my reply', hint: 'Approve or send back', mark: <ListChecksIcon size={13} /> },
          ]}
        />
        {nodes.length > 0 ? (
          <span className="border-l border-border/60 pl-2 text-2xs text-muted-foreground tabular-nums">
            {nodes.length} {nodes.length === 1 ? 'step' : 'steps'}
            {edges.length > 0 ? ` · ${edges.length} ${edges.length === 1 ? 'link' : 'links'}` : ''}
          </span>
        ) : null}
      </div>
    </div>
  );
}
