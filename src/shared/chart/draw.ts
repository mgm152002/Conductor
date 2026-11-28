// Chart drawing, shared by every surface that shows a ```chart block: the
// chat renderer (as interactive React), and the main process (as a plain
// SVG string for generated documents and the phone web app). It produces a
// framework-free node tree so there is exactly one implementation of the
// marks, palette and layout.

import { formatValue, niceTicks, parseChartSpec, valueDomain, type Chart } from './spec';

export interface SvgNode {
  tag: string;
  attrs: Record<string, string | number>;
  text?: string;
  children?: SvgNode[];
  /** Hover group: the category (or donut slice) this mark belongs to. */
  cat?: number;
}

export interface Ink { text: string; muted: string; grid: string; axis: string; surface: string; hover: string }

// Validated categorical palette (fixed order: colour follows the series,
// never its rank). Light steps were checked against the #fcfcfd canvas,
// dark steps against #000; light steps below 3:1 are relieved by the
// legend and the table view.
export const SERIES_LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const SERIES_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const OTHER_LIGHT = '#a1a1aa';
const OTHER_DARK = '#52525b';

export const EXPORT_INK_LIGHT: Ink = { text: '#18181b', muted: '#71717a', grid: '#e4e4e7', axis: '#d4d4d8', surface: '#ffffff', hover: '#f4f4f5' };
export const EXPORT_INK_DARK: Ink = { text: '#f1f3f7', muted: '#a1a1aa', grid: '#26262a', axis: '#3f3f46', surface: '#000000', hover: '#18181b' };

export const CHART_WIDTH = 640;
const W = CHART_WIDTH;
const FONT = 11;
const CHAR = 6.2;
const LEGEND_ROW = 20;
const TABULAR = 'font-variant-numeric:tabular-nums';

const el = (tag: string, attrs: SvgNode['attrs'], extra: Partial<SvgNode> = {}): SvgNode => ({ tag, attrs, ...extra });
const text = (attrs: SvgNode['attrs'], value: string, extra: Partial<SvgNode> = {}): SvgNode => ({ tag: 'text', attrs: { 'font-size': FONT, ...attrs }, text: value, ...extra });

function lastIndexWhere<T>(items: readonly T[], test: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) if (test(items[i]!)) return i;
  return -1;
}

function textWidth(value: string, size = FONT): number { return value.length * CHAR * (size / FONT); }

function truncate(value: string, maxWidth: number): string {
  const max = Math.max(1, Math.floor(maxWidth / CHAR));
  return value.length <= max ? value : `${value.slice(0, Math.max(1, max - 1))}…`;
}

export function seriesColor(chart: Chart, index: number, dark: boolean): string {
  if (chart.type === 'donut' && index >= 7 && index === chart.categories.length - 1 && chart.categories[index] === 'Other') {
    return dark ? OTHER_DARK : OTHER_LIGHT;
  }
  const palette = dark ? SERIES_DARK : SERIES_LIGHT;
  return palette[index % palette.length]!;
}

/** A bar with its data end rounded (4px) and its baseline end square. */
function barPath(x: number, y: number, w: number, h: number, end: 'top' | 'bottom' | 'left' | 'right' | 'none'): string {
  if (w <= 0 || h <= 0) return '';
  const vertical = end === 'top' || end === 'bottom';
  const r = end === 'none' ? 0 : Math.min(4, vertical ? w / 2 : h / 2, vertical ? h : w);
  const x2 = x + w;
  const y2 = y + h;
  switch (end) {
    case 'top': return `M${x},${y2}V${y + r}Q${x},${y} ${x + r},${y}H${x2 - r}Q${x2},${y} ${x2},${y + r}V${y2}Z`;
    case 'bottom': return `M${x},${y}V${y2 - r}Q${x},${y2} ${x + r},${y2}H${x2 - r}Q${x2},${y2} ${x2},${y2 - r}V${y}Z`;
    case 'right': return `M${x},${y}H${x2 - r}Q${x2},${y} ${x2},${y + r}V${y2 - r}Q${x2},${y2} ${x2 - r},${y2}H${x}Z`;
    case 'left': return `M${x2},${y}H${x + r}Q${x},${y} ${x},${y + r}V${y2 - r}Q${x},${y2} ${x + r},${y2}H${x2}Z`;
    default: return `M${x},${y}H${x2}V${y2}H${x}Z`;
  }
}

interface LegendItem { label: string; color: string; x: number; y: number }

function legendLayout(chart: Chart, dark: boolean): { items: LegendItem[]; height: number } {
  if (chart.type === 'donut' || chart.series.length < 2) return { items: [], height: 0 };
  const items: LegendItem[] = [];
  let x = 0;
  let row = 0;
  chart.series.forEach((s, i) => {
    const label = truncate(s.label, 180);
    const w = 14 + textWidth(label) * 0.92 + 18;
    if (x > 0 && x + w > W) { x = 0; row += 1; }
    items.push({ label, color: seriesColor(chart, i, dark), x, y: row * LEGEND_ROW });
    x += w;
  });
  return { items, height: (row + 1) * LEGEND_ROW + 4 };
}

function cartesianLayout(chart: Chart, dark: boolean) {
  const legend = legendLayout(chart, dark);
  const domain = valueDomain(chart);
  const { min, max, ticks } = niceTicks(domain.min, domain.max, 5);
  const tickLabels = ticks.map((t) => formatValue(chart, t, true));
  const n = chart.categories.length;
  const directLabels = chart.type !== 'bar' && chart.series.length >= 2 && chart.series.length <= 4;
  const yTitle = chart.yLabel !== undefined && !(chart.series.length === 1 && chart.series[0]!.label === chart.yLabel) ? 16 : 0;
  const top = legend.height + yTitle + 8;

  if (chart.horizontal) {
    const left = Math.min(170, Math.max(40, Math.max(...chart.categories.map((c) => textWidth(c))) + 12));
    // The last tick label is centred on the plot edge; leave room for its half.
    const right = Math.max(16, textWidth(tickLabels[tickLabels.length - 1] ?? '') / 2 + 4);
    const band = chart.stacked || chart.series.length === 1 ? 28 : Math.max(28, chart.series.length * 10 + 10);
    const x0 = left;
    const x1 = W - right;
    const scale = (v: number): number => x0 + ((v - min) / (max - min)) * (x1 - x0);
    return { legend, ticks, tickLabels, min, max, x0, x1, y0: top, y1: top + n * band, height: top + n * band + 24, band, scale, directLabels: false, yTitle };
  }

  const directWidth = directLabels ? Math.min(110, Math.max(...chart.series.map((s) => textWidth(truncate(s.label, 96))))) + 22 : 0;
  const left = Math.max(28, Math.max(...tickLabels.map((l) => textWidth(l))) + 10);
  const right = directLabels ? directWidth : 16;
  const bottom = 24 + (chart.xLabel !== undefined ? 16 : 0);
  const height = Math.max(240, top + 220 + bottom);
  const x0 = left;
  const x1 = W - right;
  const y0 = top;
  const y1 = height - bottom;
  const scale = (v: number): number => y1 - ((v - min) / (max - min)) * (y1 - y0);
  const band = chart.type === 'bar' ? (x1 - x0) / n : n > 1 ? (x1 - x0 - 24) / (n - 1) : x1 - x0;
  return { legend, ticks, tickLabels, min, max, x0, x1, y0, y1, height, band, scale, directLabels, yTitle };
}

type Layout = ReturnType<typeof cartesianLayout>;

function categoryCenter(chart: Chart, layout: Layout, i: number): number {
  if (chart.horizontal) return layout.y0 + layout.band * (i + 0.5);
  if (chart.type === 'bar') return layout.x0 + layout.band * (i + 0.5);
  return chart.categories.length > 1 ? layout.x0 + 12 + layout.band * i : (layout.x0 + layout.x1) / 2;
}

function axes(chart: Chart, ink: Ink, layout: Layout): SvgNode[] {
  const n = chart.categories.length;
  const nodes: SvgNode[] = [];
  if (chart.horizontal) {
    layout.ticks.forEach((t, j) => {
      const x = layout.scale(t);
      nodes.push(el('line', { x1: x, x2: x, y1: layout.y0, y2: layout.y1, stroke: ink.grid, 'stroke-width': 1 }));
      nodes.push(text({ x, y: layout.y1 + 16, fill: ink.muted, 'text-anchor': 'middle', style: TABULAR }, layout.tickLabels[j]!));
    });
    chart.categories.forEach((c, i) => {
      nodes.push(text({ x: layout.x0 - 8, y: categoryCenter(chart, layout, i) + 4, fill: ink.muted, 'text-anchor': 'end' }, truncate(c, layout.x0 - 12)));
    });
  } else {
    layout.ticks.forEach((t, j) => {
      const y = layout.scale(t);
      nodes.push(el('line', { x1: layout.x0, x2: layout.x1, y1: y, y2: y, stroke: ink.grid, 'stroke-width': 1 }));
      nodes.push(text({ x: layout.x0 - 8, y: y + 4, fill: ink.muted, 'text-anchor': 'end', style: TABULAR }, layout.tickLabels[j]!));
    });
    const longest = Math.max(...chart.categories.map((c) => textWidth(c)));
    const fit = Math.max(1, Math.floor((layout.x1 - layout.x0) / Math.min(longest + 12, 120)));
    const step = Math.max(1, Math.ceil(n / fit));
    chart.categories.forEach((c, i) => {
      if (i % step !== 0) return;
      nodes.push(text({ x: categoryCenter(chart, layout, i), y: layout.y1 + 16, fill: ink.muted, 'text-anchor': 'middle' }, truncate(c, Math.max(layout.band, 1) * step - 6)));
    });
    if (chart.xLabel !== undefined) {
      nodes.push(text({ x: (layout.x0 + layout.x1) / 2, y: layout.y1 + 34, fill: ink.muted, 'text-anchor': 'middle' }, chart.xLabel));
    }
  }
  if (layout.yTitle > 0 && chart.yLabel !== undefined) {
    nodes.push(text({ x: chart.horizontal ? layout.x0 : 0, y: layout.legend.height + 11, fill: ink.muted }, chart.yLabel));
  }
  return nodes;
}

function bars(chart: Chart, dark: boolean, ink: Ink, layout: Layout): SvgNode[] {
  const marks: SvgNode[] = [];
  const k = chart.series.length;
  const zero = layout.scale(Math.max(layout.min, Math.min(0, layout.max)));
  const groupFrac = k === 1 || chart.stacked ? 0.62 : 0.78;
  const total = Math.min(layout.band * groupFrac, chart.stacked || k === 1 ? 56 : 56 * k);
  const thickness = chart.stacked ? total : Math.max(1, (total - 2 * (k - 1)) / k);

  chart.categories.forEach((_, i) => {
    const center = categoryCenter(chart, layout, i);
    let pos = 0;
    let neg = 0;
    // The outermost segment of a stack, per sign, carries the rounded end.
    const column = chart.values.map((row) => row[i] ?? 0);
    const lastPos = chart.stacked ? lastIndexWhere(column, (v) => v > 0) : -1;
    const lastNeg = chart.stacked ? lastIndexWhere(column, (v) => v < 0) : -1;
    chart.series.forEach((_s, s) => {
      const v = chart.values[s]![i] ?? null;
      if (v === null || v === 0) return;
      let from = 0;
      let to = v;
      if (chart.stacked) {
        if (v > 0) { from = pos; to = pos + v; pos = to; } else { from = neg; to = neg + v; neg = to; }
      }
      const isEnd = !chart.stacked || (v > 0 ? s === lastPos : s === lastNeg);
      const offset = chart.stacked ? -thickness / 2 : -total / 2 + s * (thickness + 2);
      const a = layout.scale(from);
      const b = layout.scale(to);
      // A 2px surface gap between stacked segments.
      const gapStart = chart.stacked && from !== 0 ? 1 : 0;
      const gapEnd = chart.stacked && !isEnd ? 1 : 0;
      let d: string;
      if (chart.horizontal) {
        const xa = v > 0 ? a + gapStart : b + gapEnd;
        const xb = v > 0 ? b - gapEnd : a - gapStart;
        d = barPath(Math.min(xa, xb), center + offset, Math.abs(xb - xa), thickness, isEnd ? (v > 0 ? 'right' : 'left') : 'none');
      } else {
        const ya = v > 0 ? b + gapEnd : a + gapStart;
        const yb = v > 0 ? a - gapStart : b - gapEnd;
        d = barPath(center + offset, Math.min(ya, yb), thickness, Math.abs(yb - ya), isEnd ? (v > 0 ? 'top' : 'bottom') : 'none');
      }
      if (d !== '') marks.push(el('path', { d, fill: seriesColor(chart, s, dark) }, { cat: i }));
    });
  });
  marks.push(chart.horizontal
    ? el('line', { x1: zero, x2: zero, y1: layout.y0, y2: layout.y1, stroke: ink.axis, 'stroke-width': 1 })
    : el('line', { x1: layout.x0, x2: layout.x1, y1: zero, y2: zero, stroke: ink.axis, 'stroke-width': 1 }));
  return marks;
}

/** Per-series y tops (stacked where the chart stacks); NaN marks a gap. */
function lineTops(chart: Chart): number[][] {
  const running = new Array<number>(chart.categories.length).fill(0);
  return chart.values.map((row) => row.map((v, i) => {
    if (!chart.stacked) return v ?? NaN;
    running[i] = running[i]! + (v ?? 0);
    return running[i]!;
  }));
}

function lines(chart: Chart, dark: boolean, ink: Ink, layout: Layout): SvgNode[] {
  const tops = lineTops(chart);
  const baseline = layout.scale(Math.max(layout.min, Math.min(0, layout.max)));
  const xs = chart.categories.map((_, i) => categoryCenter(chart, layout, i));
  const segmentsOf = (series: number[]): Array<Array<[number, number, number]>> => {
    const segments: Array<Array<[number, number, number]>> = [];
    let current: Array<[number, number, number]> = [];
    series.forEach((v, i) => {
      if (Number.isNaN(v)) { if (current.length > 0) segments.push(current); current = []; return; }
      current.push([xs[i]!, layout.scale(v), i]);
    });
    if (current.length > 0) segments.push(current);
    return segments;
  };

  const areas: SvgNode[] = [];
  const strokes: SvgNode[] = [];
  const points: SvgNode[] = [];
  tops.forEach((series, s) => {
    const color = seriesColor(chart, s, dark);
    const below = s > 0 && chart.stacked ? tops[s - 1]! : null;
    segmentsOf(series).forEach((pts) => {
      const d = pts.map(([x, y], j) => `${j === 0 ? 'M' : 'L'}${x},${y}`).join('');
      if (chart.type === 'area') {
        const floor = below === null
          ? `L${pts[pts.length - 1]![0]},${baseline}L${pts[0]![0]},${baseline}`
          : [...pts].reverse().map(([x, , i]) => `L${x},${layout.scale(below[i] ?? 0)}`).join('');
        areas.push(el('path', { d: `${d}${floor}Z`, fill: color, opacity: chart.stacked ? 0.85 : 0.16 }));
      }
      strokes.push(el('path', {
        d, fill: 'none', stroke: chart.stacked && chart.type === 'area' ? ink.surface : color,
        'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
      if (pts.length === 1) points.push(el('circle', { cx: pts[0]![0], cy: pts[0]![1], r: 4, fill: color, stroke: ink.surface, 'stroke-width': 2 }));
    });
  });

  // Direct end labels (2-4 series), nudged apart so they never collide.
  const labels: SvgNode[] = [];
  if (layout.directLabels) {
    const ends = tops.map((series, s) => {
      const last = lastIndexWhere(series, (v) => !Number.isNaN(v));
      return { s, x: last === -1 ? layout.x1 : xs[last]!, y: last === -1 ? layout.y1 : layout.scale(series[last]!) };
    }).sort((a, b) => a.y - b.y);
    for (let j = 1; j < ends.length; j += 1) ends[j]!.y = Math.max(ends[j]!.y, ends[j - 1]!.y + 13);
    for (const { s, x, y } of ends) {
      labels.push(el('g', { transform: `translate(${x + 8},${y})` }, {
        children: [
          el('line', { x1: 0, x2: 8, y1: 0, y2: 0, stroke: seriesColor(chart, s, dark), 'stroke-width': 2, 'stroke-linecap': 'round' }),
          text({ x: 12, y: 4, fill: ink.text }, truncate(chart.series[s]!.label, 96)),
        ],
      }));
    }
  }
  return [...areas, el('line', { x1: layout.x0, x2: layout.x1, y1: baseline, y2: baseline, stroke: ink.axis, 'stroke-width': 1 }), ...strokes, ...points, ...labels];
}

function legend(items: LegendItem[], ink: Ink): SvgNode[] {
  return items.map((item) => el('g', { transform: `translate(${item.x},${item.y})` }, {
    children: [
      el('rect', { x: 0, y: 3, width: 9, height: 9, rx: 2, fill: item.color }),
      text({ x: 14, y: 11, fill: ink.muted }, item.label),
    ],
  }));
}

const DONUT = { height: 240, cx: 130, cy: 120, outer: 104, inner: 66 };

export function arcPath(cx: number, cy: number, outer: number, inner: number, start: number, end: number): string {
  const sweep = end - start;
  if (sweep >= Math.PI * 2 - 1e-6) {
    // A full ring cannot be one arc; draw it as two halves.
    return `${arcPath(cx, cy, outer, inner, start, start + Math.PI)}${arcPath(cx, cy, outer, inner, start + Math.PI, end)}`;
  }
  const large = sweep > Math.PI ? 1 : 0;
  const p = (r: number, a: number): string => `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`;
  return `M${p(outer, start)}A${outer},${outer} 0 ${large} 1 ${p(outer, end)}L${p(inner, end)}A${inner},${inner} 0 ${large} 0 ${p(inner, start)}Z`;
}

export function donutSlices(chart: Chart): Array<{ i: number; start: number; end: number; value: number; share: number }> {
  const values = chart.values[0]!.map((v) => v ?? 0);
  const total = values.reduce((a, b) => a + b, 0);
  let angle = -Math.PI / 2;
  return values.map((value, i) => {
    const share = total > 0 ? value / total : 0;
    const start = angle;
    angle += share * Math.PI * 2;
    return { i, start, end: angle, value, share };
  });
}

const percentFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
export const formatShare = (share: number): string => percentFormat.format(share);

function donut(chart: Chart, dark: boolean, ink: Ink): SvgNode[] {
  const { cx, cy, outer, inner } = DONUT;
  const slices = donutSlices(chart);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const legendTop = cy - (slices.length * 22) / 2 + 4;
  return [
    ...slices.filter((s) => s.value > 0).map((s) => el('path', {
      d: arcPath(cx, cy, outer, inner, s.start, s.end), fill: seriesColor(chart, s.i, dark),
      stroke: ink.surface, 'stroke-width': 2, 'stroke-linejoin': 'round',
    }, { cat: s.i })),
    text({ x: cx, y: cy + 2, 'font-size': 20, 'font-weight': 600, fill: ink.text, 'text-anchor': 'middle' }, formatValue(chart, total, true)),
    text({ x: cx, y: cy + 20, fill: ink.muted, 'text-anchor': 'middle' }, 'Total'),
    ...slices.map((s) => el('g', { transform: `translate(272,${legendTop + s.i * 22})` }, {
      cat: s.i,
      children: [
        el('rect', { x: 0, y: -9, width: 10, height: 10, rx: 2, fill: seriesColor(chart, s.i, dark) }),
        text({ x: 18, y: 0, 'font-size': 12, fill: ink.text }, truncate(chart.categories[s.i]!, 200)),
        text({ x: W - 8 - 272, y: 0, 'font-size': 12, fill: ink.muted, 'text-anchor': 'end', style: TABULAR }, `${formatValue(chart, s.value)} · ${formatShare(s.share)}`),
      ],
    })),
  ];
}

export interface HoverTarget { i: number; d: string }

export interface DrawnChart {
  width: number;
  height: number;
  nodes: SvgNode[];
  /** Invisible shapes that pick the hovered category/slice. */
  targets: HoverTarget[];
  /** Drawn behind the marks for the hovered index (band highlight). */
  underlay: (i: number) => SvgNode[];
  /** Drawn over the marks for the hovered index (crosshair, markers). */
  overlay: (i: number) => SvgNode[];
  /** Where a tooltip for index i should sit, in SVG units. */
  anchor: (i: number) => { x: number; y: number };
}

/** Lay out and draw a chart in SVG units (CHART_WIDTH wide). */
export function drawChart(chart: Chart, dark: boolean, ink: Ink): DrawnChart {
  if (chart.type === 'donut') {
    const { cx, cy, outer, inner } = DONUT;
    const slices = donutSlices(chart);
    return {
      width: W,
      height: DONUT.height,
      nodes: donut(chart, dark, ink),
      targets: slices.filter((s) => s.value > 0).map((s) => ({ i: s.i, d: arcPath(cx, cy, outer + 6, inner - 6, s.start, s.end) })),
      underlay: () => [],
      overlay: () => [],
      anchor: (i) => {
        const s = slices[i]!;
        const mid = (s.start + s.end) / 2;
        return { x: cx + outer * 0.8 * Math.cos(mid), y: cy + outer * 0.8 * Math.sin(mid) - 20 };
      },
    };
  }

  const layout = cartesianLayout(chart, dark);
  const n = chart.categories.length;
  const centers = chart.categories.map((_, i) => categoryCenter(chart, layout, i));
  const tops = chart.type === 'bar' ? [] : lineTops(chart);
  const targets: HoverTarget[] = centers.map((center, i) => {
    if (chart.horizontal) return { i, d: `M0,${center - layout.band / 2}H${W}V${center + layout.band / 2}H0Z` };
    // Targets tile the whole plot width so the pointer is always over one.
    const prev = i === 0 ? layout.x0 : (centers[i - 1]! + center) / 2;
    const next = i === n - 1 ? layout.x1 : (centers[i + 1]! + center) / 2;
    return { i, d: `M${prev},${layout.y0}H${next}V${layout.y1}H${prev}Z` };
  });
  return {
    width: W,
    height: layout.height,
    nodes: [
      ...axes(chart, ink, layout),
      ...(chart.type === 'bar' ? bars(chart, dark, ink, layout) : lines(chart, dark, ink, layout)),
      ...legend(layout.legend.items, ink),
    ],
    targets,
    underlay: (i) => (chart.type !== 'bar' ? [] : chart.horizontal
      ? [el('rect', { x: layout.x0, y: layout.y0 + layout.band * i, width: layout.x1 - layout.x0, height: layout.band, fill: ink.hover })]
      : [el('rect', { x: layout.x0 + layout.band * i, y: layout.y0, width: layout.band, height: layout.y1 - layout.y0, fill: ink.hover })]),
    overlay: (i) => (chart.type === 'bar' ? [] : [
      el('line', { x1: centers[i]!, x2: centers[i]!, y1: layout.y0, y2: layout.y1, stroke: ink.axis, 'stroke-width': 1 }),
      ...tops.flatMap((series, s) => (Number.isNaN(series[i]!) ? [] : [
        el('circle', { cx: centers[i]!, cy: layout.scale(series[i]!), r: 4.5, fill: seriesColor(chart, s, dark), stroke: ink.surface, 'stroke-width': 2 }),
      ])),
    ]),
    anchor: (i) => (chart.horizontal
      ? { x: (layout.x0 + layout.x1) / 2, y: centers[i]! }
      : { x: centers[i]! + (chart.type === 'bar' ? layout.band / 2 : 0), y: layout.y0 }),
  };
}

export function describeChart(chart: Chart): string {
  const kind = chart.type === 'donut' ? 'Donut chart' : chart.horizontal ? 'Horizontal bar chart' : `${chart.type[0]!.toUpperCase()}${chart.type.slice(1)} chart`;
  return chart.title !== undefined ? `${kind}: ${chart.title}` : `${kind} of ${chart.series.map((s) => s.label).join(', ')}`;
}

const escapeXml = (value: string): string => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function serializeSvgNodes(nodes: readonly SvgNode[]): string {
  return nodes.map((node) => {
    const attrs = Object.entries(node.attrs).map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`).join('');
    const inner = node.text !== undefined ? escapeXml(node.text) : serializeSvgNodes(node.children ?? []);
    return `<${node.tag}${attrs}>${inner}</${node.tag}>`;
  }).join('');
}

/** A standalone SVG (literal colours, title included) for downloads, documents and the phone. */
export function chartToSvg(chart: Chart, dark = false): { svg: string; width: number; height: number } {
  const ink = dark ? EXPORT_INK_DARK : EXPORT_INK_LIGHT;
  const drawn = drawChart(chart, dark, ink);
  const pad = 16;
  const titled = chart.title !== undefined || chart.subtitle !== undefined;
  const header = (chart.title !== undefined ? 24 : 0) + (chart.subtitle !== undefined ? 18 : 0) + (titled ? 8 : 0);
  const width = W + pad * 2;
  const height = drawn.height + header + pad * 2;
  const head: SvgNode[] = [
    el('title', {}, { text: describeChart(chart) }),
    el('rect', { width, height, fill: ink.surface }),
    ...(chart.title !== undefined ? [text({ x: pad, y: pad + 16, 'font-size': 15, 'font-weight': 600, fill: ink.text }, chart.title)] : []),
    ...(chart.subtitle !== undefined ? [text({ x: pad, y: pad + (chart.title !== undefined ? 36 : 14), 'font-size': 12, fill: ink.muted }, chart.subtitle)] : []),
    el('g', { transform: `translate(${pad},${pad + header})` }, { children: drawn.nodes }),
  ];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif">${serializeSvgNodes(head)}</svg>`;
  return { svg, width, height };
}

/** Parse + export in one step, for callers holding only a ```chart block's source. */
export function chartSourceToSvg(source: string, dark = false): string | null {
  const parsed = parseChartSpec(source);
  return parsed.ok ? chartToSvg(parsed.chart, dark).svg : null;
}
