// Zod schemas that strictly enforce the structured JSON models emit for
// preconfigured visual templates (both built-in layouts and custom templates
// managed in Settings).

import { z } from 'zod';
import {
  BUILT_IN_VISUAL_TEMPLATES,
  type CustomFieldSpec,
  type VisualTemplateConfig,
} from './templates';

// ---- Built-in template schemas ----

const umlClassNodeSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().min(1).max(80),
  stereotype: z.enum(['class', 'interface', 'abstract', 'enum']).optional(),
  fields: z.array(z.string().min(1).max(120)).max(20).optional(),
  methods: z.array(z.string().min(1).max(120)).max(20).optional(),
});

const umlRelationSchema = z.object({
  from: z.string().min(1).max(60),
  to: z.string().min(1).max(60),
  kind: z.enum(['extends', 'implements', 'uses', 'creates', 'association', 'composition', 'aggregation']).default('association'),
  label: z.string().max(60).optional(),
});

export const umlClassSpecSchema = z.object({
  template: z.literal('uml-class'),
  title: z.string().max(120).optional(),
  classes: z.array(umlClassNodeSchema).min(1).max(18),
  relations: z.array(umlRelationSchema).max(40).default([]),
});

const flowNodeSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(100),
  detail: z.string().max(160).optional(),
  kind: z.enum(['start', 'process', 'decision', 'end']).default('process'),
});

const flowEdgeSchema = z.object({
  from: z.string().min(1).max(60),
  to: z.string().min(1).max(60),
  label: z.string().max(60).optional(),
});

export const flowchartSpecSchema = z.object({
  template: z.literal('flowchart'),
  title: z.string().max(120).optional(),
  direction: z.enum(['TB', 'LR']).default('TB'),
  nodes: z.array(flowNodeSchema).min(1).max(24),
  edges: z.array(flowEdgeSchema).max(50).default([]),
});

const archNodeSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(80),
  subtitle: z.string().max(120).optional(),
  badge: z.string().max(24).optional(),
});

const archLayerSchema = z.object({
  name: z.string().min(1).max(60),
  nodes: z.array(archNodeSchema).min(1).max(8),
});

export const architectureSpecSchema = z.object({
  template: z.literal('architecture'),
  title: z.string().max(120).optional(),
  layers: z.array(archLayerSchema).min(1).max(8),
  edges: z.array(flowEdgeSchema).max(40).default([]),
});

const sequenceParticipantSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(60),
});

const sequenceMessageSchema = z.object({
  from: z.string().min(1).max(60),
  to: z.string().min(1).max(60),
  label: z.string().min(1).max(120),
  kind: z.enum(['sync', 'async', 'reply']).default('sync'),
});

export const sequenceSpecSchema = z.object({
  template: z.literal('sequence'),
  title: z.string().max(120).optional(),
  participants: z.array(sequenceParticipantSchema).min(2).max(10),
  messages: z.array(sequenceMessageSchema).min(1).max(30),
});

const timelineItemSchema = z.object({
  date: z.string().min(1).max(40),
  title: z.string().min(1).max(80),
  summary: z.string().max(180).optional(),
  status: z.enum(['done', 'active', 'upcoming']).default('upcoming'),
});

export const timelineSpecSchema = z.object({
  template: z.literal('timeline'),
  title: z.string().max(120).optional(),
  items: z.array(timelineItemSchema).min(1).max(12),
});

const comparisonColumnSchema = z.object({
  id: z.string().min(1).max(60),
  title: z.string().min(1).max(60),
  badge: z.string().max(30).optional(),
});

const comparisonRowSchema = z.object({
  label: z.string().min(1).max(80),
  values: z.array(z.string().max(200)).min(1).max(8),
});

export const comparisonSpecSchema = z.object({
  template: z.literal('comparison'),
  title: z.string().max(120).optional(),
  columns: z.array(comparisonColumnSchema).min(2).max(6),
  rows: z.array(comparisonRowSchema).min(1).max(20),
});

export const builtInVisualSpecSchema = z.discriminatedUnion('template', [
  umlClassSpecSchema,
  flowchartSpecSchema,
  architectureSpecSchema,
  sequenceSpecSchema,
  timelineSpecSchema,
  comparisonSpecSchema,
]);

export type BuiltInVisualSpec = z.infer<typeof builtInVisualSpecSchema>;
export type UmlClassSpec = z.infer<typeof umlClassSpecSchema>;
export type FlowchartSpec = z.infer<typeof flowchartSpecSchema>;
export type ArchitectureSpec = z.infer<typeof architectureSpecSchema>;
export type SequenceSpec = z.infer<typeof sequenceSpecSchema>;
export type TimelineSpec = z.infer<typeof timelineSpecSchema>;
export type ComparisonSpec = z.infer<typeof comparisonSpecSchema>;

export const customItemSchema = z.object({
  title: z.string().min(1).max(120),
  subtitle: z.string().max(240).optional(),
  badge: z.string().max(40).optional(),
  details: z.array(z.string().max(160)).max(12).optional(),
});

export type CustomItem = z.infer<typeof customItemSchema>;

/** Build a Zod schema dynamically for a user-defined custom template. */
export function buildCustomTemplateSchema(template: VisualTemplateConfig): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const shape: Record<string, z.ZodTypeAny> = {
    template: z.literal(template.id),
    title: z.string().max(120).optional(),
  };
  for (const field of template.fields ?? []) {
    shape[field.name] = fieldSchema(field);
  }
  return z.object(shape);
}

function fieldSchema(field: CustomFieldSpec): z.ZodTypeAny {
  const base: z.ZodTypeAny = field.type === 'string'
    ? z.string().max(500)
    : field.type === 'stringList'
      ? z.array(z.string().max(240)).max(30)
      : z.array(customItemSchema).max(30);
  return field.required === true ? base : base.optional();
}

export type ParsedVisualSpec =
  | { kind: 'layout'; spec: BuiltInVisualSpec; template: VisualTemplateConfig }
  | { kind: 'custom-html'; data: Record<string, unknown>; template: VisualTemplateConfig };

export type VisualParseResult =
  | { ok: true; value: ParsedVisualSpec }
  | { ok: false; error: string };

function formatZodIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return 'Unknown schema validation error.';
  const where = issue.path.length > 0 ? ` at "${issue.path.join('.')}"` : '';
  return `Invalid visual JSON${where}: ${issue.message}.`;
}

/**
 * Parse and strictly validate a model-supplied ```visual JSON block against
 * the configured template's Zod schema.
 */
export function parseVisualSpec(
  source: string,
  templates: readonly VisualTemplateConfig[] = BUILT_IN_VISUAL_TEMPLATES,
): VisualParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { ok: false, error: 'The visual block is not valid JSON.' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'The visual JSON must be an object with a "template" field.' };
  }
  const templateId = (raw as Record<string, unknown>).template;
  if (typeof templateId !== 'string' || templateId.trim() === '') {
    return { ok: false, error: 'The visual JSON must specify a "template" id.' };
  }
  const template = templates.find((t) => t.id === templateId);
  if (template === undefined) {
    const available = templates.filter((t) => t.enabled).map((t) => `"${t.id}"`).join(', ');
    return { ok: false, error: `Unknown visual template "${templateId}". Available templates: ${available || 'none'}.` };
  }

  if (template.kind === 'layout') {
    const parsed = builtInVisualSpecSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: formatZodIssue(parsed.error) };
    return { ok: true, value: { kind: 'layout', spec: parsed.data, template } };
  }

  const schema = buildCustomTemplateSchema(template);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: formatZodIssue(parsed.error) };
  return { ok: true, value: { kind: 'custom-html', data: parsed.data, template } };
}

/** Compact one-line schema summary per built-in template for the agent prompt. */
const BUILT_IN_PROMPT_SHAPES: Record<string, string> = {
  'uml-class': '{"template":"uml-class","title"?:string,"classes":[{"id","name","stereotype"?:"class"|"interface"|"abstract"|"enum","fields"?:string[],"methods"?:string[]}],"relations":[{"from","to","kind":"extends"|"implements"|"uses"|"creates"|"association"|"composition"|"aggregation","label"?:string}]}',
  'flowchart': '{"template":"flowchart","title"?:string,"direction"?:"TB"|"LR","nodes":[{"id","label","detail"?:string,"kind"?:"start"|"process"|"decision"|"end"}],"edges":[{"from","to","label"?:string}]}',
  'architecture': '{"template":"architecture","title"?:string,"layers":[{"name","nodes":[{"id","label","subtitle"?:string,"badge"?:string}]}],"edges":[{"from","to","label"?:string}]}',
  'sequence': '{"template":"sequence","title"?:string,"participants":[{"id","label"}],"messages":[{"from","to","label","kind"?:"sync"|"async"|"reply"}]}',
  'timeline': '{"template":"timeline","title"?:string,"items":[{"date","title","summary"?:string,"status"?:"done"|"active"|"upcoming"}]}',
  'comparison': '{"template":"comparison","title"?:string,"columns":[{"id","title","badge"?:string}],"rows":[{"label","values":string[]}]}',
};

function customTemplatePromptShape(template: VisualTemplateConfig): string {
  const fields = (template.fields ?? []).map((f) => {
    const opt = f.required === true ? '' : '?';
    const type = f.type === 'string' ? 'string' : f.type === 'stringList' ? 'string[]' : '[{"title","subtitle"?:string,"badge"?:string,"details"?:string[]}]';
    return `"${f.name}"${opt}:${type}`;
  });
  return `{"template":"${template.id}",${fields.join(',')}}`;
}

/**
 * Single-line description of all enabled visual templates for the agent prompt.
 * Never contains newlines (prompts are "header\nJSON body").
 */
export function visualPromptCatalog(templates: readonly VisualTemplateConfig[] = BUILT_IN_VISUAL_TEMPLATES): string {
  const enabled = templates.filter((t) => t.enabled);
  if (enabled.length === 0) return '';
  return enabled.map((t) => {
    const shape = t.kind === 'layout' ? (BUILT_IN_PROMPT_SHAPES[t.id] ?? `{"template":"${t.id}"}`) : customTemplatePromptShape(t);
    const desc = t.description.replace(/\s+/g, ' ').trim();
    return `${t.id} (${desc}): ${shape}`;
  }).join('; ');
}
