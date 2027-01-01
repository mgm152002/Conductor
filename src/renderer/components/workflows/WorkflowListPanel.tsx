import type { DagWorkflow } from '@shared/domain';
import { cn } from '../../lib/cn';
import { Button, EmptyState, inputClassName } from '../ui/primitives';
import { PauseIcon, PlusIcon, RotateIcon, SearchIcon, Spinner, WorkflowIcon, XIcon } from '../ui/icons';
import { summarizeTriggers } from './workflow-draft';

export interface WorkflowListPanelProps {
  items: DagWorkflow[];
  visible: DagWorkflow[];
  selectedId: string | undefined;
  query: string;
  loading: boolean;
  busy: boolean;
  onQueryChange: (query: string) => void;
  onSelect: (workflow: DagWorkflow) => void;
  onCreate: () => void;
  onCreateExample: () => void;
  onRefresh: () => void;
}

export function WorkflowListPanel({
  items,
  visible,
  selectedId,
  query,
  loading,
  busy,
  onQueryChange,
  onSelect,
  onCreate,
  onCreateExample,
  onRefresh,
}: WorkflowListPanelProps): React.JSX.Element {
  return (
    <aside
      aria-label="Saved workflows"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="side-label mt-1.5 gap-1 px-2">
        <h2 className="min-w-0 flex-1 truncate pl-2 text-xs">Pipelines</h2>
        <span className="text-2xs tabular-nums">
          {loading ? '…' : query.trim() ? `${visible.length}/${items.length}` : items.length}
        </span>
        <div className="flex shrink-0 items-center">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh workflows"
            title="Refresh workflows"
            disabled={loading || busy}
            onClick={onRefresh}
          >
            <RotateIcon size={13} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="New workflow"
            title="New workflow"
            disabled={busy}
            onClick={onCreate}
          >
            <PlusIcon size={14} />
          </Button>
        </div>
      </header>

      {items.length > 3 || query !== '' ? (
        <div className="px-2.5 py-1">
          <label className="relative block">
            <span className="sr-only">Filter workflows</span>
            <SearchIcon size={13} className="pointer-events-none absolute inset-y-0 left-2.5 my-auto text-muted-foreground" />
            <input
              type="search"
              aria-label="Filter workflows"
              placeholder="Search workflows"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              className={cn(inputClassName, 'h-7 pr-7 pl-7 text-xs')}
            />
            {query !== '' ? (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => onQueryChange('')}
                className="absolute inset-y-0 right-1.5 my-auto inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <XIcon size={12} />
              </button>
            ) : null}
          </label>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-1">
        {loading ? (
          <div role="status" className="flex items-center justify-center gap-2 px-3 py-8 text-xs text-muted-foreground">
            <Spinner size={14} />
            <span>Loading workflows…</span>
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<WorkflowIcon size={18} />}
            title="No workflows yet"
            description="Define reusable multi-step pipelines with dependencies and approval gates."
          >
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" size="xs" onClick={onCreateExample} disabled={busy}>
                <WorkflowIcon size={12} />
                Use example
              </Button>
              <Button variant="outline" size="xs" onClick={onCreate} disabled={busy}>
                <PlusIcon size={12} />
                Start blank
              </Button>
            </div>
          </EmptyState>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
            <p className="text-xs text-muted-foreground">No workflow matches “{query.trim()}”.</p>
            <Button variant="outline" size="xs" onClick={() => onQueryChange('')}>
              Clear search
            </Button>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-1" aria-label="Workflow list">
            {visible.map((workflow) => {
              const active = selectedId === workflow.workflowId;
              const triggerText = summarizeTriggers(workflow.triggers);
              return (
                <li key={workflow.workflowId} className="min-w-0">
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    disabled={busy}
                    onClick={() => onSelect(workflow)}
                    className={cn(
                      'group flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50',
                      active
                        ? 'bg-sidebar-row-active text-sidebar-foreground'
                        : 'text-sidebar-foreground/90 hover:bg-sidebar-row-hover',
                    )}
                  >
                    <div className="flex min-w-0 items-baseline justify-between gap-2">
                      <span className={cn('min-w-0 flex-1 truncate text-[13px] leading-snug', active ? 'font-medium text-foreground' : 'font-normal text-foreground/90')}>
                        {workflow.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground tabular-nums">
                        {workflow.paused ? <PauseIcon size={11} className="text-warning" aria-label="Paused" /> : null}
                        <span>v{workflow.version}</span>
                      </span>
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                      <span className="shrink-0 tabular-nums">
                        {workflow.steps.length} {workflow.steps.length === 1 ? 'step' : 'steps'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="min-w-0 truncate">{triggerText}</span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
