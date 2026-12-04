import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_VISUAL_TEMPLATES,
  createCustomTemplateScaffold,
  parseVisualSpec,
  renderVisualTemplate,
  resolveVisualTemplates,
  visualPromptCatalog,
} from '../../src/shared/visual';
import { buildVisualOutputInstruction } from '../../src/shared/visual-output';
import { buildVisualSrcDoc } from '../../src/shared/visual-html';

describe('visual templates (Zod schema + deterministic renderer)', () => {
  it('validates and renders every built-in template sample in light and dark mode', () => {
    for (const tpl of BUILT_IN_VISUAL_TEMPLATES) {
      expect(tpl.sampleJson).toBeDefined();
      const parsed = parseVisualSpec(tpl.sampleJson!, BUILT_IN_VISUAL_TEMPLATES);
      expect(parsed.ok, `template ${tpl.id} should parse`).toBe(true);
      if (!parsed.ok) continue;

      const light = renderVisualTemplate(parsed.value, false);
      const dark = renderVisualTemplate(parsed.value, true);
      expect(light.format).toBe('svg');
      expect(dark.format).toBe('svg');
      expect(light.content).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(dark.content).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(light.width).toBeGreaterThan(0);
      expect(light.height).toBeGreaterThan(0);
    }
  });

  it('escapes generic angle brackets in UML class diagrams', () => {
    const uml = BUILT_IN_VISUAL_TEMPLATES.find((t) => t.id === 'uml-class')!;
    const parsed = parseVisualSpec(uml.sampleJson!, BUILT_IN_VISUAL_TEMPLATES);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const rendered = renderVisualTemplate(parsed.value, false);
    expect(rendered.content).toContain('Iterator&lt;T&gt;');
    expect(rendered.content).toContain('ConcreteIterator&lt;T&gt;');
    expect(rendered.content).toContain('«interface»');
  });

  it('rejects malformed JSON, unknown templates, and schema violations with readable Zod errors', () => {
    expect(parseVisualSpec('{not json')).toMatchObject({ ok: false, error: expect.stringContaining('not valid JSON') });
    expect(parseVisualSpec('{"template":"unknown-tpl"}')).toMatchObject({ ok: false, error: expect.stringContaining('Unknown visual template') });
    expect(parseVisualSpec('{"template":"uml-class","classes":[]}')).toMatchObject({ ok: false, error: expect.stringContaining('classes') });
    expect(parseVisualSpec('{"template":"sequence","participants":[{"id":"a","label":"A"}],"messages":[]}')).toMatchObject({ ok: false });
  });

  it('enforces custom template fields with Zod and safely escapes rendered HTML', () => {
    const custom = createCustomTemplateScaffold(BUILT_IN_VISUAL_TEMPLATES.map((t) => t.id));
    const templates = [...BUILT_IN_VISUAL_TEMPLATES, custom];

    // Missing required "title" fails Zod validation.
    const missingTitle = parseVisualSpec(JSON.stringify({ template: custom.id, items: [{ title: 'A' }] }), templates);
    expect(missingTitle.ok).toBe(false);

    // Valid payload renders and escapes HTML injection attempts.
    const valid = parseVisualSpec(JSON.stringify({
      template: custom.id,
      title: 'Hello <script>alert(1)</script>',
      subtitle: 'Safe & sound',
      items: [{ title: 'Item 1', subtitle: 'Detail', badge: 'OK' }],
    }), templates);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const rendered = renderVisualTemplate(valid.value, true);
    expect(rendered.format).toBe('html');
    expect(rendered.content).not.toContain('<script>');
    expect(rendered.content).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.content).toContain('Item 1');
  });

  it('merges saved overrides with built-in defaults and preserves custom templates', () => {
    const custom = createCustomTemplateScaffold(BUILT_IN_VISUAL_TEMPLATES.map((t) => t.id));
    const saved = [
      { ...BUILT_IN_VISUAL_TEMPLATES[0]!, enabled: false, style: { accent: '#ff0000', radius: 12, density: 'compact' as const } },
      custom,
    ];
    const resolved = resolveVisualTemplates(saved);
    expect(resolved.length).toBe(BUILT_IN_VISUAL_TEMPLATES.length + 1);
    expect(resolved.find((t) => t.id === 'uml-class')?.enabled).toBe(false);
    expect(resolved.find((t) => t.id === 'uml-class')?.style?.accent).toBe('#ff0000');
    expect(resolved.find((t) => t.id === custom.id)?.builtIn).toBe(false);
  });

  it('generates a single-line prompt instruction reflecting enabled templates only', () => {
    const disabled = BUILT_IN_VISUAL_TEMPLATES.map((t) => (t.id === 'timeline' ? { ...t, enabled: false } : t));
    const catalog = visualPromptCatalog(disabled);
    expect(catalog).not.toContain('timeline (');
    expect(catalog).toContain('uml-class (');
    const instruction = buildVisualOutputInstruction(disabled);
    expect(instruction).not.toContain('\n');
    expect(instruction).toContain('language "visual"');
  });
});

describe('SVG animation safety', () => {
  it('does not apply CSS transform animations or fill-mode both to SVG descendants', () => {
    const doc = buildVisualSrcDoc('<svg viewBox="0 0 200 100"><g transform="translate(80, 20)"><rect width="40" height="20"/></g></svg>', false);
    expect(doc).toContain('cv-fade');
    expect(doc).not.toContain('cv-grow');
    expect(doc).not.toContain('both;');
  });
});
