// Declarative charts: instead of hand-drawing SVG, the agent answers a data
// question with one fenced ```chart block holding a small JSON spec. The
// renderer validates it here and draws it with Conductor's own marks,
// palette and dark mode (see ChartVisual). This module is the pure, testable
// half: the schema, normalization into one internal shape, and scales.

import { z } from 'zod';

export const CHART_TYPES = ['bar', 'line', 'area', 'donut'] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export type ChartFormat = 'number' | 'percent' | 'currency' | 'compact';

/** More series than this is never a generated hue: it folds or facets. */
export const MAX_SERIES = 8;
export const MAX_ROWS = 500;

const fieldRef = z.union([
  z.string().min(1),
  z.object({ field: z.string().min(1), label: z.string().max(60).optional() }),
]);

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const chartSpecSchema = z.object({
  type: z.enum(CHART_TYPES),
  title: z.string().max(120).optional(),
  subtitle: z.string().max(200).optional(),
  x: fieldRef,
  y: z.object({
    label: z.string().max(60).optional(),
    format: z.enum(['number', 'percent', 'currency', 'compact']).optional(),
    currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
    unit: z.string().max(12).optional(),
  }).optional(),
  series: z.union([fieldRef, z.array(fieldRef).min(1).max(MAX_SERIES)]),
  data: z.array(z.record(z.string(), cell)).min(1).max(MAX_ROWS),
  stacked: z.boolean().optional(),
  horizontal: z.boolean().optional(),
});

export type ChartSpecInput = z.infer<typeof chartSpecSchema>;

export interface ChartSeries { field: string; label: string }

/** The one shape the renderer draws from: every value resolved to number | null. */
export interface Chart {
  type: ChartType;
  title?: string;
  subtitle?: string;
  xLabel?: string;
  yLabel?: string;
  format: ChartFormat;
  currency: string;
  unit?: string;
  stacked: boolean;
  horizontal: boolean;
  categories: string[];
  series: ChartSeries[];
  /** values[seriesIndex][categoryIndex] */
  values: (number | null)[][];
}

export type ChartParseResult = { ok: true; chart: Chart } | { ok: false; error: string };

function ref(input: z.infer<typeof fieldRef>): ChartSeries & { label: string; hasLabel: boolean } {
  return typeof input === 'string'
    ? { field: input, label: input, hasLabel: false }
    : { field: input.field, label: input.label ?? input.field, hasLabel: input.label !== undefined };
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[,\s$€£%]/g, '');
    if (cleaned === '') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Donuts read past ~7 slices as noise: the tail folds into "Other". */
const MAX_SLICES = 7;

/** Parse a ```chart block's source into a drawable chart, or a readable error. */
export function parseChartSpec(source: string): ChartParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { ok: false, error: 'The chart spec is not valid JSON.' };
  }
  const parsed = chartSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue !== undefined && issue.path.length > 0 ? ` at "${issue.path.join('.')}"` : '';
    return { ok: false, error: `The chart spec is invalid${where}: ${issue?.message ?? 'unknown problem'}.` };
  }
  const spec = parsed.data;
  const x = ref(spec.x);
  const series = (Array.isArray(spec.series) ? spec.series : [spec.series]).map(ref);
  if (new Set(series.map((s) => s.field)).size !== series.length) {
    return { ok: false, error: 'The chart spec lists the same series field twice.' };
  }
  const missingX = spec.data.findIndex((row) => !(x.field in row));
  if (missingX !== -1) return { ok: false, error: `Row ${missingX + 1} has no "${x.field}" value for the x field.` };
  for (const s of series) {
    if (!spec.data.some((row) => toNumber(row[s.field]) !== null)) {
      return { ok: false, error: `Series "${s.field}" has no numeric values in the data.` };
    }
  }

  let categories = spec.data.map((row) => String(row[x.field] ?? ''));
  let values = series.map((s) => spec.data.map((row) => toNumber(row[s.field])));
  let chartSeries: ChartSeries[] = series.map(({ field, label }) => ({ field, label }));

  if (spec.type === 'donut') {
    if (series.length !== 1) return { ok: false, error: 'A donut chart takes exactly one series.' };
    if (values[0]!.some((v) => v !== null && v < 0)) return { ok: false, error: 'A donut chart cannot show negative values.' };
    if (categories.length > MAX_SLICES + 1) {
      const kept = values[0]!.slice(0, MAX_SLICES);
      const rest = values[0]!.slice(MAX_SLICES).reduce<number>((sum, v) => sum + (v ?? 0), 0);
      categories = [...categories.slice(0, MAX_SLICES), 'Other'];
      values = [[...kept, rest]];
    }
  }
  if (spec.type !== 'donut' && series.length === 1 && !series[0]!.hasLabel && spec.y?.label !== undefined) {
    chartSeries = [{ field: series[0]!.field, label: spec.y.label }];
  }

  return {
    ok: true,
    chart: {
      type: spec.type,
      ...(spec.title !== undefined ? { title: spec.title } : {}),
      ...(spec.subtitle !== undefined ? { subtitle: spec.subtitle } : {}),
      ...(x.hasLabel ? { xLabel: x.label } : {}),
      ...(spec.y?.label !== undefined ? { yLabel: spec.y.label } : {}),
      format: spec.y?.format ?? 'number',
      currency: (spec.y?.currency ?? 'USD').toUpperCase(),
      ...(spec.y?.unit !== undefined ? { unit: spec.y.unit } : {}),
      stacked: spec.stacked === true && spec.type !== 'line' && spec.type !== 'donut' && series.length > 1,
      horizontal: spec.horizontal === true && spec.type === 'bar',
      categories,
      series: chartSeries,
      values,
    },
  };
}

/** Round step sizes (1, 2, 2.5, 5 × 10ⁿ) so axis ticks land on readable numbers. */
export function niceTicks(min: number, max: number, count = 5): { min: number; max: number; ticks: number[] } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, ticks: [0, 1] };
  if (min === max) {
    if (min === 0) return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
    const pad = Math.abs(min) * 0.5;
    return niceTicks(min > 0 ? 0 : min - pad, max > 0 ? max + pad : 0, count);
  }
  const rawStep = (max - min) / Math.max(1, count - 1);
  const power = 10 ** Math.floor(Math.log10(rawStep));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= rawStep) ?? 10) * power;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toPrecision(12)));
  return { min: lo, max: hi, ticks };
}

/** The value range the axis must cover, stacking where the chart stacks. */
export function valueDomain(chart: Chart): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  if (chart.stacked) {
    chart.categories.forEach((_, i) => {
      let pos = 0;
      let neg = 0;
      for (const row of chart.values) {
        const v = row[i] ?? 0;
        if (v >= 0) pos += v; else neg += v;
      }
      max = Math.max(max, pos);
      min = Math.min(min, neg);
    });
  } else {
    for (const row of chart.values) for (const v of row) if (v !== null) { min = Math.min(min, v); max = Math.max(max, v); }
  }
  // Bars and areas are measured from zero; a line may float.
  if (chart.type !== 'line') { min = Math.min(min, 0); max = Math.max(max, 0); }
  return { min, max };
}

export function formatValue(chart: Pick<Chart, 'format' | 'currency' | 'unit'>, value: number | null, compactAxis = false): string {
  if (value === null) return '—';
  const unit = chart.unit !== undefined ? ` ${chart.unit}` : '';
  const compact = compactAxis || chart.format === 'compact';
  switch (chart.format) {
    case 'percent':
      return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value)}%`;
    case 'currency':
      try {
        return new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: chart.currency,
          ...(compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 2 }),
        }).format(value);
      } catch {
        return `${value}`;
      }
    default:
      return new Intl.NumberFormat('en-US', compact && Math.abs(value) >= 10_000
        ? { notation: 'compact', maximumFractionDigits: 1 }
        : { maximumFractionDigits: 2 }).format(value) + unit;
  }
}

/** Chart source → plain rows for the table view and exports. */
export function chartRows(chart: Chart): { header: string[]; rows: string[][] } {
  return {
    header: [chart.xLabel ?? '', ...chart.series.map((s) => s.label)],
    rows: chart.categories.map((c, i) => [c, ...chart.values.map((row) => formatValue(chart, row[i] ?? null))]),
  };
}
