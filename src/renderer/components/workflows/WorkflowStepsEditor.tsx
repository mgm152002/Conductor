import { ActionPopover } from '../ui/ActionPopover';
import { useMemo, useState } from 'react';
import type { AdapterRecord, PermissionRequirementKind } from '@shared/domain';
import { cn } from '../../lib/cn';
import { MenuSelect, type MenuOption } from '../ui/MenuSelect';
import { Badge, Button, Switch, inputClassName } from '../ui/primitives';
import {
  ArrowUpIcon,
  MoreIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  PlusIcon,
  ShieldCheckIcon,
  TrashIcon,
} from '../ui/icons';
import {
  PERMISSION_KINDS,
  RECOVERY_KINDS,
  countStepAdvancedOptions,
  createEmptyStep,
  flattenCapabilities,
  nextStepId,
  nextUid,
  type CapabilityChoice,
  type StepDraft,
  type WorkflowDraft,
} from './workflow-draft';

const CUSTOM_CAPABILITY = '__custom__';

interface WorkflowStepsEditorProps {
  draft: WorkflowDraft;
  adapters: AdapterRecord[];
  disabled: boolean;
  onChange: (patch: Partial<WorkflowDraft>) => void;
}

const stepActionClass = 'flex cursor-pointer items-center hover:bg-accent focus-visible:bg-accent disabled:cursor-default disabled:opacity-40';

function StepDependencyChips({
  label,
  selectedIds,
  candidates,
  disabled,
  emptyLabel,
  onToggle,
  onRemove,
}: {
  label: string;
  selectedIds: string[];
  candidates: StepDraft[];
  disabled: boolean;
  emptyLabel: string;
  onToggle: (stepId: string) => void;
  onRemove: (stepId: string) => void;
}): React.JSX.Element {
  const candidateIds = new Set(candidates.map((step) => step.id.trim()).filter(Boolean));
  const unknownIds = selectedIds.filter((id) => !candidateIds.has(id));

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-2xs font-medium text-muted-foreground">{label}</span>
      {candidates.length === 0 && unknownIds.length === 0 ? (
        <p className="flex min-h-8 items-center rounded-lg border border-dashed border-border/80 px-2.5 text-xs text-muted-foreground">
          {emptyLabel}
        </p>
      ) : (
        <div className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-lg border border-input/75 bg-background/40 px-2 py-1">
          {candidates.map((candidate) => {
            const candidateId = candidate.id.trim();
            if (!candidateId) return null;
            const active = selectedIds.includes(candidateId);
            return (
              <button
                key={candidate.uid}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                onClick={() => onToggle(candidateId)}
                className={cn(
                  'inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-2xs transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
                  active
                    ? 'border-primary/45 bg-primary/12 text-primary'
                    : 'border-border bg-card text-muted-foreground hover:border-border-strong hover:text-foreground',
                )}
              >
                <span className="truncate">{candidateId}</span>
              </button>
            );
          })}
          {unknownIds.map((id) => (
            <button
              key={id}
              type="button"
              disabled={disabled}
              title="Referenced step ID is not defined in this workflow; click to remove"
              onClick={() => onRemove(id)}
              className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 font-mono text-2xs text-warning hover:bg-warning/16"
            >
              <span className="truncate">{id}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CapabilityPicker({
  value,
  choices,
  disabled,
  stepLabel,
  onChange,
}: {
  value: string;
  choices: CapabilityChoice[];
  disabled: boolean;
  stepLabel: string;
  onChange: (next: string) => void;
}): React.JSX.Element {
  const uniqueIds = useMemo(() => {
    const map = new Map<string, CapabilityChoice[]>();
    for (const choice of choices) {
      const existing = map.get(choice.id) ?? [];
      existing.push(choice);
      map.set(choice.id, existing);
    }
    return map;
  }, [choices]);

  const known = uniqueIds.has(value);
  const [customMode, setCustomMode] = useState(!known && choices.length > 0);
  const showCustomInput = choices.length === 0 || customMode || !known;

  const options = useMemo<MenuOption[]>(() => {
    const list: MenuOption[] = [];
    for (const [id, entries] of uniqueIds.entries()) {
      const providers = entries
        .map((entry) => `${entry.adapterName}${entry.available ? '' : ' (unavailable)'}`)
        .join(', ');
      list.push({ value: id, label: id, hint: providers });
    }
    list.push({ value: CUSTOM_CAPABILITY, label: 'Custom capability…', hint: 'Type any capability identifier' });
    return list;
  }, [uniqueIds]);

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-2xs font-medium text-muted-foreground">Capability</span>
      {choices.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <MenuSelect
            variant="box"
            className="justify-between"
            searchable={options.length > 5}
            label={`${stepLabel} capability`}
            disabled={disabled}
            value={known && !customMode ? value : CUSTOM_CAPABILITY}
            options={options}
            onChange={(next) => {
              if (next === CUSTOM_CAPABILITY) {
                setCustomMode(true);
              } else {
                setCustomMode(false);
                onChange(next);
              }
            }}
          />
          {showCustomInput ? (
            <input
              type="text"
              aria-label={`${stepLabel} custom capability`}
              disabled={disabled}
              value={value}
              placeholder="e.g. objective.fulfill"
              onChange={(event) => onChange(event.target.value)}
              className={cn(inputClassName, 'h-7 font-mono text-xs')}
            />
          ) : null}
        </div>
      ) : (
        <input
          type="text"
          aria-label={`${stepLabel} capability`}
          disabled={disabled}
          value={value}
          placeholder="e.g. objective.fulfill"
          onChange={(event) => onChange(event.target.value)}
          className={cn(inputClassName, 'font-mono text-xs')}
        />
      )}
    </div>
  );
}

function StepCard({
  step,
  index,
  total,
  allSteps,
  capabilities,
  disabled,
  expanded,
  onToggleExpand,
  onUpdate,
  onRenameId,
  onMove,
  onDuplicate,
  onRemove,
}: {
  step: StepDraft;
  index: number;
  total: number;
  allSteps: StepDraft[];
  capabilities: CapabilityChoice[];
  disabled: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onUpdate: (patch: Partial<StepDraft>) => void;
  onRenameId: (nextId: string) => void;
  onMove: (delta: -1 | 1) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}): React.JSX.Element {
  const otherSteps = allSteps.filter((candidate) => candidate.uid !== step.uid);
  const advancedCount = countStepAdvancedOptions(step);
  const stepLabel = step.id.trim() || `Step ${index + 1}`;

  const toggleInList = (list: string[], id: string): string[] =>
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

  const hasSavedOnlyFeatures = step.policyEnabled || step.loopEnabled || step.branchEnabled || (step.errorRecoveryKind !== 'inherit' && step.errorRecoveryKind !== 'abort');

  return (
    <article
      aria-label={`Step ${index + 1}: ${stepLabel}`}
      className="rounded-xl border border-border bg-card transition-colors"
    >
      {/* Compact step header */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-2xs font-semibold text-muted-foreground tabular-nums">
          {index + 1}
        </span>
        <label className="flex min-w-0 flex-1 items-center gap-1.5 sm:max-w-[13rem]">
          <span className="sr-only">Step ID</span>
          <input
            type="text"
            aria-label={`Step ${index + 1} ID`}
            disabled={disabled}
            value={step.id}
            placeholder={`step-${index + 1}`}
            onChange={(event) => onRenameId(event.target.value)}
            className="h-6 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 font-mono text-xs font-medium text-foreground outline-none hover:border-border focus-visible:border-ring focus-visible:bg-background"
          />
        </label>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            aria-pressed={step.requiresApproval}
            onClick={() => onUpdate({ requiresApproval: !step.requiresApproval })}
            title="Require user approval before running this step"
            className={cn(
              'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-2xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
              step.requiresApproval
                ? 'border-warning/35 bg-warning/10 text-warning'
                : 'border-border/80 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <ShieldCheckIcon size={12} />
            <span>{step.requiresApproval ? 'Approval on' : 'Auto'}</span>
          </button>

          <Button
            variant="ghost"
            size="xs"
            disabled={disabled}
            aria-expanded={expanded}
            onClick={onToggleExpand}
            className={cn('text-2xs', expanded && 'bg-accent text-foreground')}
          >
            {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
            <span>Advanced</span>
            {advancedCount > 0 ? <Badge tone="primary" className="h-4 min-w-4 px-1 text-3xs tabular-nums">{advancedCount}</Badge> : null}
          </Button>

          <ActionPopover label={`Actions for ${stepLabel}`} trigger={<MoreIcon size={14} />}>
            <button className={stepActionClass} type="button" disabled={disabled || index === 0} onClick={() => onMove(-1)}>
              <ArrowUpIcon size={13} /> Move up
            </button>
            <button className={stepActionClass} type="button" disabled={disabled || index === total - 1} onClick={() => onMove(1)}>
              <ArrowUpIcon size={13} className="rotate-180" /> Move down
            </button>
            <button className={stepActionClass} type="button" disabled={disabled || total >= 500} onClick={onDuplicate}>
              <CopyIcon size={13} /> Duplicate step
            </button>
            <button className={stepActionClass} type="button" disabled={disabled || total <= 1} onClick={onRemove}>
              <TrashIcon size={13} /> Remove step
            </button>
          </ActionPopover>
        </div>
      </div>

      {/* Primary task-oriented step fields */}
      <div className="space-y-2.5 px-3 py-2.5">
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className="text-2xs font-medium text-muted-foreground">Instruction</span>
          <input
            type="text"
            aria-label={`${stepLabel} description`}
            disabled={disabled}
            required
            value={step.description}
            placeholder="Describe what this step should accomplish…"
            onChange={(event) => onUpdate({ description: event.target.value })}
            className={cn(inputClassName, 'text-[13px]')}
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <CapabilityPicker
            value={step.requiredCapability}
            choices={capabilities}
            disabled={disabled}
            stepLabel={stepLabel}
            onChange={(requiredCapability) => onUpdate({ requiredCapability })}
          />
          <StepDependencyChips
            label="Depends on"
            selectedIds={step.dependsOn}
            candidates={otherSteps}
            disabled={disabled}
            emptyLabel="Runs immediately (add another step to link)"
            onToggle={(id) => onUpdate({ dependsOn: toggleInList(step.dependsOn, id) })}
            onRemove={(id) => onUpdate({ dependsOn: step.dependsOn.filter((item) => item !== id) })}
          />
        </div>
      </div>

      {/* Secondary per-step advanced configuration */}
      {expanded ? (
        <div className="space-y-4 border-t border-border/75 bg-muted/20 px-3.5 py-3.5">
          {hasSavedOnlyFeatures ? (
            <p className="rounded-lg border border-border/75 bg-background/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
              Loops, branches, retry policies, and non-abort recovery are saved in the workflow definition; execution currently runs dependency steps with abort recovery.
            </p>
          ) : null}

          {/* Required permissions */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-medium text-foreground">Required permissions</h4>
                <p className="text-2xs text-muted-foreground">Optional capabilities and scopes checked before execution.</p>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={disabled}
                onClick={() => onUpdate({
                  requiredPermissions: [...step.requiredPermissions, { kind: 'filesystem_read', scope: '' }],
                })}
              >
                <PlusIcon size={12} />
                Add permission
              </Button>
            </div>
            {step.requiredPermissions.length > 0 ? (
              <div className="space-y-1.5">
                {step.requiredPermissions.map((permission, permIndex) => (
                  <div key={permIndex} className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto]">
                    <MenuSelect
                      variant="box"
                      className="justify-between"
                      label={`Permission ${permIndex + 1} kind`}
                      disabled={disabled}
                      value={permission.kind}
                      options={PERMISSION_KINDS.map((item) => ({ value: item.value, label: item.label }))}
                      onChange={(kind) => {
                        const next = step.requiredPermissions.map((item, idx) => (
                          idx === permIndex ? { ...item, kind: kind as PermissionRequirementKind } : item
                        ));
                        onUpdate({ requiredPermissions: next });
                      }}
                    />
                    <input
                      type="text"
                      aria-label={`Permission ${permIndex + 1} scope`}
                      disabled={disabled}
                      placeholder="Optional scope, e.g. /project"
                      value={permission.scope ?? ''}
                      onChange={(event) => {
                        const scope = event.target.value;
                        const next = step.requiredPermissions.map((item, idx) => (
                          idx === permIndex ? { ...item, scope } : item
                        ));
                        onUpdate({ requiredPermissions: next });
                      }}
                      className={cn(inputClassName, 'font-mono text-xs')}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove permission ${permIndex + 1}`}
                      disabled={disabled}
                      onClick={() => onUpdate({
                        requiredPermissions: step.requiredPermissions.filter((_, idx) => idx !== permIndex),
                      })}
                    >
                      <TrashIcon size={13} />
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Retry & timeout policy */}
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="text-xs font-medium text-foreground">Retry & timeout policy</h4>
                <p className="text-2xs text-muted-foreground">Override attempt retries (0–100) and per-attempt timeout.</p>
              </div>
              <Switch
                label={`Enable retry policy for ${stepLabel}`}
                disabled={disabled}
                checked={step.policyEnabled}
                onChange={(policyEnabled) => onUpdate({ policyEnabled })}
              />
            </div>
            {step.policyEnabled ? (
              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">Max retries</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    disabled={disabled}
                    value={step.maxRetries}
                    onChange={(event) => onUpdate({ maxRetries: event.target.value })}
                    className={cn(inputClassName, 'tabular-nums')}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">Timeout (ms)</span>
                  <input
                    type="number"
                    min={1}
                    max={3600000}
                    disabled={disabled}
                    value={step.timeoutMs}
                    onChange={(event) => onUpdate({ timeoutMs: event.target.value })}
                    className={cn(inputClassName, 'tabular-nums')}
                  />
                </label>
              </div>
            ) : null}
          </div>

          {/* Bounded loop */}
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="text-xs font-medium text-foreground">Bounded loop</h4>
                <p className="text-2xs text-muted-foreground">Repeat this step while a condition holds, up to a strict limit.</p>
              </div>
              <Switch
                label={`Enable loop for ${stepLabel}`}
                disabled={disabled}
                checked={step.loopEnabled}
                onChange={(loopEnabled) => onUpdate({ loopEnabled })}
              />
            </div>
            {step.loopEnabled ? (
              <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_9rem]">
                <label className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">Continue while</span>
                  <input
                    type="text"
                    disabled={disabled}
                    placeholder="e.g. needs_retry"
                    value={step.continueWhile}
                    onChange={(event) => onUpdate({ continueWhile: event.target.value })}
                    className={cn(inputClassName, 'font-mono text-xs')}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">Max iterations</span>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    disabled={disabled}
                    value={step.maxIterations}
                    onChange={(event) => onUpdate({ maxIterations: event.target.value })}
                    className={cn(inputClassName, 'tabular-nums')}
                  />
                </label>
              </div>
            ) : null}
          </div>

          {/* Conditional branch */}
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="text-xs font-medium text-foreground">Conditional branch</h4>
                <p className="text-2xs text-muted-foreground">Gate downstream steps based on a boolean variable in run scope.</p>
              </div>
              <Switch
                label={`Enable branch for ${stepLabel}`}
                disabled={disabled}
                checked={step.branchEnabled}
                onChange={(branchEnabled) => onUpdate({ branchEnabled })}
              />
            </div>
            {step.branchEnabled ? (
              <div className="space-y-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-2xs text-muted-foreground">Boolean expression</span>
                  <input
                    type="text"
                    disabled={disabled}
                    placeholder="e.g. approved"
                    value={step.branchExpression}
                    onChange={(event) => onUpdate({ branchExpression: event.target.value })}
                    className={cn(inputClassName, 'font-mono text-xs')}
                  />
                </label>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <StepDependencyChips
                    label="When true"
                    selectedIds={step.whenTrue}
                    candidates={otherSteps}
                    disabled={disabled}
                    emptyLabel="Add another step to target"
                    onToggle={(id) => onUpdate({ whenTrue: toggleInList(step.whenTrue, id) })}
                    onRemove={(id) => onUpdate({ whenTrue: step.whenTrue.filter((item) => item !== id) })}
                  />
                  <StepDependencyChips
                    label="When false"
                    selectedIds={step.whenFalse}
                    candidates={otherSteps}
                    disabled={disabled}
                    emptyLabel="Add another step to target"
                    onToggle={(id) => onUpdate({ whenFalse: toggleInList(step.whenFalse, id) })}
                    onRemove={(id) => onUpdate({ whenFalse: step.whenFalse.filter((item) => item !== id) })}
                  />
                </div>
              </div>
            ) : null}
          </div>

          {/* Per-step error recovery */}
          <div className="space-y-2 border-t border-border/60 pt-3">
            <div>
              <h4 className="text-xs font-medium text-foreground">Error recovery override</h4>
              <p className="text-2xs text-muted-foreground">Defaults to the workflow-level recovery policy.</p>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <MenuSelect
                variant="box"
                className="justify-between"
                label={`${stepLabel} error recovery`}
                disabled={disabled}
                value={step.errorRecoveryKind}
                options={[
                  { value: 'inherit', label: 'Inherit workflow default' },
                  ...RECOVERY_KINDS.map((item) => ({ value: item.value, label: item.label, hint: item.hint })),
                ]}
                onChange={(next) => onUpdate({ errorRecoveryKind: next as StepDraft['errorRecoveryKind'] })}
              />
              {step.errorRecoveryKind === 'compensate' ? (
                <input
                  type="text"
                  aria-label={`${stepLabel} compensation step`}
                  disabled={disabled}
                  placeholder="Compensation step ID"
                  value={step.compensateWith}
                  onChange={(event) => onUpdate({ compensateWith: event.target.value })}
                  className={cn(inputClassName, 'font-mono text-xs')}
                />
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}

export function WorkflowStepsEditor({
  draft,
  adapters,
  disabled,
  onChange,
}: WorkflowStepsEditorProps): React.JSX.Element {
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [showCapabilities, setShowCapabilities] = useState(false);

  const capabilities = useMemo(() => flattenCapabilities(adapters), [adapters]);
  const approvalCount = draft.steps.filter((step) => step.requiresApproval).length;

  const updateStep = (uid: string, patch: Partial<StepDraft>): void => {
    onChange({
      steps: draft.steps.map((step) => (step.uid === uid ? { ...step, ...patch } : step)),
    });
  };

  const renameStepId = (uid: string, previousId: string, nextId: string): void => {
    const prevTrimmed = previousId.trim();
    const nextTrimmed = nextId.trim();
    onChange({
      steps: draft.steps.map((step) => {
        if (step.uid === uid) return { ...step, id: nextId };
        if (!prevTrimmed || !nextTrimmed || prevTrimmed === nextTrimmed) return step;
        const replaceId = (list: string[]): string[] => list.map((item) => (item === prevTrimmed ? nextTrimmed : item));
        return {
          ...step,
          dependsOn: replaceId(step.dependsOn),
          whenTrue: replaceId(step.whenTrue),
          whenFalse: replaceId(step.whenFalse),
          compensateWith: step.compensateWith === prevTrimmed ? nextTrimmed : step.compensateWith,
        };
      }),
      ...(prevTrimmed && nextTrimmed && draft.compensateWith === prevTrimmed ? { compensateWith: nextTrimmed } : {}),
    });
  };

  const moveStep = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= draft.steps.length) return;
    const next = [...draft.steps];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    onChange({ steps: next });
  };

  const duplicateStep = (step: StepDraft, index: number): void => {
    if (draft.steps.length >= 500) return;
    const copy: StepDraft = {
      ...step,
      uid: nextUid('step'),
      id: nextStepId(draft.steps),
      dependsOn: [...step.dependsOn],
      requiredPermissions: step.requiredPermissions.map((perm) => ({ ...perm })),
      whenTrue: [...step.whenTrue],
      whenFalse: [...step.whenFalse],
    };
    const next = [...draft.steps];
    next.splice(index + 1, 0, copy);
    onChange({ steps: next });
  };

  const removeStep = (uid: string, removedId: string): void => {
    if (draft.steps.length <= 1) return;
    const trimmed = removedId.trim();
    onChange({
      steps: draft.steps
        .filter((step) => step.uid !== uid)
        .map((step) => ({
          ...step,
          dependsOn: step.dependsOn.filter((dep) => dep !== trimmed),
          whenTrue: step.whenTrue.filter((dep) => dep !== trimmed),
          whenFalse: step.whenFalse.filter((dep) => dep !== trimmed),
        })),
    });
  };

  const addStep = (): void => {
    if (draft.steps.length >= 500) return;
    const lastStep = draft.steps[draft.steps.length - 1];
    const defaultCapability = capabilities.find((choice) => choice.available)?.id ?? capabilities[0]?.id ?? 'objective.fulfill';
    const next = createEmptyStep(
      draft.steps.length + 1,
      defaultCapability,
      lastStep?.id.trim() ? [lastStep.id.trim()] : [],
    );
    next.id = nextStepId(draft.steps);
    onChange({ steps: [...draft.steps, next] });
  };

  return (
    <div className="space-y-4">
      {/* Step pipeline */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">Steps{approvalCount > 0 ? <span className="ml-2 font-normal text-muted-foreground">{approvalCount} requiring approval</span> : null}</h3>
            <p className="text-2xs text-muted-foreground">
              Each step starts when its dependencies finish.
            </p>
          </div>
          <Button variant="outline" size="xs" disabled={disabled || draft.steps.length >= 500} onClick={addStep}>
            <PlusIcon size={12} />
            Add step
          </Button>
        </div>

        <div className="space-y-2.5">
          {draft.steps.map((step, index) => (
            <StepCard
              key={step.uid}
              step={step}
              index={index}
              total={draft.steps.length}
              allSteps={draft.steps}
              capabilities={capabilities}
              disabled={disabled}
              expanded={expandedSteps[step.uid] === true}
              onToggleExpand={() => setExpandedSteps((prev) => ({ ...prev, [step.uid]: !prev[step.uid] }))}
              onUpdate={(patch) => updateStep(step.uid, patch)}
              onRenameId={(nextId) => renameStepId(step.uid, step.id, nextId)}
              onMove={(delta) => moveStep(index, delta)}
              onDuplicate={() => duplicateStep(step, index)}
              onRemove={() => removeStep(step.uid, step.id)}
            />
          ))}
        </div>
      </div>

      {/* Registered capabilities reference */}
      <section className="rounded-xl border border-border/75 bg-background/40">
        <button
          type="button"
          aria-expanded={showCapabilities}
          onClick={() => setShowCapabilities((open) => !open)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
        >
          <span className="flex items-center gap-1.5">
            {showCapabilities ? <ChevronDownIcon size={13} className="text-muted-foreground" /> : <ChevronRightIcon size={13} className="text-muted-foreground" />}
            Registered capabilities
          </span>
          <span className="text-2xs text-muted-foreground tabular-nums">
            {capabilities.length === 0 ? 'None connected' : `${capabilities.length} available`}
          </span>
        </button>
        {showCapabilities ? (
          <div className="border-t border-border/60 px-3.5 py-2.5">
            {capabilities.length === 0 ? (
              <p className="text-xs text-muted-foreground">No capabilities discovered yet. Connect an agent in Connections first, or type a custom capability ID directly.</p>
            ) : (
              <ul className="divide-y divide-border/50 text-xs">
                {capabilities.map((cap) => (
                  <li key={`${cap.adapterId}-${cap.id}`} className="flex flex-wrap items-center justify-between gap-2 py-1.5 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <code className="truncate font-mono text-2xs text-foreground">{cap.id}</code>
                      {cap.title && cap.title !== cap.id ? (
                        <span className="truncate text-2xs text-muted-foreground">{cap.title}</span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                      <span>{cap.adapterName}</span>
                      {!cap.available ? <Badge tone="warning">Unavailable</Badge> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}
