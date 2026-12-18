import { useState } from 'react';
import type { WorkflowErrorRecoveryKind, WorkflowTriggerKind } from '@shared/domain';
import { cn } from '../../lib/cn';
import { MenuSelect } from '../ui/MenuSelect';
import { Alert, Badge, Button, inputClassName, textareaClassName } from '../ui/primitives';
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, TrashIcon } from '../ui/icons';
import {
  RECOVERY_KINDS,
  TRIGGER_KINDS,
  applyRawJsonToDraft,
  draftToPortableJson,
  nextUid,
  type WorkflowDraft,
} from './workflow-draft';

interface WorkflowSettingsEditorProps {
  draft: WorkflowDraft;
  disabled: boolean;
  onChange: (patch: Partial<WorkflowDraft>) => void;
  onReplaceDraft: (next: WorkflowDraft) => void;
}

function isValidJson(raw: string, allowEmpty = false): boolean {
  const trimmed = raw.trim();
  if (trimmed === '') return allowEmpty;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

export function WorkflowSettingsEditor({
  draft,
  disabled,
  onChange,
  onReplaceDraft,
}: WorkflowSettingsEditorProps): React.JSX.Element {
  const [schemasOpen, setSchemasOpen] = useState(
    () => draft.inputSchemaJson.trim() !== 'null' || draft.outputSchemaJson.trim() !== 'null' || draft.memoryUpdates.length > 0,
  );
  const [rawOpen, setRawOpen] = useState(false);
  const [rawText, setRawText] = useState('');
  const [rawError, setRawError] = useState('');

  const stepIds = draft.steps.map((step) => step.id.trim()).filter(Boolean);
  const schemasConfigured = draft.inputSchemaJson.trim() !== 'null' || draft.outputSchemaJson.trim() !== 'null' || draft.memoryUpdates.length > 0;
  const inputSchemaValid = isValidJson(draft.inputSchemaJson, true);
  const outputSchemaValid = isValidJson(draft.outputSchemaJson, true);

  const openRawJson = (): void => {
    const next = !rawOpen;
    setRawOpen(next);
    setRawError('');
    if (next) setRawText(draftToPortableJson(draft));
  };

  const applyRaw = (): void => {
    setRawError('');
    try {
      const parsed = applyRawJsonToDraft(rawText);
      onReplaceDraft(parsed);
      setRawOpen(false);
    } catch (error) {
      setRawError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="space-y-6">
      {/* Triggers & Recovery */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">Triggers</h3>
            <p className="text-2xs text-muted-foreground">
              Scheduled and event triggers are stored as metadata; run workflows manually from Run & History.
            </p>
          </div>
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => onChange({
              triggers: [...draft.triggers, { uid: nextUid('trigger'), kind: 'manual', configJson: '' }],
            })}
          >
            <PlusIcon size={12} />
            Add trigger
          </Button>
        </div>

        <div className="divide-y divide-border/60 rounded-xl border border-border bg-background/40">
          {draft.triggers.length === 0 ? (
            <p className="px-3.5 py-3 text-xs text-muted-foreground">No triggers configured.</p>
          ) : (
            draft.triggers.map((trigger, index) => {
              const configOk = isValidJson(trigger.configJson, true);
              return (
                <div key={trigger.uid} className="space-y-2 px-3.5 py-2.5">
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]">
                    <MenuSelect
                      variant="box"
                      className="justify-between"
                      label={`Trigger ${index + 1} type`}
                      disabled={disabled}
                      value={trigger.kind}
                      options={TRIGGER_KINDS.map((item) => ({ value: item.value, label: item.label, hint: item.hint }))}
                      onChange={(kind) => onChange({
                        triggers: draft.triggers.map((item) => (
                          item.uid === trigger.uid ? { ...item, kind: kind as WorkflowTriggerKind } : item
                        )),
                      })}
                    />
                    <input
                      type="text"
                      aria-label={`Trigger ${index + 1} config JSON`}
                      aria-invalid={!configOk}
                      disabled={disabled}
                      placeholder={trigger.kind === 'scheduled' ? '{"cron": "0 9 * * 1-5"}' : trigger.kind === 'event' ? '{"event": "pr.opened"}' : 'Optional JSON config'}
                      value={trigger.configJson}
                      onChange={(event) => onChange({
                        triggers: draft.triggers.map((item) => (
                          item.uid === trigger.uid ? { ...item, configJson: event.target.value } : item
                        )),
                      })}
                      className={cn(inputClassName, 'font-mono text-xs')}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove trigger ${index + 1}`}
                      disabled={disabled}
                      onClick={() => onChange({
                        triggers: draft.triggers.filter((item) => item.uid !== trigger.uid),
                      })}
                    >
                      <TrashIcon size={13} />
                    </Button>
                  </div>
                  {!configOk ? <p className="text-2xs text-destructive-foreground">Enter valid JSON or leave blank.</p> : null}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Workflow-level Error Recovery */}
      <section className="space-y-2.5 border-t border-border/60 pt-5">
        <div>
          <h3 className="text-xs font-semibold text-foreground">Error recovery</h3>
          <p className="text-2xs text-muted-foreground">Default behavior when a step fails. Only abort is executed by the runner today.</p>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <MenuSelect
            variant="box"
            className="justify-between"
            label="Workflow error recovery"
            disabled={disabled}
            value={draft.errorRecoveryKind}
            options={RECOVERY_KINDS.map((item) => ({ value: item.value, label: item.label, hint: item.hint }))}
            onChange={(next) => onChange({ errorRecoveryKind: next as WorkflowErrorRecoveryKind })}
          />
          {draft.errorRecoveryKind === 'compensate' ? (
            stepIds.length > 0 ? (
              <MenuSelect
                variant="box"
                className="justify-between"
                label="Compensation step"
                disabled={disabled}
                value={draft.compensateWith}
                options={[
                  { value: '', label: 'Select compensation step' },
                  ...stepIds.map((id) => ({ value: id, label: id })),
                ]}
                onChange={(compensateWith) => onChange({ compensateWith })}
              />
            ) : (
              <input
                type="text"
                aria-label="Compensation step ID"
                disabled={disabled}
                placeholder="Compensation step ID"
                value={draft.compensateWith}
                onChange={(event) => onChange({ compensateWith: event.target.value })}
                className={cn(inputClassName, 'font-mono text-xs')}
              />
            )
          ) : null}
        </div>
      </section>

      {/* Required context */}
      <section className="space-y-2.5 border-t border-border/60 pt-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">Required context</h3>
            <p className="text-2xs text-muted-foreground">Files, facts, or identifiers expected before a run starts.</p>
          </div>
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => onChange({ requiredContext: [...draft.requiredContext, ''] })}
          >
            <PlusIcon size={12} />
            Add context
          </Button>
        </div>
        {draft.requiredContext.length === 0 ? (
          <p className="rounded-xl border border-border/60 bg-background/30 px-3.5 py-2.5 text-xs text-muted-foreground">
            None required.
          </p>
        ) : (
          <div className="space-y-1.5">
            {draft.requiredContext.map((item, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label={`Required context ${index + 1}`}
                  disabled={disabled}
                  placeholder="e.g. release-notes.md or target environment"
                  value={item}
                  onChange={(event) => onChange({
                    requiredContext: draft.requiredContext.map((entry, idx) => (idx === index ? event.target.value : entry)),
                  })}
                  className={cn(inputClassName, 'text-xs')}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove context ${index + 1}`}
                  disabled={disabled}
                  onClick={() => onChange({
                    requiredContext: draft.requiredContext.filter((_, idx) => idx !== index),
                  })}
                >
                  <TrashIcon size={13} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Validation criteria */}
      <section className="space-y-2.5 border-t border-border/60 pt-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">Validation criteria</h3>
            <p className="text-2xs text-muted-foreground">
              Checked when validating configuration. Rules: <code className="font-mono">nonempty</code>, <code className="font-mono">contains: text</code>, <code className="font-mono">file: path</code>.
            </p>
          </div>
          <Button
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => onChange({
              validationCriteria: [
                ...draft.validationCriteria,
                { id: `criterion-${draft.validationCriteria.length + 1}`, description: '' },
              ],
            })}
          >
            <PlusIcon size={12} />
            Add criterion
          </Button>
        </div>
        {draft.validationCriteria.length === 0 ? (
          <p className="rounded-xl border border-border/60 bg-background/30 px-3.5 py-2.5 text-xs text-muted-foreground">
            No validation criteria defined.
          </p>
        ) : (
          <div className="space-y-1.5">
            {draft.validationCriteria.map((criterion, index) => (
              <div key={index} className="grid gap-2 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto]">
                <input
                  type="text"
                  aria-label={`Criterion ${index + 1} ID`}
                  disabled={disabled}
                  placeholder="criterion-id"
                  value={criterion.id}
                  onChange={(event) => onChange({
                    validationCriteria: draft.validationCriteria.map((entry, idx) => (
                      idx === index ? { ...entry, id: event.target.value } : entry
                    )),
                  })}
                  className={cn(inputClassName, 'font-mono text-xs')}
                />
                <input
                  type="text"
                  aria-label={`Criterion ${index + 1} rule`}
                  disabled={disabled}
                  placeholder="e.g. file: package.json"
                  value={criterion.description}
                  onChange={(event) => onChange({
                    validationCriteria: draft.validationCriteria.map((entry, idx) => (
                      idx === index ? { ...entry, description: event.target.value } : entry
                    )),
                  })}
                  className={cn(inputClassName, 'text-xs')}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove criterion ${index + 1}`}
                  disabled={disabled}
                  onClick={() => onChange({
                    validationCriteria: draft.validationCriteria.filter((_, idx) => idx !== index),
                  })}
                >
                  <TrashIcon size={13} />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Secondary metadata: Input/Output schemas & Memory updates */}
      <section className="rounded-xl border border-border/75 bg-background/40">
        <button
          type="button"
          aria-expanded={schemasOpen}
          onClick={() => setSchemasOpen((open) => !open)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
        >
          <span className="flex items-center gap-1.5">
            {schemasOpen ? <ChevronDownIcon size={13} className="text-muted-foreground" /> : <ChevronRightIcon size={13} className="text-muted-foreground" />}
            Schemas & memory updates
          </span>
          <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
            {schemasConfigured ? <Badge tone="primary">Configured</Badge> : 'Optional metadata'}
          </span>
        </button>

        {schemasOpen ? (
          <div className="space-y-4 border-t border-border/60 px-3.5 py-3.5">
            <div className="grid gap-3 xl:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="text-2xs font-medium text-muted-foreground">Input schema (JSON · metadata only)</span>
                <textarea
                  spellCheck={false}
                  rows={4}
                  aria-invalid={!inputSchemaValid}
                  disabled={disabled}
                  value={draft.inputSchemaJson}
                  onChange={(event) => onChange({ inputSchemaJson: event.target.value })}
                  className={cn(textareaClassName, 'font-mono text-xs')}
                />
                {!inputSchemaValid ? <span className="text-2xs text-destructive-foreground">Enter valid JSON or null.</span> : null}
              </label>

              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="text-2xs font-medium text-muted-foreground">Output schema (JSON · metadata only)</span>
                <textarea
                  spellCheck={false}
                  rows={4}
                  aria-invalid={!outputSchemaValid}
                  disabled={disabled}
                  value={draft.outputSchemaJson}
                  onChange={(event) => onChange({ outputSchemaJson: event.target.value })}
                  className={cn(textareaClassName, 'font-mono text-xs')}
                />
                {!outputSchemaValid ? <span className="text-2xs text-destructive-foreground">Enter valid JSON or null.</span> : null}
              </label>
            </div>

            <div className="space-y-2 border-t border-border/60 pt-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-medium text-foreground">Memory updates</h4>
                  <p className="text-2xs text-muted-foreground">Leave empty to run; non-empty entries are stored as metadata.</p>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  onClick={() => onChange({
                    memoryUpdates: [
                      ...draft.memoryUpdates,
                      { uid: nextUid('memory'), layer: 'project', key: '', valueJson: '""' },
                    ],
                  })}
                >
                  <PlusIcon size={12} />
                  Add update
                </Button>
              </div>
              {draft.memoryUpdates.length > 0 ? (
                <div className="space-y-2">
                  {draft.memoryUpdates.map((entry, index) => {
                    const valueOk = isValidJson(entry.valueJson, false);
                    return (
                      <div key={entry.uid} className="space-y-1">
                        <div className="grid gap-2 sm:grid-cols-[minmax(0,7rem)_minmax(0,9rem)_minmax(0,1fr)_auto]">
                          <input
                            type="text"
                            aria-label={`Memory update ${index + 1} layer`}
                            disabled={disabled}
                            placeholder="project"
                            value={entry.layer}
                            onChange={(event) => onChange({
                              memoryUpdates: draft.memoryUpdates.map((item) => (
                                item.uid === entry.uid ? { ...item, layer: event.target.value } : item
                              )),
                            })}
                            className={cn(inputClassName, 'font-mono text-xs')}
                          />
                          <input
                            type="text"
                            aria-label={`Memory update ${index + 1} key`}
                            disabled={disabled}
                            placeholder="key"
                            value={entry.key}
                            onChange={(event) => onChange({
                              memoryUpdates: draft.memoryUpdates.map((item) => (
                                item.uid === entry.uid ? { ...item, key: event.target.value } : item
                              )),
                            })}
                            className={cn(inputClassName, 'font-mono text-xs')}
                          />
                          <input
                            type="text"
                            aria-label={`Memory update ${index + 1} value JSON`}
                            aria-invalid={!valueOk}
                            disabled={disabled}
                            placeholder='{"status": "ok"}'
                            value={entry.valueJson}
                            onChange={(event) => onChange({
                              memoryUpdates: draft.memoryUpdates.map((item) => (
                                item.uid === entry.uid ? { ...item, valueJson: event.target.value } : item
                              )),
                            })}
                            className={cn(inputClassName, 'font-mono text-xs')}
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove memory update ${index + 1}`}
                            disabled={disabled}
                            onClick={() => onChange({
                              memoryUpdates: draft.memoryUpdates.filter((item) => item.uid !== entry.uid),
                            })}
                          >
                            <TrashIcon size={13} />
                          </Button>
                        </div>
                        {!valueOk ? <p className="text-2xs text-destructive-foreground">Memory value must be valid JSON.</p> : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      {/* Collapsible raw JSON power-user escape hatch */}
      <section className="rounded-xl border border-border/75 bg-background/40">
        <button
          type="button"
          aria-expanded={rawOpen}
          onClick={openRawJson}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
        >
          <span className="flex items-center gap-1.5">
            {rawOpen ? <ChevronDownIcon size={13} className="text-muted-foreground" /> : <ChevronRightIcon size={13} className="text-muted-foreground" />}
            Raw JSON definition
          </span>
          <span className="text-2xs text-muted-foreground">Inspect or import</span>
        </button>

        {rawOpen ? (
          <div className="space-y-2.5 border-t border-border/60 px-3.5 py-3">
            {rawError ? <Alert tone="destructive"><span className="whitespace-pre-wrap">{rawError}</span></Alert> : null}
            <textarea
              spellCheck={false}
              rows={12}
              aria-label="Raw workflow JSON"
              disabled={disabled}
              value={rawText}
              onChange={(event) => setRawText(event.target.value)}
              className={cn(textareaClassName, 'font-mono text-xs')}
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="ghost" size="xs" onClick={() => { setRawText(draftToPortableJson(draft)); setRawError(''); }}>
                Reset from form
              </Button>
              <Button variant="outline" size="xs" disabled={disabled} onClick={applyRaw}>
                Apply JSON to editor
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
