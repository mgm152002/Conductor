import { describe, expect, it, vi } from 'vitest';
import { BUILT_IN_VISUAL_TEMPLATES } from '@shared/visual';
import { prepareSpec } from '../../src/renderer/lib/artifact-visuals';

const raster = { width: 500, height: 300, dataBase64: 'YQ==' };
const mermaid = async () => '<svg id="flow"></svg>';

describe('embedded artifact visuals', () => {
  it('preserves the order of template, HTML and Mermaid drawings and surrounding content', async () => {
    const paint = vi.fn(async (_fragment: string) => raster);
    const content = [
      'Before', '```visual', BUILT_IN_VISUAL_TEMPLATES[0]!.sampleJson, '```',
      '```html', '<h2>Flow</h2><svg></svg>', '```', '```mermaid', 'graph LR; A-->B', '```', 'After',
    ].join('\n');
    const result = await prepareSpec({ kind: 'document', title: 'Review', content }, paint, mermaid);
    expect(result.missing).toBe(0);
    expect(paint.mock.calls[0]![0]).toMatch(/^<svg/);
    expect(paint.mock.calls[1]![0]).toBe('<h2>Flow</h2><svg></svg>');
    expect(paint.mock.calls[2]![0]).toContain('id="flow"');
    expect(result.spec.content).toMatch(/Before\s+\[\[conductor-image:img-0\]\]\s+\[\[conductor-image:img-1\]\]\s+\[\[conductor-image:img-2\]\]\s+After/);
  });

  it('isolates oversized captures and places a slide image after a final heading', async () => {
    const result = await prepareSpec({
      kind: 'pdf', title: 'Review', content: '```svg\n<svg id="tall"></svg>\n```\n## Results',
      slides: [{ title: 'Results', svg: '<svg/>', bullets: [] }],
    }, async (source) => source.includes('tall') ? { ...raster, height: 5000 } : raster, mermaid);
    expect(result.images).toEqual({ 'slide-0': raster });
    expect(result.missing).toBe(1);
    expect(result.spec.content).toMatch(/## Results\s+\[\[conductor-image:slide-0\]\]/);
  });
});
