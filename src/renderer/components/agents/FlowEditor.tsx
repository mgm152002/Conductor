import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_DELAY_MINUTES,
  DEFAULT_MAX_BATCHES,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_REPLY_HOURS,
  DEFAULT_WATCH_INTERVAL_MINUTES,
  flowProblem,
  FLOW_MAX_NODES,
  type AgentFlow,
  type FlowBranch,
  type FlowEdge,
  type FlowNode,
  type FlowNodeStatus,
  type FlowRun,
  type FlowSchedule,
  type FlowWatcherState,
} from '@shared/agent-flows';
import type { SandboxAgent } from '@shared/sandbox-agents';
import type { AgentOption } from '@shared/integrations-contract';
import { pickAgent, type FlowTemplate } from '@shared/flow-templates';
import { cn } from '../../lib/cn';
import { describeFlowActivity, flowStepLabel, latestAttempt } from '../../lib/flow-run-progress';
import { useHostContextStore } from '../../stores/host-context-store';
import { ActionPopover } from '../ui/ActionPopover';
import { DelegateToCloudButton } from '../phone/DelegateToCloudButton';
import { Alert, Button } from '../ui/primitives';
import {
  ClockIcon,
  GlobeIcon,
  MoreIcon,
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  Spinner,
  StopIcon,
  TrashIcon,
  WorkflowIcon,
} from '../ui/icons';
import { message } from './AgentDialog';
import { BATCH_STEP_ID, CONDITION_STEP_ID, DELAY_STEP_ID, FlowCanvas, NODE_W, NOTIFY_STEP_ID, REPLY_STEP_ID, REVIEW_STEP_ID, WATCH_STEP_ID, type FlowSelection } from './FlowCanvas';
import { FlowInspector } from './FlowInspector';

// The flow canvas: agent steps as cards, arrows between them. A step starts
// when every step pointing at it has finished. Flows run by hand or on a schedule.

const WIDE_EDITOR_PX = 880;

interface Draft {
  name: string;
  input: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  schedule: FlowSchedule | null;
}

const fromFlow = (flow: AgentFlow | null): Draft =>
  flow === null
    ? { name: 'New flow', input: '', nodes: [], edges: [], schedule: null }
    : { name: flow.name, input: flow.input, nodes: flow.nodes, edges: flow.edges, schedule: flow.schedule };

export function FlowEditor({
  flow,
  agents,
  sandboxRunning = false,
  onSaved,
  onDeleted,
  onOpenHistory,
}: {
  flow: AgentFlow | null;
  /** The sandbox this flow's steps share is up, so its browser can be watched. */
  sandboxRunning?: boolean;
  agents: SandboxAgent[];
  onSaved: (flow: AgentFlow) => void;
  onDeleted: () => void;
  onOpenHistory: () => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<Draft>(() => fromFlow(flow));
  const flowDelegated = useHostContextStore((s) => flow !== null && s.delegations[`flow:${flow.id}`] !== undefined);
  const [selected, setSelected] = useState<FlowSelection>(null);
  const [watcherStates, setWatcherStates] = useState<FlowWatcherState[]>([]);
  const [runs, setRuns] = useState<FlowRun[]>([]);
  const [runLoadError, setRunLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'run' | 'pause' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mailReady, setMailReady] = useState(false);
  const [slackReady, setSlackReady] = useState(false);
  const onMailChange = useCallback((status: { configured: boolean }) => {
    setMailReady(status.configured);
  }, []);
  const onSlackChange = useCallback((status: { configured: boolean }) => {
    setSlackReady(status.configured);
  }, []);
  const [clis, setClis] = useState<AgentOption[]>([]);
  const [describe, setDescribe] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [connecting, setConnecting] = useState<{ from: string; x: number; y: number } | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  const [inspectorOverride, setInspectorOverride] = useState<boolean | null>(null);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (el === null) return;
    const sync = (width: number): void => {
      setWide(width >= WIDE_EDITOR_PX);
    };
    sync(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry !== undefined) sync(entry.contentRect.width);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);

  const inspectorOpen = inspectorOverride ?? wide;

  const agentById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const saved = useMemo(() => JSON.stringify(fromFlow(flow)), [flow]);
  const dirty = JSON.stringify(draft) !== saved;
  const problem = flowProblem(draft.nodes, draft.edges);
  const activeRun = runs.find((run) => run.status === 'running' || run.status === 'paused');
  const live = activeRun?.status === 'running';
  const currentRun = activeRun ?? runs[0];
  const statusOf = (nodeId: string): FlowNodeStatus | undefined => latestAttempt(currentRun, nodeId)?.status;
  const activity = activeRun?.status === 'running' ? describeFlowActivity(activeRun, (step) => {
    const node = flow?.nodes.find((item) => item.id === step.stepId);
    return node === undefined ? 'Working on a step' : flowStepLabel(node, agentById);
  }) : undefined;
  const hasAutoTriggers = draft.schedule?.enabled === true || draft.nodes.some((node) => node.kind === 'watch' && node.watchEnabled !== false);

  const loadRuns = useCallback(async () => {
    if (flow === null) return;
    try {
      setRuns(await window.conductor.flows.runs(flow.id));
      setRunLoadError(null);
    } catch (err) {
      setRunLoadError(message(err));
    }
  }, [flow]);
  const loadWatcherStates = useCallback(async () => {
    if (flow === null) return;
    try {
      setWatcherStates(await window.conductor.flows.watcherStates(flow.id));
    } catch {
      /* refreshed on the next poll */
    }
  }, [flow]);
  useEffect(() => {
    void loadRuns();
    void loadWatcherStates();
  }, [loadRuns, loadWatcherStates]);
  useEffect(() => {
    void window.conductor.agents.list().then(setClis).catch(() => undefined);
  }, []);
  useEffect(() => {
    void window.conductor.mail
      .status()
      .then((status) => {
        setMailReady(status.configured);
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    void window.conductor.slack
      .status()
      .then((status) => {
        setSlackReady(status.configured);
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (flow === null) return undefined;
    const refresh = (): void => {
      void loadRuns();
      void loadWatcherStates();
    };
    const timer = window.setInterval(refresh, live ? 2_000 : 10_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [flow, live, loadRuns, loadWatcherStates]);

  const update = (patch: Partial<Draft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const patchNode = (id: string, patch: { [K in keyof FlowNode]?: FlowNode[K] | undefined }): void => {
    update({
      nodes: draft.nodes.map((node) => {
        if (node.id !== id) return node;
        const next: Record<string, unknown> = { ...node, ...patch };
        for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
        return next as unknown as FlowNode;
      }),
    });
  };

  const handleSelect = (next: FlowSelection): void => {
    setSelected(next);
    if (next !== null) setInspectorOverride(true);
    else if (!wide) setInspectorOverride(false);
  };

  function addStep(agentId: string): void {
    if (draft.nodes.length >= FLOW_MAX_NODES) {
      setError(`A flow can have up to ${FLOW_MAX_NODES} steps.`);
      return;
    }
    const last = draft.nodes[draft.nodes.length - 1];
    const review = agentId === REVIEW_STEP_ID;
    const reply = agentId === REPLY_STEP_ID;
    const condition = agentId === CONDITION_STEP_ID;
    const delay = agentId === DELAY_STEP_ID;
    const notify = agentId === NOTIFY_STEP_ID;
    const watch = agentId === WATCH_STEP_ID;
    const batch = agentId === BATCH_STEP_ID;
    const waits = reply || review;
    const builtIn = waits || condition || delay || notify || watch || batch;
    const kind: FlowNode['kind'] = review
      ? 'review'
      : reply
        ? 'reply'
        : condition
          ? 'condition'
          : delay
            ? 'delay'
            : notify
              ? 'notify'
              : watch
                ? 'watch'
                : batch
                  ? 'batch'
                  : 'agent';
    const node: FlowNode = {
      id: `step-${Math.random().toString(36).slice(2, 8)}`,
      kind,
      agentId: builtIn ? '' : agentId,
      ...(waits ? { waitHours: DEFAULT_REPLY_HOURS } : {}),
      ...(delay ? { waitMinutes: DEFAULT_DELAY_MINUTES } : {}),
      ...(condition ? { condition: '' } : {}),
      ...(notify ? { channel: 'auto' as const, subject: '' } : {}),
      ...(watch
        ? { watchUrl: '', watchMode: 'auto' as const, watchIntervalMinutes: DEFAULT_WATCH_INTERVAL_MINUTES, watchEnabled: true }
        : {}),
      ...(batch
        ? { batchSize: DEFAULT_BATCH_SIZE, batchMode: 'auto' as const, maxBatches: DEFAULT_MAX_BATCHES, onBatchError: 'continue' as const }
        : {}),
      ...(review
        ? {
            maxRounds: DEFAULT_MAX_ROUNDS,
            ...(clis.find((c) => c.available && !c.remote) !== undefined
              ? { cli: clis.find((c) => c.available && !c.remote)!.id }
              : {}),
          }
        : {}),
      prompt: '',
      x: last !== undefined && !watch ? last.x + NODE_W + 64 : 60,
      y: last !== undefined ? last.y + (watch ? 130 : 0) : 80,
    };
    update({
      nodes: [...draft.nodes, node],
      edges: last !== undefined && !watch ? [...draft.edges, { from: last.id, to: node.id }] : draft.edges,
    });
    handleSelect({ kind: 'node', id: node.id });
  }

  function removeNode(id: string): void {
    update({
      nodes: draft.nodes.filter((node) => node.id !== id),
      edges: draft.edges.filter((edge) => edge.from !== id && edge.to !== id),
    });
    setSelected(null);
  }

  function removeEdge(index: number): void {
    update({ edges: draft.edges.filter((_, i) => i !== index) });
    setSelected(null);
  }

  async function buildFromText(): Promise<void> {
    setDrafting(true);
    setError(null);
    try {
      const made = await window.conductor.flows.draft(describe);
      setDraft({
        name: made.name,
        input: made.input,
        nodes: made.nodes as FlowNode[],
        edges: made.edges,
        schedule: made.schedule,
      });
      setSelected(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setDrafting(false);
    }
  }

  function startFromTemplate(template: FlowTemplate): void {
    const picks = Object.fromEntries(
      template.roles.map((role) => [role.role, pickAgent(role, agents) ?? '']),
    ) as Record<'scraper' | 'tailor' | 'applier', string>;
    const made = template.build(picks);
    setDraft({
      name: made.name,
      input: made.input,
      nodes: made.nodes,
      edges: made.edges,
      schedule: made.schedule,
    });
    setSelected(null);
  }

  const point = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const element = canvas.current;
    const rect = element?.getBoundingClientRect();
    // The canvas is wider and taller than its viewport. Include the scroll
    // offset so dragging and connecting remain anchored after panning.
    const scroller = element?.parentElement;
    return {
      x: event.clientX - (rect?.left ?? 0) + (scroller?.scrollLeft ?? 0),
      y: event.clientY - (rect?.top ?? 0) + (scroller?.scrollTop ?? 0),
    };
  };

  const patchNodeLive = (id: string, x: number, y: number): void => {
    setDraft((current) => ({
      ...current,
      nodes: current.nodes.map((node) => (node.id === id ? { ...node, x, y } : node)),
    }));
  };

  function dragNode(event: React.PointerEvent, node: FlowNode): void {
    if (event.button !== 0 || (event.target as HTMLElement).closest('[data-handle]') !== null) return;
    event.preventDefault();
    handleSelect({ kind: 'node', id: node.id });
    const start = point(event);
    const origin = { x: node.x, y: node.y };
    const move = (e: PointerEvent): void => {
      const now = point(e);
      patchNodeLive(
        node.id,
        Math.max(0, Math.round(origin.x + now.x - start.x)),
        Math.max(0, Math.round(origin.y + now.y - start.y)),
      );
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function startConnect(event: React.PointerEvent, node: FlowNode): void {
    event.preventDefault();
    event.stopPropagation();
    const move = (e: PointerEvent): void => {
      setConnecting({ from: node.id, ...point(e) });
    };
    const up = (e: PointerEvent): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setConnecting(null);
      const target = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>(
        '[data-node-id]',
      )?.dataset['nodeId'];
      if (target === undefined || target === node.id) return;
      setDraft((current) => {
        if (current.edges.some((edge) => edge.from === node.id && edge.to === target)) return current;
        if (current.nodes.some((item) => item.id === target && item.kind === 'watch')) {
          setError('A watcher step starts the flow and cannot have incoming arrows.');
          return current;
        }
        const edges = [...current.edges, { from: node.id, to: target }];
        // Validate the graph while watcher URLs and filters are still being edited.
        const graphNodes = current.nodes.map((item) => item.kind === 'watch' ? { ...item, kind: undefined } : item);
        const problem = flowProblem(graphNodes, edges);
        if (problem !== undefined) {
          setError(problem);
          return current;
        }
        setError(null);
        return { ...current, edges };
      });
    };
    move(event.nativeEvent);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  const toInput = () => ({
    ...(flow !== null ? { id: flow.id } : {}),
    name: draft.name.trim() === '' ? 'Untitled flow' : draft.name.trim(),
    input: draft.input,
    nodes: draft.nodes,
    edges: draft.edges,
    schedule: draft.schedule,
  });

  async function save(): Promise<AgentFlow | undefined> {
    setBusy('save');
    setError(null);
    try {
      const next = await window.conductor.flows.save(toInput());
      onSaved(next);
      return next;
    } catch (err) {
      setError(message(err));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function stopRun(runId: string): Promise<void> {
    setError(null);
    try {
      await window.conductor.flows.stopRun(runId);
      await loadRuns();
    } catch (err) {
      setError(message(err));
    }
  }

  async function pauseRun(runId: string): Promise<void> {
    setBusy('pause');
    setError(null);
    try {
      await window.conductor.flows.pauseRun(runId);
      await loadRuns();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function resumeRun(runId: string): Promise<void> {
    setBusy('pause');
    setError(null);
    try {
      await window.conductor.flows.resumeRun(runId);
      await loadRuns();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function toggleFlowPaused(): Promise<void> {
    if (flow === null) return;
    setBusy('pause');
    setError(null);
    try {
      const updated = await window.conductor.flows.setPaused(flow.id, !flow.paused);
      onSaved(updated);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function runAgain(input: string): Promise<void> {
    if (flow === null) return;
    setBusy('run');
    setError(null);
    try {
      await window.conductor.flows.run(flow.id, input);
      await loadRuns();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  async function runNow(): Promise<void> {
    setBusy('run');
    setError(null);
    try {
      const target = dirty || flow === null ? await save() : flow;
      if (target === undefined) return;
      await window.conductor.flows.run(target.id);
      await loadRuns();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(null);
    }
  }

  /** Set (or clear) the branch condition on the selected arrow. */
  const setWhen = (when: FlowBranch | undefined): void => {
    if (selected?.kind !== 'edge') return;
    update({
      edges: draft.edges.map((edge, index) => {
        if (index !== selected.index) return edge;
        const next: FlowEdge = { from: edge.from, to: edge.to };
        if (when !== undefined) next.when = when;
        return next;
      }),
    });
  };

  const inspector = (
    <FlowInspector
      flow={flow}
      input={draft.input}
      schedule={draft.schedule}
      nodes={draft.nodes}
      edges={draft.edges}
      agents={agents}
      agentById={agentById}
      clis={clis}
      runs={runs}
      currentRun={currentRun}
      watcherStates={watcherStates}
      onCheckWatcher={async (nodeId) => {
        if (flow === null || dirty) return undefined;
        try {
          return await window.conductor.flows.checkWatcher(flow.id, nodeId);
        } finally {
          await Promise.all([loadWatcherStates(), loadRuns()]);
        }
      }}
      dirty={dirty}
      selected={selected}
      mailReady={mailReady}
      slackReady={slackReady}
      floatingOverlay={!wide}
      statusOf={statusOf}
      onUpdateInput={(value) => {
        update({ input: value });
      }}
      onUpdateSchedule={(schedule) => {
        update({ schedule });
      }}
      onPatchNode={patchNode}
      onRemoveNode={removeNode}
      onSetEdgeWhen={setWhen}
      onRemoveEdge={removeEdge}
      onClearSelection={() => {
        setSelected(null);
      }}
      onCloseInspector={() => {
        setInspectorOverride(false);
      }}
      onOpenHistory={onOpenHistory}
      onMailChange={onMailChange}
      onSlackChange={onSlackChange}
    />
  );

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col bg-background">
      <header className="window-header flex shrink-0 items-center gap-1.5 border-b border-border/60 px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
            <WorkflowIcon size={14} />
            <span className="hidden sm:inline">Flows</span>
          </span>
          <span className="hidden text-muted-foreground/45 sm:inline" aria-hidden="true">
            /
          </span>
          <input
            aria-label="Flow name"
            value={draft.name}
            maxLength={80}
            onChange={(e) => {
              update({ name: e.target.value });
            }}
            className="min-w-0 flex-1 truncate rounded-md bg-transparent px-1.5 py-0.5 text-[13px] font-medium text-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/70 focus-visible:ring-1 focus-visible:ring-ring"
          />
          {flow?.paused ? (
            <span className="hidden shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-3xs font-medium text-warning sm:inline">
              Paused
            </span>
          ) : null}
          {dirty ? (
            <span className="hidden shrink-0 rounded-full bg-muted px-2 py-0.5 text-3xs font-medium text-muted-foreground sm:inline">
              Unsaved
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {flow !== null ? (
            <DelegateToCloudButton align="right" target={{ kind: 'flow', flowId: flow.id, flowName: flow.name }} />
          ) : null}

          {flow !== null && sandboxRunning ? (
            <Button
              size="sm"
              variant="ghost"
              title={flowDelegated ? 'Watch the flow’s browser live on Cloud' : 'Watch the flow’s browser live'}
              onClick={() => {
                window.conductor.sandbox.openFlowViewer(flow.id).catch((err: unknown) => {
                  setError(
                    err instanceof Error
                      ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
                      : 'Could not open the sandbox',
                  );
                });
              }}
            >
              <GlobeIcon size={13} />
              Watch
            </Button>
          ) : null}

          <Button
            size="sm"
            variant={dirty ? 'outline' : 'ghost'}
            disabled={busy !== null || !dirty || draft.nodes.length === 0 || problem !== undefined}
            onClick={() => {
              void save();
            }}
          >
            {busy === 'save' ? <Spinner size={12} /> : null}
            {dirty ? 'Save' : 'Saved'}
          </Button>

          {flow !== null && (hasAutoTriggers || flow.paused) ? (
            <Button
              size="sm"
              variant={flow.paused ? 'outline' : 'ghost'}
              disabled={busy !== null}
              title={flow.paused ? 'Resume automatic schedule and watcher triggers' : 'Pause automatic schedule and watcher triggers'}
              onClick={() => {
                void toggleFlowPaused();
              }}
            >
              {flow.paused ? <PlayIcon size={12} /> : <PauseIcon size={12} />}
              {flow.paused ? 'Resume triggers' : 'Pause triggers'}
            </Button>
          ) : null}

          {activeRun !== undefined ? (
            <>
              {activeRun.status === 'paused' ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy !== null}
                  onClick={() => {
                    void resumeRun(activeRun.id);
                  }}
                >
                  {busy === 'pause' ? <Spinner size={12} /> : <PlayIcon size={12} />}
                  Resume
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => {
                    void pauseRun(activeRun.id);
                  }}
                >
                  {busy === 'pause' ? <Spinner size={12} /> : <PauseIcon size={12} />}
                  Pause
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => {
                  void stopRun(activeRun.id);
                }}
              >
                <StopIcon size={10} />
                Stop
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant={draft.nodes.length === 0 || problem !== undefined ? 'outline' : 'primary'}
              disabled={busy !== null || draft.nodes.length === 0 || problem !== undefined}
              onClick={() => {
                void runNow();
              }}
            >
              {busy === 'run' ? <Spinner size={12} /> : <PlayIcon size={12} />}
              Run now
            </Button>
          )}

          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Run history"
            title="Every run of your flows"
            onClick={onOpenHistory}
            className="size-7"
          >
            <ClockIcon size={14} />
          </Button>

          <ActionPopover label="Flow actions" trigger={<MoreIcon size={15} />}>
            <Button size="sm" variant="ghost" onClick={onOpenHistory}>
              <ClockIcon size={14} />
              Run history
            </Button>
            {flow !== null && currentRun !== undefined && activeRun === undefined ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null || dirty}
                title={dirty ? 'Save your changes first' : 'Run again with the input of the last run'}
                onClick={() => {
                  void runAgain(currentRun.input);
                }}
              >
                <PlayIcon size={14} />
                Run again
              </Button>
            ) : null}
            {flow !== null ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => {
                  void toggleFlowPaused();
                }}
              >
                {flow.paused ? <PlayIcon size={14} /> : <PauseIcon size={14} />}
                {flow.paused ? 'Resume triggers' : 'Pause triggers'}
              </Button>
            ) : null}
            {flow !== null ? (
              <Button
                size="sm"
                variant="ghost"
                aria-label="Delete flow"
                onClick={onDeleted}
                className="hover:text-destructive-foreground"
              >
                <TrashIcon size={14} />
                Delete flow
              </Button>
            ) : null}
          </ActionPopover>

          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={inspectorOpen ? 'Hide details' : 'Show details'}
            aria-pressed={inspectorOpen}
            title="Flow details"
            onClick={() => {
              setInspectorOverride(!inspectorOpen);
            }}
            className={cn('size-7', inspectorOpen && 'bg-accent text-foreground')}
          >
            <PanelRightIcon size={15} />
          </Button>
        </div>
      </header>

      {currentRun !== undefined || runLoadError !== null ? (
        <div role="status" className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border/60 px-4 py-2 text-xs">
          {runLoadError !== null ? (
            <span className="min-w-0 truncate text-destructive-foreground" title={runLoadError}>
              Could not refresh run status. {runLoadError}
            </span>
          ) : activity !== undefined ? (
            <>
              <Spinner size={12} className="shrink-0 text-info" />
              <span className="shrink-0 font-medium text-info">Running</span>
              <span className="min-w-0 truncate text-foreground" title={activity}>{activity}</span>
            </>
          ) : activeRun?.status === 'paused' ? (
            <>
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warning" />
              <span className="shrink-0 font-medium text-warning">Paused</span>
              <span className="min-w-0 truncate text-muted-foreground">
                Run paused — resume to continue from the interrupted step.
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">{currentRun?.status === 'done' ? 'Last run finished' : 'Last run failed or stopped'}</span>
          )}
        </div>
      ) : null}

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
      {problem !== undefined && draft.nodes.length > 0 ? (
        <div className="px-4 pt-3">
          <Alert tone="warning">{problem}</Alert>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        <FlowCanvas
          canvasRef={canvas}
          nodes={draft.nodes}
          edges={draft.edges}
          agents={agents}
          agentById={agentById}
          selected={selected}
          connecting={connecting}
          describe={describe}
          drafting={drafting}
          statusOf={statusOf}
          onSelect={handleSelect}
          onDragNode={dragNode}
          onStartConnect={startConnect}
          onAddStep={addStep}
          onRemoveNode={removeNode}
          onRemoveEdge={removeEdge}
          onDescribeChange={setDescribe}
          onBuildFromText={() => {
            void buildFromText();
          }}
          onStartFromTemplate={startFromTemplate}
        />

        {inspectorOpen && wide ? (
          <div className="flex max-h-full shrink-0 items-start bg-background p-3 pl-0">{inspector}</div>
        ) : null}

        {inspectorOpen && !wide ? (
          <div className="pointer-events-none absolute top-3 right-3 bottom-3 z-20 flex max-h-[calc(100%-24px)] items-start">
            <div className="flex max-h-full">{inspector}</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
