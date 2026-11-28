import { describe, expect, it } from 'vitest';
import { chartRows, formatValue, niceTicks, parseChartSpec, valueDomain } from '../../src/shared/chart/spec';
import { splitVisualBlocks } from '../../src/renderer/lib/visuals';

const bar = {
  type: 'bar',
  title: 'Revenue',
  x: 'month',
  series: [{ field: 'web', label: 'Web' }, 'ios'],
  data: [
    { month: 'Jan', web: 10, ios: 4 },
    { month: 'Feb', web: '12', ios: null },
  ],
};

describe('parseChartSpec', () => {
  it('normalizes shorthand fields and coerces numeric strings', () => {
    const result = parseChartSpec(JSON.stringify(bar));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.chart.categories).toEqual(['Jan', 'Feb']);
    expect(result.chart.series).toEqual([{ field: 'web', label: 'Web' }, { field: 'ios', label: 'ios' }]);
    expect(result.chart.values).toEqual([[10, 12], [4, null]]);
    expect(result.chart.format).toBe('number');
  });

  it('accepts a single series given as a string', () => {
    const result = parseChartSpec(JSON.stringify({ type: 'line', x: 'd', series: 'v', y: { label: 'Visits' }, data: [{ d: 'a', v: 1 }] }));
    expect(result.ok && result.chart.series).toEqual([{ field: 'v', label: 'Visits' }]);
  });

  it('reports invalid JSON and schema problems readably', () => {
    expect(parseChartSpec('{nope')).toEqual({ ok: false, error: 'The chart spec is not valid JSON.' });
    const bad = parseChartSpec(JSON.stringify({ ...bar, type: 'radar' }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('"type"');
  });

  it('rejects a series with no numbers and a missing x value', () => {
    const noNumbers = parseChartSpec(JSON.stringify({ type: 'bar', x: 'm', series: ['v'], data: [{ m: 'a', v: 'n/a' }] }));
    expect(noNumbers).toMatchObject({ ok: false });
    const missingX = parseChartSpec(JSON.stringify({ type: 'bar', x: 'm', series: ['v'], data: [{ v: 1 }] }));
    expect(missingX).toEqual({ ok: false, error: 'Row 1 has no "m" value for the x field.' });
  });

  it('caps series at eight', () => {
    const fields = Array.from({ length: 9 }, (_, i) => `s${i}`);
    const row = Object.fromEntries([['x', 'a'], ...fields.map((f) => [f, 1])]);
    expect(parseChartSpec(JSON.stringify({ type: 'line', x: 'x', series: fields, data: [row] })).ok).toBe(false);
  });

  it('folds a long donut tail into Other and refuses negatives', () => {
    const data = Array.from({ length: 10 }, (_, i) => ({ k: `k${i}`, v: 1 }));
    const result = parseChartSpec(JSON.stringify({ type: 'donut', x: 'k', series: 'v', data }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.chart.categories).toHaveLength(8);
      expect(result.chart.categories.at(-1)).toBe('Other');
      expect(result.chart.values[0]!.at(-1)).toBe(3);
    }
    expect(parseChartSpec(JSON.stringify({ type: 'donut', x: 'k', series: 'v', data: [{ k: 'a', v: -1 }] })).ok).toBe(false);
  });

  it('only stacks bar and area charts with more than one series', () => {
    const line = parseChartSpec(JSON.stringify({ ...bar, type: 'line', stacked: true }));
    expect(line.ok && line.chart.stacked).toBe(false);
    const stacked = parseChartSpec(JSON.stringify({ ...bar, stacked: true }));
    expect(stacked.ok && stacked.chart.stacked).toBe(true);
  });
});

describe('scales and formatting', () => {
  it('produces round ticks that cover the domain', () => {
    expect(niceTicks(0, 97)).toEqual({ min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });
    const t = niceTicks(-3, 7);
    expect(t.min).toBeLessThanOrEqual(-3);
    expect(t.max).toBeGreaterThanOrEqual(7);
    expect(niceTicks(0, 0).ticks.length).toBeGreaterThan(1);
  });

  it('measures stacked domains from summed values and bars from zero', () => {
    const stacked = parseChartSpec(JSON.stringify({ ...bar, stacked: true }));
    if (stacked.ok) expect(valueDomain(stacked.chart)).toEqual({ min: 0, max: 14 });
    const line = parseChartSpec(JSON.stringify({ type: 'line', x: 'd', series: 'v', data: [{ d: 'a', v: 50 }, { d: 'b', v: 60 }] }));
    if (line.ok) expect(valueDomain(line.chart)).toEqual({ min: 50, max: 60 });
  });

  it('formats percent, currency and compact values', () => {
    expect(formatValue({ format: 'percent', currency: 'USD' }, 12.345)).toBe('12.3%');
    expect(formatValue({ format: 'currency', currency: 'USD' }, 1234.5)).toBe('$1,234.50');
    expect(formatValue({ format: 'number', currency: 'USD' }, 1_500_000, true)).toBe('1.5M');
    expect(formatValue({ format: 'number', currency: 'USD', unit: 'ms' }, 12)).toBe('12 ms');
    expect(formatValue({ format: 'number', currency: 'USD' }, null)).toBe('—');
  });

  it('builds table rows for the table view', () => {
    const result = parseChartSpec(JSON.stringify(bar));
    if (result.ok) expect(chartRows(result.chart)).toEqual({ header: ['', 'Web', 'ios'], rows: [['Jan', '10', '4'], ['Feb', '12', '—']] });
  });
});

describe('chart fences', () => {
  it('splits a chart block out of prose', () => {
    const segments = splitVisualBlocks('Here:\n\n```chart\n{"type":"bar"}\n```\n\nDone');
    expect(segments.map((s) => s.type)).toEqual(['markdown', 'chart', 'markdown']);
    expect(segments[1]).toMatchObject({ type: 'chart', code: '{"type":"bar"}\n', complete: true });
  });

  it('marks an unclosed chart block as assembling', () => {
    expect(splitVisualBlocks('```chart\n{"type":')).toEqual([{ type: 'chart', code: '{"type":', complete: false }]);
  });
});

describe('a2ui fences', () => {
  it('splits an a2ui block out of prose', () => {
    const segments = splitVisualBlocks('Choose:\n```a2ui\n[{"version":"1.0"}]\n```\nThanks');
    expect(segments.map((s) => s.type)).toEqual(['markdown', 'a2ui', 'markdown']);
  });
});
