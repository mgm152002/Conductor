import { useEffect, useMemo, useState } from 'react';
import { PlusIcon, RotateCcwIcon, Trash2Icon } from 'lucide-react';
import {
  createCustomTemplateScaffold,
  parseVisualSpec,
  renderVisualTemplate,
  visualTemplateConfigSchema,
  type CustomFieldSpec,
  type VisualTemplateConfig,
} from '@shared/visual';
import { buildVisualSrcDoc } from '@shared/visual-html';
import { useThemeStore, useVisualTemplatesStore } from '../../stores';
import { ExpandableVisualSurface, VisualExpandDialog } from '../chat/VisualExpandDialog';
import { Badge, Switch } from '../ui/primitives';
import { SettingsGroup, SettingsRow, SettingsSection } from './SettingsLayout';

const INPUT_CLS = 'w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs text-foreground outline-none focus:border-ring';
const TEXTAREA_CLS = 'w-full rounded-md border border-border bg-code px-2.5 py-2 font-mono text-xs text-foreground outline-none focus:border-ring';
const BTN_SECONDARY = 'inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50';
const BTN_PRIMARY = 'inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground transition-colors hover:opacity-90 disabled:opacity-50';

function TemplatePreview({ template, dark }: { template: VisualTemplateConfig; dark: boolean }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const sample = template.sampleJson ?? '';
  const result = useMemo(() => {
    if (sample.trim() === '') return null;
    const parsed = parseVisualSpec(sample, [template]);
    if (!parsed.ok) return { ok: false as const, error: parsed.error };
    return { ok: true as const, rendered: renderVisualTemplate(parsed.value, dark) };
  }, [sample, template, dark]);

  if (result === null) {
    return <p className="text-xs text-muted-foreground">Add sample JSON above to preview this template.</p>;
  }
  if (!result.ok) {
    return <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive-foreground">{result.error}</p>;
  }
  if (result.rendered.format === 'svg') {
    const svgContent = result.rendered.content;
    return (
      <>
        <ExpandableVisualSurface label={`${template.name} preview`} onExpand={() => { setExpanded(true); }}>
          <div
            className="overflow-x-auto rounded-lg border border-border/70 bg-background/60 p-2 [&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-w-full"
            dangerouslySetInnerHTML={{ __html: svgContent }}
          />
        </ExpandableVisualSurface>
        <VisualExpandDialog open={expanded} onClose={() => { setExpanded(false); }} title={template.name}>
          <div
            role="img"
            aria-label={`Expanded ${template.name} preview`}
            className="mx-auto w-full [&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-h-[66vh] [&>svg]:w-full [&>svg]:!max-w-none"
            dangerouslySetInnerHTML={{ __html: svgContent }}
          />
        </VisualExpandDialog>
      </>
    );
  }
  const srcDoc = buildVisualSrcDoc(result.rendered.content, dark);
  return (
    <>
      <ExpandableVisualSurface label={`${template.name} preview`} overlay onExpand={() => { setExpanded(true); }}>
        <iframe
          title={`${template.name} preview`}
          sandbox="allow-same-origin"
          srcDoc={srcDoc}
          className="h-60 w-full rounded-lg border border-border/70 bg-transparent"
        />
      </ExpandableVisualSurface>
      <VisualExpandDialog open={expanded} onClose={() => { setExpanded(false); }} title={template.name}>
        <div className="mx-auto w-full">
          <iframe
            title={`Expanded ${template.name} preview`}
            sandbox="allow-same-origin"
            srcDoc={srcDoc}
            className="h-[66vh] w-full rounded-lg border-0 bg-transparent"
          />
        </div>
      </VisualExpandDialog>
    </>
  );
}

function TemplateEditor({
  template,
  dark,
  saving,
  onSave,
  onCancel,
  onReset,
  onDelete,
}: {
  template: VisualTemplateConfig;
  dark: boolean;
  saving: boolean;
  onSave: (next: VisualTemplateConfig) => Promise<void>;
  onCancel: () => void;
  onReset?: (() => Promise<void>) | undefined;
  onDelete?: (() => Promise<void>) | undefined;
}): React.JSX.Element {
  const [draft, setDraft] = useState<VisualTemplateConfig>(template);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(template);
    setValidationError(null);
  }, [template]);

  const updateStyle = (patch: Partial<NonNullable<VisualTemplateConfig['style']>>): void => {
    setDraft((prev) => ({ ...prev, style: { ...prev.style, ...patch } }));
  };

  const updateField = (index: number, patch: Partial<CustomFieldSpec>): void => {
    setDraft((prev) => {
      const fields = [...(prev.fields ?? [])];
      fields[index] = { ...fields[index]!, ...patch };
      return { ...prev, fields };
    });
  };

  const addField = (): void => {
    setDraft((prev) => {
      const existing = prev.fields ?? [];
      let n = existing.length + 1;
      while (existing.some((f) => f.name === `field_${n}`)) n += 1;
      return {
        ...prev,
        fields: [...existing, { name: `field_${n}`, label: `Field ${n}`, type: 'string', required: false }],
      };
    });
  };

  const removeField = (index: number): void => {
    setDraft((prev) => ({ ...prev, fields: (prev.fields ?? []).filter((_, i) => i !== index) }));
  };

  const handleSave = (): void => {
    const parsed = visualTemplateConfigSchema.safeParse(draft);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue !== undefined && issue.path.length > 0 ? ` (${issue.path.join('.')})` : '';
      setValidationError(`${issue?.message ?? 'Invalid template'}${where}`);
      return;
    }
    setValidationError(null);
    void onSave(parsed.data);
  };

  return (
    <div className="mt-2 mb-3 flex flex-col gap-4 rounded-lg border border-border/70 bg-background/50 p-3.5">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
          Display name
          <input className={INPUT_CLS} value={draft.name} onChange={(e) => { setDraft({ ...draft, name: e.target.value }); }} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
          Template ID
          <input
            className={INPUT_CLS}
            value={draft.id}
            disabled={draft.builtIn}
            onChange={(e) => { setDraft({ ...draft, id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }); }}
          />
        </label>
      </div>

      <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
        Prompt description (tells models when to use this template)
        <input className={INPUT_CLS} value={draft.description} onChange={(e) => { setDraft({ ...draft, description: e.target.value }); }} />
      </label>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
          Accent color
          <div className="flex items-center gap-2">
            <input
              type="color"
              value={draft.style?.accent ?? '#3b82f6'}
              onChange={(e) => { updateStyle({ accent: e.target.value }); }}
              className="h-7 w-9 cursor-pointer rounded border border-border bg-transparent p-0.5"
            />
            <input
              className={INPUT_CLS}
              value={draft.style?.accent ?? '#3b82f6'}
              onChange={(e) => { updateStyle({ accent: e.target.value }); }}
            />
          </div>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
          Corner radius ({draft.style?.radius ?? 8}px)
          <input
            type="range"
            min={0}
            max={20}
            value={draft.style?.radius ?? 8}
            onChange={(e) => { updateStyle({ radius: Number(e.target.value) }); }}
            className="mt-1.5 accent-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
          Density
          <select
            className={INPUT_CLS}
            value={draft.style?.density ?? 'normal'}
            onChange={(e) => { updateStyle({ density: e.target.value as 'compact' | 'normal' | 'spacious' }); }}
          >
            <option value="compact">Compact</option>
            <option value="normal">Normal</option>
            <option value="spacious">Spacious</option>
          </select>
        </label>
      </div>

      {draft.kind === 'custom-html' ? (
        <>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-foreground">Structured JSON fields (enforced with Zod)</span>
              <button type="button" onClick={addField} className={BTN_SECONDARY}>
                <PlusIcon className="size-3.5" /> Add field
              </button>
            </div>
            <div className="flex flex-col gap-1.5">
              {(draft.fields ?? []).map((field, index) => (
                <div key={index} className="grid grid-cols-[1fr_110px_auto_auto] items-center gap-2">
                  <input
                    className={INPUT_CLS}
                    placeholder="fieldName"
                    value={field.name}
                    onChange={(e) => { updateField(index, { name: e.target.value.replace(/[^a-zA-Z0-9_]/g, '') }); }}
                  />
                  <select
                    className={INPUT_CLS}
                    value={field.type}
                    onChange={(e) => { updateField(index, { type: e.target.value as CustomFieldSpec['type'] }); }}
                  >
                    <option value="string">Text</option>
                    <option value="stringList">Text list</option>
                    <option value="items">Card items</option>
                  </select>
                  <label className="flex items-center gap-1 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={field.required === true}
                      onChange={(e) => { updateField(index, { required: e.target.checked }); }}
                    />
                    Required
                  </label>
                  <button
                    type="button"
                    aria-label="Remove field"
                    onClick={() => { removeField(index); }}
                    className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-destructive-foreground"
                  >
                    <Trash2Icon className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
            HTML template (use {'{{field}}'} and {'{{#each items}}...{{/each}}'})
            <textarea
              rows={7}
              className={TEXTAREA_CLS}
              value={draft.htmlTemplate ?? ''}
              onChange={(e) => { setDraft({ ...draft, htmlTemplate: e.target.value }); }}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
            CSS styles (theme vars: --tpl-fg, --tpl-muted, --tpl-surface, --tpl-card, --tpl-border, --tpl-accent)
            <textarea
              rows={5}
              className={TEXTAREA_CLS}
              value={draft.css ?? ''}
              onChange={(e) => { setDraft({ ...draft, css: e.target.value }); }}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
            Sample JSON (for live preview)
            <textarea
              rows={6}
              className={TEXTAREA_CLS}
              value={draft.sampleJson ?? ''}
              onChange={(e) => { setDraft({ ...draft, sampleJson: e.target.value }); }}
            />
          </label>
        </>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">Live preview</span>
        <TemplatePreview template={draft} dark={dark} />
      </div>

      {validationError !== null ? (
        <p role="alert" className="text-xs text-destructive-foreground">{validationError}</p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
        <div>
          {draft.builtIn && onReset !== undefined ? (
            <button type="button" disabled={saving} onClick={() => { void onReset(); }} className={BTN_SECONDARY}>
              <RotateCcwIcon className="size-3.5" /> Reset to default
            </button>
          ) : null}
          {!draft.builtIn && onDelete !== undefined ? (
            <button type="button" disabled={saving} onClick={() => { void onDelete(); }} className={BTN_SECONDARY}>
              <Trash2Icon className="size-3.5" /> Delete template
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onCancel} className={BTN_SECONDARY}>Cancel</button>
          <button type="button" disabled={saving} onClick={handleSave} className={BTN_PRIMARY}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function VisualTemplatesSettings(): React.JSX.Element {
  const dark = useThemeStore((s) => s.appearance) === 'dark';
  const templates = useVisualTemplatesStore((s) => s.templates);
  const loaded = useVisualTemplatesStore((s) => s.loaded);
  const saving = useVisualTemplatesStore((s) => s.saving);
  const error = useVisualTemplatesStore((s) => s.error);
  const load = useVisualTemplatesStore((s) => s.load);
  const save = useVisualTemplatesStore((s) => s.save);
  const resetBuiltIn = useVisualTemplatesStore((s) => s.resetBuiltIn);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const toggleEnabled = (id: string, enabled: boolean): void => {
    const next = templates.map((t) => (t.id === id ? { ...t, enabled } : t));
    void save(next);
  };

  const addCustomTemplate = (): void => {
    const created = createCustomTemplateScaffold(templates.map((t) => t.id));
    const next = [...templates, created];
    void save(next).then(() => { setEditingId(created.id); });
  };

  const saveOne = async (originalId: string, updated: VisualTemplateConfig): Promise<void> => {
    const next = templates.map((t) => (t.id === originalId ? updated : t));
    await save(next);
    setEditingId(null);
  };

  const deleteCustom = async (id: string): Promise<void> => {
    const next = templates.filter((t) => t.id !== id);
    await save(next);
    setEditingId(null);
  };

  return (
    <SettingsSection
      title="Visual templates"
      action={(
        <button type="button" disabled={saving} onClick={addCustomTemplate} className={BTN_PRIMARY}>
          <PlusIcon className="size-3.5" /> New template
        </button>
      )}
    >
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        Models output structured JSON validated with Zod instead of raw HTML and CSS. Conductor fills these preconfigured templates automatically.
      </p>
      {error !== null ? (
        <p role="alert" className="px-3 text-xs text-destructive-foreground sm:px-4">{error}</p>
      ) : null}
      <SettingsGroup>
        {templates.map((template) => {
          const isEditing = editingId === template.id;
          return (
            <SettingsRow
              key={template.id}
              title={(
                <span className="flex flex-wrap items-center gap-1.5">
                  <span>{template.name}</span>
                  <Badge tone={template.builtIn ? 'neutral' : 'info'}>{template.builtIn ? 'Built-in' : 'Custom'}</Badge>
                  <code className="rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{template.id}</code>
                </span>
              )}
              description={template.description}
              control={(
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => { setEditingId(isEditing ? null : template.id); }}
                    className={BTN_SECONDARY}
                  >
                    {isEditing ? 'Close' : 'Configure'}
                  </button>
                  <Switch
                    label={`Enable ${template.name}`}
                    checked={template.enabled}
                    disabled={saving}
                    onChange={(enabled) => { toggleEnabled(template.id, enabled); }}
                  />
                </div>
              )}
            >
              {isEditing ? (
                <TemplateEditor
                  template={template}
                  dark={dark}
                  saving={saving}
                  onSave={(next) => saveOne(template.id, next)}
                  onCancel={() => { setEditingId(null); }}
                  onReset={template.builtIn ? () => resetBuiltIn(template.id) : undefined}
                  onDelete={!template.builtIn ? () => deleteCustom(template.id) : undefined}
                />
              ) : null}
            </SettingsRow>
          );
        })}
      </SettingsGroup>
    </SettingsSection>
  );
}
