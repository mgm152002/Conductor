// Preconfigured visual templates managed in Settings.
// Built-in templates use Conductor's deterministic SVG layout engine; custom
// templates define typed JSON fields (enforced with Zod) and an HTML/SVG
// template filled with {{placeholders}} and {{#each list}}...{{/each}} blocks.

import { z } from 'zod';

export const VISUAL_TEMPLATES_SETTING_KEY = 'visuals.templates';

export const BUILT_IN_TEMPLATE_IDS = [
  'uml-class',
  'flowchart',
  'architecture',
  'sequence',
  'timeline',
  'comparison',
] as const;

export type BuiltInTemplateId = (typeof BUILT_IN_TEMPLATE_IDS)[number];

export const visualTemplateStyleSchema = z.object({
  accent: z.string().regex(/^#[0-9a-fA-F]{3,8}$/).optional(),
  radius: z.number().min(0).max(24).optional(),
  density: z.enum(['compact', 'normal', 'spacious']).optional(),
});

export type VisualTemplateStyle = z.infer<typeof visualTemplateStyleSchema>;

export const customFieldSpecSchema = z.object({
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/),
  label: z.string().max(60).optional(),
  type: z.enum(['string', 'stringList', 'items']),
  required: z.boolean().optional(),
  description: z.string().max(160).optional(),
});

export type CustomFieldSpec = z.infer<typeof customFieldSpecSchema>;

export const visualTemplateConfigSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  name: z.string().min(1).max(60),
  description: z.string().min(1).max(200),
  enabled: z.boolean(),
  builtIn: z.boolean(),
  kind: z.enum(['layout', 'custom-html']),
  style: visualTemplateStyleSchema.optional(),
  fields: z.array(customFieldSpecSchema).max(20).optional(),
  htmlTemplate: z.string().max(20_000).optional(),
  css: z.string().max(10_000).optional(),
  sampleJson: z.string().max(10_000).optional(),
});

export type VisualTemplateConfig = z.infer<typeof visualTemplateConfigSchema>;

export const visualTemplatesListSchema = z.array(visualTemplateConfigSchema).max(50);

export const BUILT_IN_VISUAL_TEMPLATES: readonly VisualTemplateConfig[] = [
  {
    id: 'uml-class',
    name: 'UML Class Diagram',
    description: 'Classes, interfaces, abstract types, fields, methods, and UML relationships (extends, implements, uses, creates, association, composition, aggregation).',
    enabled: true,
    builtIn: true,
    kind: 'layout',
    style: { accent: '#3b82f6', radius: 8, density: 'normal' },
    sampleJson: JSON.stringify({
      template: 'uml-class',
      title: 'Iterator Pattern',
      classes: [
        { id: 'client', name: 'Client', stereotype: 'class', methods: ['+ main()'] },
        { id: 'agg', name: 'Aggregate<T>', stereotype: 'interface', methods: ['+ createIterator(): Iterator<T>'] },
        { id: 'iter', name: 'Iterator<T>', stereotype: 'interface', methods: ['+ hasNext(): boolean', '+ next(): T'] },
        { id: 'cagg', name: 'ConcreteAggregate<T>', fields: ['- items: T[]'], methods: ['+ createIterator(): Iterator<T>'] },
        { id: 'citer', name: 'ConcreteIterator<T>', fields: ['- collection: ConcreteAggregate', '- index: int'], methods: ['+ hasNext(): boolean', '+ next(): T'] },
      ],
      relations: [
        { from: 'client', to: 'agg', kind: 'uses', label: 'uses' },
        { from: 'client', to: 'iter', kind: 'uses', label: 'uses' },
        { from: 'cagg', to: 'agg', kind: 'implements' },
        { from: 'citer', to: 'iter', kind: 'implements' },
        { from: 'cagg', to: 'citer', kind: 'creates', label: '«creates»' },
        { from: 'citer', to: 'cagg', kind: 'association', label: 'traverses' },
      ],
    }, null, 2),
  },
  {
    id: 'flowchart',
    name: 'Flowchart',
    description: 'Process flows, decision trees, and step-by-step workflows with start, process, decision, and end nodes.',
    enabled: true,
    builtIn: true,
    kind: 'layout',
    style: { accent: '#10b981', radius: 10, density: 'normal' },
    sampleJson: JSON.stringify({
      template: 'flowchart',
      title: 'Request Pipeline',
      direction: 'LR',
      nodes: [
        { id: 'start', label: 'Incoming Request', kind: 'start' },
        { id: 'auth', label: 'Valid Token?', kind: 'decision' },
        { id: 'handle', label: 'Process Handler', detail: 'Query DB & build response', kind: 'process' },
        { id: 'reject', label: '401 Unauthorized', kind: 'end' },
        { id: 'ok', label: '200 OK', kind: 'end' },
      ],
      edges: [
        { from: 'start', to: 'auth' },
        { from: 'auth', to: 'handle', label: 'Yes' },
        { from: 'auth', to: 'reject', label: 'No' },
        { from: 'handle', to: 'ok' },
      ],
    }, null, 2),
  },
  {
    id: 'architecture',
    name: 'Architecture Diagram',
    description: 'System architecture organized into horizontal layers/tiers with services, components, badges, and connections.',
    enabled: true,
    builtIn: true,
    kind: 'layout',
    style: { accent: '#6366f1', radius: 10, density: 'normal' },
    sampleJson: JSON.stringify({
      template: 'architecture',
      title: 'Web Platform Architecture',
      layers: [
        {
          name: 'Clients',
          nodes: [
            { id: 'web', label: 'Web App', subtitle: 'React SPA', badge: 'UI' },
            { id: 'mobile', label: 'Mobile App', subtitle: 'iOS / Android', badge: 'UI' },
          ],
        },
        {
          name: 'Services',
          nodes: [
            { id: 'api', label: 'API Gateway', subtitle: 'Auth & routing', badge: 'REST' },
            { id: 'worker', label: 'Job Worker', subtitle: 'Async queue' },
          ],
        },
        {
          name: 'Data',
          nodes: [
            { id: 'db', label: 'PostgreSQL', subtitle: 'Primary store', badge: 'SQL' },
            { id: 'cache', label: 'Redis', subtitle: 'Session & cache' },
          ],
        },
      ],
      edges: [
        { from: 'web', to: 'api', label: 'HTTPS' },
        { from: 'mobile', to: 'api', label: 'HTTPS' },
        { from: 'api', to: 'db' },
        { from: 'api', to: 'cache' },
        { from: 'worker', to: 'db' },
      ],
    }, null, 2),
  },
  {
    id: 'sequence',
    name: 'Sequence Diagram',
    description: 'Interactions over time between participants/actors with synchronous, asynchronous, and reply messages.',
    enabled: true,
    builtIn: true,
    kind: 'layout',
    style: { accent: '#0ea5e9', radius: 8, density: 'normal' },
    sampleJson: JSON.stringify({
      template: 'sequence',
      title: 'OAuth Login Flow',
      participants: [
        { id: 'user', label: 'Browser' },
        { id: 'app', label: 'App Server' },
        { id: 'idp', label: 'Identity Provider' },
      ],
      messages: [
        { from: 'user', to: 'app', label: 'GET /login', kind: 'sync' },
        { from: 'app', to: 'idp', label: 'Redirect + PKCE', kind: 'async' },
        { from: 'idp', to: 'app', label: 'Authorization code', kind: 'reply' },
        { from: 'app', to: 'user', label: 'Set session cookie', kind: 'reply' },
      ],
    }, null, 2),
  },
  {
    id: 'timeline',
    name: 'Timeline & Roadmap',
    description: 'Chronological milestones, release phases, or project roadmaps with dates and completion status.',
    enabled: true,
    builtIn: true,
    kind: 'layout',
    style: { accent: '#f59e0b', radius: 10, density: 'normal' },
    sampleJson: JSON.stringify({
      template: 'timeline',
      title: 'Q1 Launch Roadmap',
      items: [
        { date: 'Jan', title: 'Architecture & Spec', summary: 'Finalize schemas and API contracts', status: 'done' },
        { date: 'Feb', title: 'Core Implementation', summary: 'Build services and renderer', status: 'active' },
        { date: 'Mar', title: 'Beta & GA Release', summary: 'Performance tuning and rollout', status: 'upcoming' },
      ],
    }, null, 2),
  },
  {
    id: 'comparison',
    name: 'Comparison Matrix',
    description: 'Side-by-side comparison of options, technologies, or trade-offs across structured criteria.',
    enabled: true,
    builtIn: true,
    kind: 'layout',
    style: { accent: '#8b5cf6', radius: 10, density: 'normal' },
    sampleJson: JSON.stringify({
      template: 'comparison',
      title: 'Database Options',
      columns: [
        { id: 'pg', title: 'PostgreSQL', badge: 'Relational' },
        { id: 'sqlite', title: 'SQLite', badge: 'Embedded' },
      ],
      rows: [
        { label: 'Concurrency', values: ['High (MVCC)', 'Single writer'] },
        { label: 'Deployment', values: ['Managed / Server', 'Zero-config file'] },
        { label: 'Best for', values: ['Multi-user backends', 'Local-first apps'] },
      ],
    }, null, 2),
  },
];

export function isBuiltInTemplateId(id: string): id is BuiltInTemplateId {
  return (BUILT_IN_TEMPLATE_IDS as readonly string[]).includes(id);
}

/**
 * Merge persisted settings with built-in defaults: every built-in template
 * always exists (with user overrides applied), followed by any valid custom
 * templates defined in Settings.
 */
export function resolveVisualTemplates(saved: unknown): VisualTemplateConfig[] {
  const parsed = visualTemplatesListSchema.safeParse(saved);
  if (!parsed.success) return BUILT_IN_VISUAL_TEMPLATES.map((t) => ({ ...t, style: t.style !== undefined ? { ...t.style } : undefined }));

  const savedById = new Map(parsed.data.map((t) => [t.id, t]));
  const merged: VisualTemplateConfig[] = BUILT_IN_VISUAL_TEMPLATES.map((base) => {
    const override = savedById.get(base.id);
    if (override === undefined) return { ...base, style: base.style !== undefined ? { ...base.style } : undefined };
    return {
      ...base,
      name: override.name,
      description: override.description,
      enabled: override.enabled,
      style: { ...base.style, ...override.style },
    };
  });

  for (const item of parsed.data) {
    if (!isBuiltInTemplateId(item.id) && item.kind === 'custom-html') {
      merged.push({ ...item, builtIn: false });
    }
  }
  return merged;
}

/** Starter scaffold when the user creates a new custom template in Settings. */
export function createCustomTemplateScaffold(existingIds: readonly string[]): VisualTemplateConfig {
  let n = 1;
  while (existingIds.includes(`custom-card-${n}`)) n += 1;
  const id = `custom-card-${n}`;
  return {
    id,
    name: `Custom Template ${n}`,
    description: 'Structured summary card with title, subtitle, and list of items.',
    enabled: true,
    builtIn: false,
    kind: 'custom-html',
    style: { accent: '#3b82f6', radius: 10, density: 'normal' },
    fields: [
      { name: 'title', label: 'Title', type: 'string', required: true, description: 'Heading of the visual' },
      { name: 'subtitle', label: 'Subtitle', type: 'string', required: false, description: 'Optional short summary' },
      { name: 'items', label: 'Items', type: 'items', required: true, description: 'Cards with title, subtitle, and badge' },
    ],
    htmlTemplate: [
      '<div class="tpl-card">',
      '  <div class="tpl-header">',
      '    <h3>{{title}}</h3>',
      '    <p>{{subtitle}}</p>',
      '  </div>',
      '  <div class="tpl-grid">',
      '    {{#each items}}',
      '    <div class="tpl-item">',
      '      <div class="tpl-item-top"><strong>{{title}}</strong><span class="tpl-badge">{{badge}}</span></div>',
      '      <p>{{subtitle}}</p>',
      '    </div>',
      '    {{/each}}',
      '  </div>',
      '</div>',
    ].join('\n'),
    css: [
      '.tpl-card { font-family: -apple-system, system-ui, sans-serif; padding: 16px; border-radius: 12px; border: 1px solid var(--tpl-border); background: var(--tpl-surface); color: var(--tpl-fg); }',
      '.tpl-header h3 { margin: 0 0 4px; font-size: 16px; }',
      '.tpl-header p { margin: 0 0 14px; font-size: 12px; color: var(--tpl-muted); }',
      '.tpl-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }',
      '.tpl-item { padding: 10px 12px; border-radius: 8px; border: 1px solid var(--tpl-border); background: var(--tpl-card); }',
      '.tpl-item-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }',
      '.tpl-item p { margin: 6px 0 0; font-size: 12px; color: var(--tpl-muted); }',
      '.tpl-badge { font-size: 10px; padding: 2px 6px; border-radius: 999px; background: var(--tpl-accent-soft); color: var(--tpl-accent); }',
    ].join('\n'),
    sampleJson: JSON.stringify({
      template: id,
      title: 'Key Highlights',
      subtitle: 'Filled automatically from structured JSON',
      items: [
        { title: 'Fast', subtitle: 'Validated with Zod before rendering', badge: 'Safe' },
        { title: 'Consistent', subtitle: 'Matches your configured template', badge: 'Theme' },
      ],
    }, null, 2),
  };
}
