import { describe, expect, it } from 'vitest';
import { chartSourceToSvg, chartToSvg as chartSvgMarkup } from '../../src/shared/chart/draw';
import { parseChartSpec } from '../../src/shared/chart/spec';
import { normalizeSvgForImage } from '../../src/renderer/lib/visuals';

function chart(spec: unknown) {
  const result = parseChartSpec(JSON.stringify(spec));
  if (!result.ok) throw new Error(result.error);
  return result.chart;
}

const data = [
  { m: 'Jan', a: 4, b: 2 },
  { m: 'Feb', a: 6, b: -1 },
  { m: 'Mar', a: 5, b: 3 },
];

describe('chartSvgMarkup', () => {
  it('draws one rounded bar per non-zero value with literal colours', () => {
    const { svg, width, height } = chartSvgMarkup(chart({ type: 'bar', title: 'Sales', x: 'm', series: ['a', 'b'], data }));
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('Sales');
    expect(svg).not.toContain('var(--');
    expect((svg.match(/<path d="M[^"]*Q/g) ?? []).length).toBe(6);
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    // Series colours follow fixed slot order: blue then orange.
    expect(svg).toContain('#257de0');
    expect(svg).toContain('#f47230');
  });

  it('includes a legend for two or more series and none for one', () => {
    const two = chartSvgMarkup(chart({ type: 'line', x: 'm', series: [{ field: 'a', label: 'Alpha' }, { field: 'b', label: 'Beta' }], data })).svg;
    expect(two).toMatch(/>Alpha<\/text>/);
    expect(two).toMatch(/>Beta<\/text>/);
    const one = chartSvgMarkup(chart({ type: 'line', x: 'm', series: [{ field: 'a', label: 'Alpha' }], data })).svg;
    expect(one).not.toMatch(/>Alpha<\/text>/);
  });

  it('uses the dark steps for a dark export', () => {
    const { svg } = chartSvgMarkup(chart({ type: 'area', x: 'm', series: ['a'], data }), true);
    expect(svg).toContain('#338ced');
    expect(svg).toContain('#000000');
  });

  it('draws a donut with a total and per-slice share', () => {
    const { svg } = chartSvgMarkup(chart({ type: 'donut', x: 'm', series: 'a', data }));
    expect(svg).toContain('Total');
    expect(svg).toContain('40%');
    expect((svg.match(/A104,104/g) ?? []).length).toBe(3);
  });

  it('handles stacked and horizontal bars, nulls and single points without NaN', () => {
    for (const spec of [
      { type: 'bar', x: 'm', series: ['a', 'b'], stacked: true, data },
      { type: 'bar', x: 'm', series: ['a', 'b'], horizontal: true, data },
      { type: 'area', x: 'm', series: ['a', 'b'], stacked: true, data },
      { type: 'line', x: 'm', series: ['a'], data: [{ m: 'x', a: 1 }, { m: 'y', a: null }, { m: 'z', a: 2 }] },
      { type: 'line', x: 'm', series: ['a'], data: [{ m: 'only', a: 7 }] },
    ]) {
      expect(chartSvgMarkup(chart(spec)).svg).not.toContain('NaN');
    }
  });

  it('survives the document image pipeline', () => {
    const svg = chartSourceToSvg(JSON.stringify({ type: 'bar', x: 'm', series: ['a'], data }));
    expect(svg).not.toBeNull();
    expect(normalizeSvgForImage(svg!)).toContain('<svg');
    expect(chartSourceToSvg('not json')).toBeNull();
  });
});

describe('ChartVisual in a reply', () => {
  it('renders a chart block in-app with theme tokens, and a bad spec as its source', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { Markdown } = await import('../../src/renderer/components/chat/Markdown');
    const good = renderToStaticMarkup(createElement(Markdown, {
      text: `Here you go:\n\n\`\`\`chart\n${JSON.stringify({ type: 'bar', title: 'Sales', x: 'm', series: ['a'], data })}\n\`\`\`\n`,
    }));
    expect(good).toContain('role="img"');
    expect(good).toContain('var(--border)');
    expect(good).toContain('Sales');
    expect(good).toContain('Table');
    const bad = renderToStaticMarkup(createElement(Markdown, { text: '```chart\n{"type":"pie"}\n```' }));
    expect(bad).toContain('The chart spec is invalid');
    expect(bad).toContain('{&quot;type&quot;:&quot;pie&quot;}');
    const streaming = renderToStaticMarkup(createElement(Markdown, { text: '```chart\n{"type":', live: true }));
    expect(streaming).toContain('Assembling visual');
  });
});

describe('chat links', () => {
  it('wrap at spaces instead of splitting words mid-letter', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { Markdown } = await import('../../src/renderer/components/chat/Markdown');
    const html = renderToStaticMarkup(createElement(Markdown, { text: 'See [Boardwalk Winter Wonderland](https://example.com/boardwalk).' }));
    expect(html).toContain('break-words');
    expect(html).not.toContain('break-all');
  });
});
