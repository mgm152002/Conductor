import { createPortal } from 'react-dom';
import { useUiStore } from '../stores';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AdapterRecord, DagWorkflow, WorkflowTestReport } from '@shared/domain';
import type { WorkflowHistoryRun } from '@shared/automation-contract';
import type { AgentFlow } from '@shared/agent-flows';
import type { SandboxAgent } from '@shared/sandbox-agents';
import { ScreenScaffold } from './ScreenScaffold';
import { useWorkspaces } from '../hooks/useWorkspaces';
import { cn } from '../lib/cn';
import { message } from '../components/automation/fields';
import { DelegateToCloudButton } from '../components/phone/DelegateToCloudButton';
import { MenuSelect } from '../components/ui/MenuSelect';
import { Alert, Badge, Button, Dialog } from '../components/ui/primitives';
import { CheckIcon, ClockIcon, ExternalLinkIcon, GitBranchIcon, HistoryIcon, ListChecksIcon, PauseIcon, PlayIcon, PlusIcon, WorkflowIcon } from '../components/ui/icons';
import { FlowEditor } from '../components/agents/FlowEditor';
import { FlowHistory } from '../components/agents/FlowHistory';
import { describeCron } from '../lib/flow-schedule';
import { WorkflowListPanel } from '../components/workflows/WorkflowListPanel';
import { WorkflowStepsEditor } from '../components/workflows/WorkflowStepsEditor';
import { WorkflowSettingsEditor } from '../components/workflows/WorkflowSettingsEditor';
import { WorkflowRunHistoryTab } from '../components/workflows/WorkflowRunHistoryTab';
import { WorkflowVersionsTab } from '../components/workflows/WorkflowVersionsTab';
import {
  buildWorkflowSaveInput,
  createExampleDraft,
  createStarterDraft,
  draftFingerprint,
  summarizeTriggers,
  workflowToDraft,
  type WorkflowDraft,
} from '../components/workflows/workflow-draft';

type EditorTab = 'steps' | 'settings' | 'run' | 'versions';
type WorkflowsView =
  | { kind: 'flow'; id: string | 'new' }
  | { kind: 'flow-history' }
  | { kind: 'pipeline' };
type AutomationSection = 'flows' | 'pipelines';

const TABS: ReadonlyArray<{ id: EditorTab; label: string }> = [
  { id: 'steps', label: 'Steps' },
  { id: 'settings', label: 'Settings' },
  { id: 'run', label: 'Run & History' },
  { id: 'versions', label: 'Versions' },
];

export function WorkflowsScreen(): React.JSX.Element {
  const slot = useUiStore((state) => state.sidebarSlot);
  const [flows, setFlows] = useState<AgentFlow[]>([]);
  const [sandboxAgents, setSandboxAgents] = useState<SandboxAgent[]>([]);
  const [view, setView] = useState<WorkflowsView>({ kind: 'pipeline' });
  const [section, setSection] = useState<AutomationSection>('pipelines');
  const [deletingFlow, setDeletingFlow] = useState<AgentFlow | null>(null);
  const lastFlowRef = useRef<string | undefined>(undefined);
  const [items, setItems] = useState<DagWorkflow[]>([]);
  const [adapters, setAdapters] = useState<AdapterRecord[]>([]);
  const [selected, setSelected] = useState<DagWorkflow | null>(null);
  const [versions, setVersions] = useState<DagWorkflow[]>([]);
  const [history, setHistory] = useState<WorkflowHistoryRun[]>([]);
  const [draft, setDraft] = useState<WorkflowDraft>(() => createStarterDraft());
  const [baseline, setBaseline] = useState<string>(() => draftFingerprint(createStarterDraft()));
  const [activeTab, setActiveTab] = useState<EditorTab>('steps');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testReport, setTestReport] = useState<WorkflowTestReport | null>(null);
  const [runWorkspace, setRunWorkspace] = useState('');
  const [taskId, setTaskId] = useState('');

  const userInteractedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const { workspaces, activeWorkspaceId, error: workspaceError } = useWorkspaces();
  const workspaceId = runWorkspace || activeWorkspaceId || workspaces[0]?.id || '';

  const dirty = useMemo(() => draftFingerprint(draft) !== baseline, [draft, baseline]);

  const [pendingChange, setPendingChange] = useState<(() => void) | null>(null);
  const changeDraft = (action: () => void): void => {
    if (dirty) setPendingChange(() => action);
    else action();
  };
  const openWorkflow = (workflow: DagWorkflow): void => {
    if (view.kind === 'pipeline' && workflow.workflowId === selected?.workflowId && workflow.version === selected.version) return;
    changeDraft(() => {
      setSection('pipelines');
      setView({ kind: 'pipeline' });
      void perform(() => loadWorkflow(workflow));
    });
  };
  const openFlow = (id: string | 'new'): void => {
    changeDraft(() => {
      userInteractedRef.current = true;
      setSection('flows');
      if (id !== 'new') lastFlowRef.current = id;
      setView({ kind: 'flow', id });
    });
  };
  const openFlowHistory = (): void => {
    changeDraft(() => {
      userInteractedRef.current = true;
      setSection('flows');
      setView({ kind: 'flow-history' });
    });
  };

  const latestVersion = useMemo(() => {
    if (!selected) return 0;
    return versions.reduce((max, item) => Math.max(max, item.version), selected.version);
  }, [selected, versions]);

  const visibleItems = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return items;
    return items.filter((workflow) => (
      workflow.name.toLowerCase().includes(trimmed)
      || workflow.steps.some((step) => step.id.toLowerCase().includes(trimmed) || step.description.toLowerCase().includes(trimmed))
    ));
  }, [items, query]);

  const loadWorkflow = useCallback(async (workflow: DagWorkflow) => {
    const seq = ++loadSeqRef.current;
    const nextDraft = workflowToDraft(workflow);
    setVersions([]);
    setHistory([]);
    setSelected(workflow);
    setDraft(nextDraft);
    setBaseline(draftFingerprint(nextDraft));
    setTestReport(null);
    setNotice('');
    setTaskId('');
    const [versionList, historyList] = await Promise.all([
      window.conductor.workflows.versions(workflow.workflowId),
      window.conductor.workflows.history(workflow.workflowId),
    ]);
    if (seq !== loadSeqRef.current) return;
    setVersions(versionList.length > 0 ? versionList : [workflow]);
    setHistory(historyList);
  }, []);

  const refresh = useCallback(async () => {
    const list = await window.conductor.workflows.list();
    setItems(list);
    return list;
  }, []);

  const perform = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let live = true;
    Promise.all([
      window.conductor.flows.list().catch(() => [] as AgentFlow[]),
      window.conductor.sandboxAgents.list().catch(() => [] as SandboxAgent[]),
      window.conductor.workflows.list(),
    ])
      .then(async ([flowList, agentList, list]) => {
        if (!live) return;
        setFlows(flowList);
        setSandboxAgents(agentList);
        setItems(list);
        if (!userInteractedRef.current) {
          if (flowList.length > 0) {
            lastFlowRef.current = flowList[0]!.id;
            setSection('flows');
            setView({ kind: 'flow', id: flowList[0]!.id });
          } else if (list[0]) {
            setView({ kind: 'pipeline' });
            await loadWorkflow(list[0]);
          } else {
            setSection('flows');
            setView({ kind: 'flow', id: 'new' });
          }
        }
      })
      .catch((err) => {
        if (live) setError(message(err));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [loadWorkflow]);

  useEffect(() => {
    let live = true;
    window.conductor.registry
      .listAdapters()
      .then((list) => {
        if (live) setAdapters(list);
      })
      .catch(() => {
        /* Editing saved definitions remains usable when capability discovery fails. */
      });
    return () => {
      live = false;
    };
  }, []);

  const startNewWorkflow = (): void => {
    userInteractedRef.current = true;
    loadSeqRef.current += 1;
    setSection('pipelines');
    setView({ kind: 'pipeline' });
    const starter = createStarterDraft();
    setSelected(null);
    setVersions([]);
    setHistory([]);
    setDraft(starter);
    setBaseline(draftFingerprint(starter));
    setActiveTab('steps');
    setError('');
    setNotice('');
    setTestReport(null);
    setTaskId('');
  };

  const startExampleWorkflow = (): void => {
    userInteractedRef.current = true;
    loadSeqRef.current += 1;
    const example = createExampleDraft();
    setSection('pipelines');
    setView({ kind: 'pipeline' });
    setSelected(null);
    setVersions([]);
    setHistory([]);
    setDraft(example);
    setBaseline(draftFingerprint(createStarterDraft()));
    setActiveTab('steps');
    setError('');
    setNotice('Example pipeline loaded. Review it, then save to create your first version.');
    setTestReport(null);
    setTaskId('');
  };

  const patchDraft = (patch: Partial<WorkflowDraft>): void => {
    userInteractedRef.current = true;
    setDraft((current) => ({ ...current, ...patch }));
    setNotice('');
  };

  const revertDraft = (): void => {
    if (!selected) return;
    const restored = workflowToDraft(selected);
    setDraft(restored);
    setBaseline(draftFingerprint(restored));
    setError('');
    setNotice('');
  };

  const save = async (): Promise<void> => {
    const input = buildWorkflowSaveInput(draft, selected?.workflowId);
    const saved = await window.conductor.workflows.save(input);
    await refresh();
    await loadWorkflow(saved);
    setNotice(`Saved version ${saved.version}. Previous versions are retained.`);
  };

  const execute = async (mode: 'start' | 'test'): Promise<void> => {
    if (!selected) return;
    const request = { workflowId: selected.workflowId, version: selected.version, workspaceId };
    if (mode === 'test') {
      setTestReport(await window.conductor.workflows.test(request));
    } else {
      const task = await window.conductor.workflows.start(request);
      setTaskId(task.id);
      setNotice(`Workflow version ${selected.version} started. Monitor its task for approvals and results.`);
    }
    setHistory(await window.conductor.workflows.history(selected.workflowId));
  };

  const toggleWorkflowPaused = async (): Promise<void> => {
    if (!selected) return;
    const nextPaused = !selected.paused;
    const updated = await window.conductor.workflows.setPaused({ workflowId: selected.workflowId, paused: nextPaused });
    await refresh();
    setSelected((current) => (current ? { ...current, paused: updated.paused ?? nextPaused } : current));
    setNotice(nextPaused ? 'Pipeline triggers paused.' : 'Pipeline triggers resumed.');
  };

  const pauseWorkflowRun = async (runTaskId: string): Promise<void> => {
    if (!selected) return;
    await window.conductor.workflows.pauseRun(runTaskId);
    setHistory(await window.conductor.workflows.history(selected.workflowId));
    setNotice('Pipeline run paused. Resume it from Run & History to continue.');
  };

  const resumeWorkflowRun = async (runTaskId: string): Promise<void> => {
    if (!selected) return;
    await window.conductor.workflows.resumeRun(runTaskId);
    setHistory(await window.conductor.workflows.history(selected.workflowId));
    setNotice('Pipeline run resumed.');
  };

  const viewingOlderVersion = selected !== null && selected.version < latestVersion;
  const triggerSummary = summarizeTriggers(draft.triggers);
  const tabCounts: Partial<Record<EditorTab, number>> = {
    steps: draft.steps.length,
    run: history.length,
    versions: versions.length,
  };

  const activeFlow = view.kind === 'flow' && view.id !== 'new'
    ? flows.find((item) => item.id === view.id) ?? null
    : null;

  const sidebarContent = (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="px-2 pt-2 pb-1">
        <div role="tablist" aria-label="Automation types" className="seg-control w-full">
          <button
            type="button"
            role="tab"
            aria-selected={section === 'flows'}
            tabIndex={section === 'flows' ? 0 : -1}
            className="seg-item min-w-0 flex-1 text-xs"
            data-active={section === 'flows'}
            onClick={() => openFlow(flows[0]?.id ?? 'new')}
          >
            <GitBranchIcon size={12} />
            Flows
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'pipelines'}
            tabIndex={section === 'pipelines' ? 0 : -1}
            className="seg-item min-w-0 flex-1 text-xs"
            data-active={section === 'pipelines'}
            onClick={() => { if (items[0]) openWorkflow(items[0]); else startNewWorkflow(); }}
          >
            <ListChecksIcon size={12} />
            Pipelines
          </button>
        </div>
      </div>
      {section === 'flows' ? <div className="px-2 pb-1">
        <div className="mb-1 flex items-center gap-1">
          <button
            type="button"
            onClick={openFlowHistory}
            aria-current={view.kind === 'flow-history' ? 'page' : undefined}
            className={cn('nav-row h-7 min-w-0 flex-1 gap-2 px-2 text-xs', view.kind === 'flow-history' && 'text-sidebar-foreground')}
          >
            <HistoryIcon size={13} />
            <span className="truncate">Run history</span>
          </button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => openFlow('new')}
            aria-label="New flow"
            title="New visual flow"
          >
            <PlusIcon size={12} />
            New
          </Button>
        </div>
        <h2 className="side-label mt-1 px-2 text-xs">
          <span className="flex-1">Flows</span>
          <span className="text-2xs tabular-nums">{flows.length}</span>
        </h2>
        {flows.length === 0 ? (
          <p className="px-2 py-1.5 text-2xs text-sidebar-muted-foreground">No saved visual flows yet.</p>
        ) : (
          <ul className="flex flex-col gap-px" aria-label="Visual flows">
            {flows.map((flow) => {
              const active = view.kind === 'flow' && view.id === flow.id;
              const scheduled = flow.schedule?.enabled === true;
              return (
                <li key={flow.id}>
                  <button
                    type="button"
                    onClick={() => openFlow(flow.id)}
                    aria-current={active ? 'page' : undefined}
                    title={flow.paused ? 'Triggers paused' : scheduled ? describeCron(flow.schedule!.cron) : undefined}
                    className={cn('nav-row h-8 gap-2 px-2', active && 'text-sidebar-foreground')}
                  >
                    <WorkflowIcon size={14} />
                    <span className="min-w-0 flex-1 truncate">{flow.name}</span>
                    {flow.paused ? (
                      <PauseIcon size={12} className="shrink-0 text-warning" />
                    ) : scheduled ? (
                      <ClockIcon size={12} className="shrink-0 text-sidebar-muted-foreground" />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div> : null}

      {section === 'pipelines' ? <div className="mt-1 flex min-h-0 flex-1 flex-col border-t border-sidebar-border/70">
        <WorkflowListPanel
          items={items}
          visible={visibleItems}
          selectedId={view.kind === 'pipeline' ? selected?.workflowId : undefined}
          query={query}
          loading={loading}
          busy={busy}
          onQueryChange={setQuery}
          onSelect={(workflow) => {
            userInteractedRef.current = true;
            openWorkflow(workflow);
          }}
          onCreate={() => changeDraft(startNewWorkflow)}
          onCreateExample={() => changeDraft(startExampleWorkflow)}
          onRefresh={() => {
            void perform(async () => {
              await refresh();
            });
          }}
        />
      </div> : null}
    </div>
  );

  const deleteFlowDialog = (
    <Dialog
      open={deletingFlow !== null}
      title={`Delete “${deletingFlow?.name ?? ''}”?`}
      description="Its steps and schedule will be removed. Past runs stay in history."
      onClose={() => setDeletingFlow(null)}
      footer={(
        <>
          <Button variant="ghost" onClick={() => setDeletingFlow(null)}>Cancel</Button>
          <Button
            variant="destructive"
            onClick={() => {
              const target = deletingFlow;
              setDeletingFlow(null);
              if (target === null) return;
              void window.conductor.flows.remove(target.id).then(() => {
                setFlows((current) => {
                  const next = current.filter((item) => item.id !== target.id);
                  if (next[0]) setView({ kind: 'flow', id: next[0].id });
                  else setView({ kind: 'flow', id: 'new' });
                  return next;
                });
              }).catch((err) => { setError(message(err)); });
            }}
          >
            Delete flow
          </Button>
        </>
      )}
    />
  );

  const discardDialog = (
    <Dialog
      open={pendingChange !== null}
      title="Discard unsaved changes?"
      description="Your edits to this workflow will be lost."
      onClose={() => setPendingChange(null)}
      footer={(
        <>
          <Button variant="ghost" onClick={() => setPendingChange(null)}>Keep editing</Button>
          <Button variant="destructive" onClick={() => { setPendingChange(null); pendingChange?.(); }}>Discard changes</Button>
        </>
      )}
    />
  );

  if (view.kind === 'flow') {
    return (
      <section data-screen="workflows" className="flex h-full min-h-0 flex-col bg-background">
        {slot && createPortal(sidebarContent, slot)}
        <FlowEditor
          key={view.id}
          flow={activeFlow}
          agents={sandboxAgents}
          onSaved={(saved) => {
            setFlows((current) => {
              const without = current.filter((item) => item.id !== saved.id);
              return [saved, ...without];
            });
            lastFlowRef.current = saved.id;
            setView({ kind: 'flow', id: saved.id });
          }}
          onDeleted={() => {
            if (activeFlow !== null) setDeletingFlow(activeFlow);
          }}
          onOpenHistory={openFlowHistory}
        />
        {deleteFlowDialog}
        {discardDialog}
      </section>
    );
  }

  if (view.kind === 'flow-history') {
    return (
      <section data-screen="workflows" className="flex h-full min-h-0 flex-col bg-background">
        {slot && createPortal(sidebarContent, slot)}
        <FlowHistory
          onOpenFlow={(id) => openFlow(id)}
          onBack={() => openFlow(lastFlowRef.current ?? flows[0]?.id ?? 'new')}
        />
        {deleteFlowDialog}
        {discardDialog}
      </section>
    );
  }

  return (
    <ScreenScaffold
      title="Pipelines"
      screen="workflows"
      layout="wide"
      icon={<WorkflowIcon size={16} />}
      actions={(
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => changeDraft(startNewWorkflow)}>
          <PlusIcon size={13} />
          New pipeline
        </Button>
      )}
    >
      <div className="min-w-0 text-foreground">
        {slot && createPortal(sidebarContent, slot)}

        <div className="min-w-0 space-y-3">
          {error ? (
            <Alert tone="destructive">
              <span className="whitespace-pre-wrap">{error}</span>
            </Alert>
          ) : null}

          {notice || taskId ? (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
              <div className="flex min-w-0 items-center gap-2 text-foreground">
                <CheckIcon size={13} className="shrink-0 text-success" />
                <span className="min-w-0 break-words">{notice || 'Workflow run started.'}</span>
              </div>
              {taskId ? (
                <Link
                  to="/active-tasks"
                  className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs text-primary hover:underline"
                >
                  <span>View active tasks · {taskId.slice(0, 8)}</span>
                  <ExternalLinkIcon size={11} />
                </Link>
              ) : null}
            </div>
          ) : null}

          <section
            aria-label="Workflow workspace"
            className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card"
          >
            {/* Editor header */}
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/75 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <input
                    aria-label="Workflow name"
                    maxLength={255}
                    disabled={busy}
                    value={draft.name}
                    placeholder="Name this workflow"
                    onChange={(event) => patchDraft({ name: event.target.value })}
                    className="-ml-1.5 min-w-0 max-w-full flex-none field-sizing-content truncate rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-semibold tracking-tight text-foreground placeholder:text-muted-foreground hover:border-border focus:border-ring focus:bg-background focus:outline-none"
                  />
                  {selected && versions.length <= 1 ? (
                    <span className="shrink-0 rounded-md border border-border/70 px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
                      v{selected.version}
                    </span>
                  ) : null}
                  {!selected ? <Badge tone="info">Draft</Badge> : null}
                  {selected?.paused ? <Badge tone="warning">Paused</Badge> : null}
                  {dirty ? <Badge tone="warning">Unsaved</Badge> : null}
                </div>
                <p className="mt-0.5 truncate text-2xs text-muted-foreground tabular-nums">
                  {selected
                    ? `${draft.steps.length} ${draft.steps.length === 1 ? 'step' : 'steps'} · ${triggerSummary}${viewingOlderVersion ? ` · latest v${latestVersion}` : ''}`
                    : `Not saved yet · ${draft.steps.length} ${draft.steps.length === 1 ? 'step' : 'steps'}`}
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {selected && versions.length > 1 ? (
                  <MenuSelect
                    variant="box"
                    className="h-7 w-auto min-w-15 justify-between gap-2 px-2.5"
                    label="Workflow version"
                    disabled={busy}
                    value={String(selected.version)}
                    onChange={(next) => {
                      const match = versions.find((item) => item.version === Number(next));
                      if (match) openWorkflow(match);
                    }}
                    options={[...versions]
                      .sort((a, b) => b.version - a.version)
                      .map((item) => ({
                        value: String(item.version),
                        label: `v${item.version}`,
                        hint: new Date(item.createdAt).toLocaleString(),
                      }))}
                  />
                ) : null}

                {selected ? (
                  <Button
                    variant={selected.paused ? 'outline' : 'ghost'}
                    size="sm"
                    disabled={busy}
                    title={selected.paused ? 'Resume pipeline triggers' : 'Pause pipeline triggers'}
                    onClick={() => void perform(toggleWorkflowPaused)}
                  >
                    {selected.paused ? <PlayIcon size={12} /> : <PauseIcon size={12} />}
                    {selected.paused ? 'Resume' : 'Pause'}
                  </Button>
                ) : null}

                {selected ? (
                  <DelegateToCloudButton
                    align="right"
                    target={{ kind: 'workflow', workflowId: selected.workflowId, workflowName: selected.name }}
                  />
                ) : null}

                {selected && dirty ? (
                  <Button variant="primary" size="sm" disabled={busy} onClick={() => void perform(save)}>
                    {busy ? 'Saving…' : `Save v${latestVersion + 1}`}
                  </Button>
                ) : null}

                {selected && activeTab !== 'run' ? (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => setActiveTab('run')}>
                    <PlayIcon size={12} />
                    Run
                  </Button>
                ) : null}
              </div>
            </header>

            {/* Underline tab navigation */}
            <div className="overflow-x-auto border-b border-border/75 px-2" role="tablist" aria-label="Workflow sections">
              <div className="flex min-w-max">
                {TABS.map((tab, index) => {
                  const active = activeTab === tab.id;
                  const count = tabCounts[tab.id];
                  const muted = !selected && (tab.id === 'run' || tab.id === 'versions');
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      id={`workflow-tab-${tab.id}`}
                      aria-selected={active}
                      aria-controls={`workflow-panel-${tab.id}`}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setActiveTab(tab.id)}
                      onKeyDown={(event) => {
                        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                        event.preventDefault();
                        const nextIndex = event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? TABS.length - 1
                            : (index + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
                        const nextTab = TABS[nextIndex];
                        if (!nextTab) return;
                        setActiveTab(nextTab.id);
                        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[nextIndex]?.focus();
                      }}
                      className={cn(
                        'relative inline-flex cursor-pointer items-center gap-1.5 px-3 py-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                        muted && !active && 'opacity-70',
                      )}
                    >
                      <span>{tab.label}</span>
                      {count !== undefined && count > 0 ? (
                        <span className="rounded bg-muted px-1 py-0.2 text-3xs text-muted-foreground tabular-nums">
                          {count}
                        </span>
                      ) : null}
                      {active ? (
                        <span className="absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-primary" aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active tab content */}
            {activeTab === 'steps' || activeTab === 'settings' ? (
              <form
                className="flex min-h-0 flex-1 flex-col"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void perform(save);
                }}
              >
                <div
                  role="tabpanel"
                  id={`workflow-panel-${activeTab}`}
                  aria-labelledby={`workflow-tab-${activeTab}`}
                  className="p-4"
                >
                  {activeTab === 'steps' ? (
                    <WorkflowStepsEditor
                      draft={draft}
                      adapters={adapters}
                      disabled={busy}
                      onChange={patchDraft}
                    />
                  ) : (
                    <WorkflowSettingsEditor
                      draft={draft}
                      disabled={busy}
                      onChange={patchDraft}
                      onReplaceDraft={(next) => {
                        userInteractedRef.current = true;
                        setDraft(next);
                        setNotice('Applied JSON to editor. Save to persist a new version.');
                      }}
                    />
                  )}
                </div>

                <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/75 bg-background/40 px-4 py-3">
                  <p className="text-2xs text-muted-foreground tabular-nums">
                    {selected
                      ? dirty
                        ? `Unsaved edits · saves as v${latestVersion + 1}`
                        : `Matches saved v${selected.version}`
                      : 'Saving creates v1.'}
                  </p>
                  <div className="flex items-center gap-2">
                    {selected && dirty ? (
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => changeDraft(revertDraft)}>
                        Revert
                      </Button>
                    ) : null}
                    <Button variant="primary" size="sm" type="submit" disabled={busy}>
                      {busy ? 'Saving…' : selected ? 'Save new version' : 'Create workflow'}
                    </Button>
                  </div>
                </footer>
              </form>
            ) : (
              <div
                role="tabpanel"
                id={`workflow-panel-${activeTab}`}
                aria-labelledby={`workflow-tab-${activeTab}`}
                className="p-4"
              >
                {activeTab === 'run' ? (
                  <WorkflowRunHistoryTab
                    selected={selected}
                    dirty={dirty}
                    workspaces={workspaces}
                    workspaceId={workspaceId}
                    workspaceError={workspaceError}
                    busy={busy}
                    testReport={testReport}
                    history={history}
                    onWorkspaceChange={setRunWorkspace}
                    onRun={() => void perform(() => execute('start'))}
                    onValidate={() => void perform(() => execute('test'))}
                    onPauseRun={(runTaskId) => void perform(() => pauseWorkflowRun(runTaskId))}
                    onResumeRun={(runTaskId) => void perform(() => resumeWorkflowRun(runTaskId))}
                    onRefreshHistory={() => {
                      if (!selected) return;
                      void perform(async () => {
                        setHistory(await window.conductor.workflows.history(selected.workflowId));
                      });
                    }}
                    onGoToSteps={() => setActiveTab('steps')}
                  />
                ) : (
                  <WorkflowVersionsTab
                    selected={selected}
                    versions={versions}
                    busy={busy}
                    onSelectVersion={openWorkflow}
                    onEditSteps={() => setActiveTab('steps')}
                    onGoToRun={() => setActiveTab('run')}
                  />
                )}
              </div>
            )}
          </section>
        </div>
      </div>
      {deleteFlowDialog}
      {discardDialog}
    </ScreenScaffold>
  );
}
