import type {
  AdapterRecord,
  DagWorkflow,
  PermissionRequirement,
  PermissionRequirementKind,
  WorkflowErrorRecovery,
  WorkflowErrorRecoveryKind,
  WorkflowStep,
  WorkflowTriggerKind,
  WorkflowValidationCriterion,
} from '@shared/domain';
import { WorkflowSaveSchema, type WorkflowSaveInput } from '@shared/automation-contract';

export interface StepDraft {
  uid: string;
  id: string;
  description: string;
  requiredCapability: string;
  dependsOn: string[];
  requiresApproval: boolean;
  requiredPermissions: PermissionRequirement[];
  policyEnabled: boolean;
  maxRetries: string;
  timeoutMs: string;
  loopEnabled: boolean;
  continueWhile: string;
  maxIterations: string;
  branchEnabled: boolean;
  branchExpression: string;
  whenTrue: string[];
  whenFalse: string[];
  errorRecoveryKind: 'inherit' | WorkflowErrorRecoveryKind;
  compensateWith: string;
}

export interface TriggerDraft {
  uid: string;
  kind: WorkflowTriggerKind;
  configJson: string;
}

export interface MemoryUpdateDraft {
  uid: string;
  layer: string;
  key: string;
  valueJson: string;
}

export interface WorkflowDraft {
  name: string;
  steps: StepDraft[];
  triggers: TriggerDraft[];
  requiredContext: string[];
  validationCriteria: WorkflowValidationCriterion[];
  errorRecoveryKind: WorkflowErrorRecoveryKind;
  compensateWith: string;
  inputSchemaJson: string;
  outputSchemaJson: string;
  memoryUpdates: MemoryUpdateDraft[];
}

export interface CapabilityChoice {
  id: string;
  title: string;
  adapterId: string;
  adapterName: string;
  available: boolean;
}

export const PERMISSION_KINDS: ReadonlyArray<{ value: PermissionRequirementKind; label: string }> = [
  { value: 'filesystem_read', label: 'Filesystem read' },
  { value: 'filesystem_write', label: 'Filesystem write' },
  { value: 'command_exec', label: 'Command execution' },
  { value: 'network_egress', label: 'Network egress' },
  { value: 'external_comm', label: 'External communication' },
  { value: 'financial', label: 'Financial' },
  { value: 'destructive', label: 'Destructive action' },
];

export const TRIGGER_KINDS: ReadonlyArray<{ value: WorkflowTriggerKind; label: string; hint: string }> = [
  { value: 'manual', label: 'Manual', hint: 'Start on demand from Run & History' },
  { value: 'scheduled', label: 'Scheduled', hint: 'Metadata stored; not auto-dispatched yet' },
  { value: 'event', label: 'Event', hint: 'Metadata stored; not auto-dispatched yet' },
];

export const RECOVERY_KINDS: ReadonlyArray<{ value: WorkflowErrorRecoveryKind; label: string; hint: string }> = [
  { value: 'abort', label: 'Abort run', hint: 'Stop immediately and mark failed' },
  { value: 'continue', label: 'Continue', hint: 'Saved in definition; runner uses abort' },
  { value: 'compensate', label: 'Compensate', hint: 'Saved in definition; runner uses abort' },
];

let uidCounter = 0;
export function nextUid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

export function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function createEmptyStep(index: number, capability = 'objective.fulfill', dependsOn: string[] = []): StepDraft {
  return {
    uid: nextUid('step'),
    id: `step-${index}`,
    description: '',
    requiredCapability: capability,
    dependsOn,
    requiresApproval: true,
    requiredPermissions: [],
    policyEnabled: false,
    maxRetries: '1',
    timeoutMs: '30000',
    loopEnabled: false,
    continueWhile: '',
    maxIterations: '3',
    branchEnabled: false,
    branchExpression: '',
    whenTrue: [],
    whenFalse: [],
    errorRecoveryKind: 'inherit',
    compensateWith: '',
  };
}

export function nextStepId(steps: StepDraft[]): string {
  const used = new Set(steps.map((step) => step.id.trim()));
  let index = steps.length + 1;
  while (used.has(`step-${index}`)) index += 1;
  return `step-${index}`;
}

export function createStarterDraft(): WorkflowDraft {
  const firstStep = createEmptyStep(1, 'objective.fulfill', []);
  firstStep.description = 'Describe the work to perform';
  return {
    name: '',
    steps: [firstStep],
    triggers: [{ uid: nextUid('trigger'), kind: 'manual', configJson: '' }],
    requiredContext: [],
    validationCriteria: [],
    errorRecoveryKind: 'abort',
    compensateWith: '',
    inputSchemaJson: 'null',
    outputSchemaJson: 'null',
    memoryUpdates: [],
  };
}

/** A complete example that demonstrates dependencies, approval, and validation. */
export function createExampleDraft(): WorkflowDraft {
  const research = createEmptyStep(1, 'objective.fulfill', []);
  research.id = 'research';
  research.description = 'Collect the latest release notes and summarize the changes.';
  research.requiresApproval = false;
  const review = createEmptyStep(2, 'objective.fulfill', ['research']);
  review.id = 'review';
  review.description = 'Review the summary, call out risks, and recommend next steps.';
  review.requiresApproval = true;
  return {
    name: 'Release review',
    steps: [research, review],
    triggers: [{ uid: nextUid('trigger'), kind: 'manual', configJson: '' }],
    requiredContext: ['CHANGELOG.md'],
    validationCriteria: [{ id: 'summary', description: 'The final review includes a concise summary and risks.' }],
    errorRecoveryKind: 'abort',
    compensateWith: '',
    inputSchemaJson: prettyJson({ type: 'object', properties: { release: { type: 'string' } } }),
    outputSchemaJson: prettyJson({ type: 'object', properties: { summary: { type: 'string' } } }),
    memoryUpdates: [],
  };
}

function stepToDraft(step: WorkflowStep): StepDraft {
  return {
    uid: nextUid('step'),
    id: step.id,
    description: step.description,
    requiredCapability: step.requiredCapability,
    dependsOn: [...step.dependsOn],
    requiresApproval: step.requiresApproval ?? false,
    requiredPermissions: step.requiredPermissions ? step.requiredPermissions.map((perm) => ({ ...perm })) : [],
    policyEnabled: step.policy !== undefined,
    maxRetries: step.policy !== undefined ? String(step.policy.maxRetries) : '1',
    timeoutMs: step.policy !== undefined ? String(step.policy.timeoutMs) : '30000',
    loopEnabled: step.loop !== undefined,
    continueWhile: step.loop?.continueWhile ?? '',
    maxIterations: step.loop !== undefined ? String(step.loop.maxIterations) : '3',
    branchEnabled: step.branch !== undefined,
    branchExpression: step.branch?.expression ?? '',
    whenTrue: step.branch ? [...step.branch.whenTrue] : [],
    whenFalse: step.branch ? [...step.branch.whenFalse] : [],
    errorRecoveryKind: step.errorRecovery?.kind ?? 'inherit',
    compensateWith: step.errorRecovery?.compensateWith ?? '',
  };
}

export function workflowToDraft(workflow: DagWorkflow): WorkflowDraft {
  return {
    name: workflow.name,
    steps: workflow.steps.length > 0 ? workflow.steps.map(stepToDraft) : [createEmptyStep(1)],
    triggers: workflow.triggers.map((trigger) => ({
      uid: nextUid('trigger'),
      kind: trigger.kind,
      configJson: trigger.config !== undefined ? prettyJson(trigger.config) : '',
    })),
    requiredContext: [...workflow.requiredContext],
    validationCriteria: workflow.validationCriteria.map((criterion) => ({ ...criterion })),
    errorRecoveryKind: workflow.errorRecovery.kind,
    compensateWith: workflow.errorRecovery.compensateWith ?? '',
    inputSchemaJson: prettyJson(workflow.inputSchema ?? null),
    outputSchemaJson: prettyJson(workflow.outputSchema ?? null),
    memoryUpdates: workflow.memoryUpdates.map((entry) => ({
      uid: nextUid('memory'),
      layer: entry.layer,
      key: entry.key,
      valueJson: prettyJson(entry.value),
    })),
  };
}

function parseJsonValue(label: string, raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    throw new Error(`${label} must contain valid JSON.`);
  }
}

function parseInteger(label: string, raw: string): number {
  const value = Number(raw.trim());
  if (!Number.isInteger(value)) throw new Error(`${label} must be a whole number.`);
  return value;
}

function buildRecovery(kind: WorkflowErrorRecoveryKind, compensateWith: string): WorkflowErrorRecovery {
  return kind === 'compensate'
    ? { kind, ...(compensateWith.trim() ? { compensateWith: compensateWith.trim() } : {}) }
    : { kind };
}

function draftToRawPayload(draft: WorkflowDraft, workflowId?: string): Record<string, unknown> {
  const steps = draft.steps.map((step, index) => {
    const label = step.id.trim() || `Step ${index + 1}`;
    const permissions = step.requiredPermissions.map((perm) => (
      perm.scope !== undefined && perm.scope.trim() !== ''
        ? { kind: perm.kind, scope: perm.scope.trim() }
        : { kind: perm.kind }
    ));

    const entry: Record<string, unknown> = {
      id: step.id.trim(),
      description: step.description.trim(),
      requiredCapability: step.requiredCapability.trim(),
      dependsOn: step.dependsOn.map((dep) => dep.trim()).filter(Boolean),
      requiresApproval: step.requiresApproval,
    };

    if (permissions.length > 0) entry.requiredPermissions = permissions;
    if (step.policyEnabled) {
      entry.policy = {
        maxRetries: parseInteger(`${label} max retries`, step.maxRetries),
        timeoutMs: parseInteger(`${label} timeout (ms)`, step.timeoutMs),
      };
    }
    if (step.loopEnabled) {
      entry.loop = {
        continueWhile: step.continueWhile.trim(),
        maxIterations: parseInteger(`${label} max iterations`, step.maxIterations),
      };
    }
    if (step.branchEnabled) {
      entry.branch = {
        expression: step.branchExpression.trim(),
        whenTrue: step.whenTrue.map((item) => item.trim()).filter(Boolean),
        whenFalse: step.whenFalse.map((item) => item.trim()).filter(Boolean),
      };
    }
    if (step.errorRecoveryKind !== 'inherit') {
      entry.errorRecovery = buildRecovery(step.errorRecoveryKind, step.compensateWith);
    }

    return entry;
  });

  const triggers = draft.triggers.map((trigger, index) => {
    const trimmedConfig = trigger.configJson.trim();
    if (trimmedConfig === '') return { kind: trigger.kind };
    return {
      kind: trigger.kind,
      config: parseJsonValue(`Trigger ${index + 1} config`, trimmedConfig),
    };
  });

  const memoryUpdates = draft.memoryUpdates.map((entry, index) => ({
    layer: entry.layer.trim(),
    key: entry.key.trim(),
    value: parseJsonValue(`Memory update ${index + 1} value`, entry.valueJson),
  }));

  const validationCriteria = draft.validationCriteria.map((criterion) => ({
    id: criterion.id.trim(),
    description: criterion.description.trim(),
  }));

  return {
    ...(workflowId !== undefined ? { workflowId } : {}),
    name: draft.name.trim(),
    triggers,
    inputSchema: parseJsonValue('Input schema', draft.inputSchemaJson),
    outputSchema: parseJsonValue('Output schema', draft.outputSchemaJson),
    requiredContext: draft.requiredContext.map((item) => item.trim()).filter(Boolean),
    steps,
    validationCriteria,
    errorRecovery: buildRecovery(draft.errorRecoveryKind, draft.compensateWith),
    memoryUpdates,
  };
}

function formatZodIssue(path: ReadonlyArray<PropertyKey>, message: string, draft?: WorkflowDraft): string {
  if (path[0] === 'name') return 'Workflow name is required.';
  if (path[0] === 'steps' && typeof path[1] === 'number') {
    const stepIndex = path[1];
    const step = draft?.steps[stepIndex];
    const stepLabel = step?.id.trim() ? `Step ${stepIndex + 1} (${step.id.trim()})` : `Step ${stepIndex + 1}`;
    const field = String(path[2] ?? '');
    if (field === 'id') return `${stepLabel}: step ID is required.`;
    if (field === 'description') return `${stepLabel}: instruction is required.`;
    if (field === 'requiredCapability') return `${stepLabel}: capability is required.`;
    if (field === 'loop') return `${stepLabel}: loop requires a condition and 1–1000 max iterations.`;
    if (field === 'branch') return `${stepLabel}: branch requires a condition expression.`;
    if (field === 'policy') return `${stepLabel}: retry policy requires 0–100 retries and a positive timeout.`;
    if (field === 'errorRecovery') return `${stepLabel}: ${message}`;
    return `${stepLabel}: ${message}`;
  }
  const joined = path.map(String).join('.');
  return `${joined || 'Workflow'}: ${message}`;
}

export function buildWorkflowSaveInput(draft: WorkflowDraft, workflowId?: string): WorkflowSaveInput {
  const payload = draftToRawPayload(draft, workflowId);
  const parsed = WorkflowSaveSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((issue) => formatZodIssue(issue.path, issue.message, draft)).join('\n'));
  }
  return parsed.data;
}

export function draftToPortableJson(draft: WorkflowDraft): string {
  try {
    return prettyJson(draftToRawPayload(draft));
  } catch {
    return prettyJson({
      name: draft.name,
      triggers: draft.triggers.map(({ kind, configJson }) => ({ kind, config: configJson })),
      requiredContext: draft.requiredContext,
      steps: draft.steps,
      validationCriteria: draft.validationCriteria,
      errorRecovery: { kind: draft.errorRecoveryKind, ...(draft.compensateWith ? { compensateWith: draft.compensateWith } : {}) },
      memoryUpdates: draft.memoryUpdates,
    });
  }
}

export function applyRawJsonToDraft(rawJson: string): WorkflowDraft {
  const parsedValue = parseJsonValue('Workflow JSON', rawJson);
  const validated = WorkflowSaveSchema.safeParse(parsedValue);
  if (!validated.success) {
    throw new Error(validated.error.issues.map((issue) => `${issue.path.join('.') || 'workflow'}: ${issue.message}`).join('\n'));
  }
  const data = validated.data;
  const synthetic: DagWorkflow = {
    id: '',
    workflowId: data.workflowId ?? '',
    version: 1,
    name: data.name,
    triggers: data.triggers ?? [{ kind: 'manual' }],
    inputSchema: data.inputSchema ?? null,
    outputSchema: data.outputSchema ?? null,
    requiredContext: data.requiredContext ?? [],
    steps: data.steps.map((step) => ({
      id: step.id,
      description: step.description,
      requiredCapability: step.requiredCapability,
      dependsOn: step.dependsOn,
      ...(step.requiredPermissions !== undefined ? { requiredPermissions: step.requiredPermissions.map((perm) => (perm.scope !== undefined ? { kind: perm.kind, scope: perm.scope } : { kind: perm.kind })) } : {}),
      ...(step.loop !== undefined ? { loop: step.loop } : {}),
      ...(step.branch !== undefined ? { branch: step.branch } : {}),
      ...(step.policy !== undefined ? { policy: step.policy } : {}),
      ...(step.requiresApproval !== undefined ? { requiresApproval: step.requiresApproval } : {}),
      ...(step.errorRecovery !== undefined ? { errorRecovery: step.errorRecovery.compensateWith !== undefined ? { kind: step.errorRecovery.kind, compensateWith: step.errorRecovery.compensateWith } : { kind: step.errorRecovery.kind } } : {}),
    })),
    validationCriteria: data.validationCriteria ?? [],
    errorRecovery: data.errorRecovery
      ? (data.errorRecovery.compensateWith !== undefined
        ? { kind: data.errorRecovery.kind, compensateWith: data.errorRecovery.compensateWith }
        : { kind: data.errorRecovery.kind })
      : { kind: 'abort' },
    memoryUpdates: data.memoryUpdates ?? [],
    createdAt: '',
  };
  return workflowToDraft(synthetic);
}

/** Stable fingerprint ignoring transient UI uids so dirty detection stays exact. */
export function draftFingerprint(draft: WorkflowDraft): string {
  return JSON.stringify({
    name: draft.name,
    steps: draft.steps.map(({ uid: _uid, ...rest }) => rest),
    triggers: draft.triggers.map(({ uid: _uid, ...rest }) => rest),
    requiredContext: draft.requiredContext,
    validationCriteria: draft.validationCriteria,
    errorRecoveryKind: draft.errorRecoveryKind,
    compensateWith: draft.compensateWith,
    inputSchemaJson: draft.inputSchemaJson,
    outputSchemaJson: draft.outputSchemaJson,
    memoryUpdates: draft.memoryUpdates.map(({ uid: _uid, ...rest }) => rest),
  });
}

export function countStepAdvancedOptions(step: StepDraft): number {
  let count = 0;
  if (step.requiredPermissions.length > 0) count += 1;
  if (step.policyEnabled) count += 1;
  if (step.loopEnabled) count += 1;
  if (step.branchEnabled) count += 1;
  if (step.errorRecoveryKind !== 'inherit') count += 1;
  return count;
}

export function flattenCapabilities(adapters: AdapterRecord[]): CapabilityChoice[] {
  const seen = new Map<string, CapabilityChoice>();
  for (const adapter of adapters) {
    for (const capability of adapter.capabilities) {
      const key = `${adapter.id}:${capability.id}`;
      seen.set(key, {
        id: capability.id,
        title: capability.title,
        adapterId: adapter.id,
        adapterName: adapter.name,
        available: adapter.available,
      });
    }
  }
  return Array.from(seen.values());
}

export function summarizeTriggers(triggers: Array<{ kind: WorkflowTriggerKind }>): string {
  if (triggers.length === 0) return 'No trigger';
  const kinds = Array.from(new Set(triggers.map((trigger) => trigger.kind)));
  return kinds.join(', ');
}
