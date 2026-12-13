import { createElement, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { chartRows, formatValue, parseChartSpec, type Chart } from '@shared/chart/spec';
import { CHART_WIDTH, chartToSvg, describeChart, donutSlices, drawChart, formatShare, seriesColor, type Ink, type SvgNode } from '@shared/chart/draw';
import { downloadBlob, downloadSvgAsPng } from '../../lib/visual-download';
import { useThemeStore } from '../../stores';
import { AlertTriangleIcon, ChartIcon, DownloadIcon, ExpandIcon, ListIcon } from '../ui/icons';
import { Assembling } from './HtmlVisual';
import { ExpandableVisualSurface, VisualExpandDialog, visualCaptionButtonClass } from './VisualExpandDialog';

// A ```chart block: a declarative spec drawn with Conductor's own marks
// (src/shared/chart). Unlike an agent-drawn ```html visual it renders in the
// app (no frame), so it gets hover tooltips, a table view, theme-correct
// dark mode and consistent styling. The same drawing produces the
// standalone SVG used for downloads, generated documents and the phone.

// In the app, chart chrome follows the live theme tokens.
const LIVE_INK: Ink = {
  text: 'var(--foreground)',
  muted: 'var(--muted-foreground)',
  grid: 'var(--border)',
  axis: 'var(--border-strong)',
  surface: 'var(--background)',
  hover: 'var(--accent)',
};

const camel = (name: string): string => name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

function styleObject(style: string): CSSProperties {
  return Object.fromEntries(style.split(';').filter(Boolean).map((rule) => {
    const [k, v] = rule.split(':');
    return [camel(k!.trim()), v!.trim()];
  })) as CSSProperties;
}

function toReact(nodes: readonly SvgNode[], hovered: number | null, prefix = ''): ReactNode[] {
  return nodes.map((node, index) => {
    const props: Record<string, unknown> = { key: `${prefix}${index}` };
    for (const [k, v] of Object.entries(node.attrs)) props[k === 'style' ? 'style' : camel(k)] = k === 'style' ? styleObject(String(v)) : v;
    // Everything outside the hovered category recedes.
    if (hovered !== null && node.cat !== undefined && node.cat !== hovered) props.opacity = 0.55;
    return createElement(node.tag, props, node.text ?? (node.children !== undefined ? toReact(node.children, hovered, `${prefix}${index}.`) : undefined));
  });
}

function Tooltip({ chart, dark, index, anchor, height }: { chart: Chart; dark: boolean; index: number; anchor: { x: number; y: number }; height: number }): React.JSX.Element {
  const rows: Array<{ label: string; value: string; color: string }> = [];
  let footer: string | null = null;
  if (chart.type === 'donut') {
    const slice = donutSlices(chart)[index]!;
    rows.push({ label: chart.series[0]!.label, value: `${formatValue(chart, slice.value)} · ${formatShare(slice.share)}`, color: seriesColor(chart, index, dark) });
  } else {
    chart.series.forEach((s, j) => rows.push({ label: s.label, value: formatValue(chart, chart.values[j]![index] ?? null), color: seriesColor(chart, j, dark) }));
    if (chart.stacked) footer = formatValue(chart, chart.values.reduce((sum, row) => sum + (row[index] ?? 0), 0));
  }
  const flip = anchor.x > CHART_WIDTH * 0.62;
  return (
    <div
      className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-border bg-popover px-2.5 py-2 text-2xs text-foreground shadow-pop"
      style={{
        left: `${(anchor.x / CHART_WIDTH) * 100}%`,
        top: `${(anchor.y / height) * 100}%`,
        transform: `translate(${flip ? 'calc(-100% - 12px)' : '12px'}, 0)`,
      }}
      role="status"
    >
      <p className="mb-1 font-medium">{chart.categories[index]}</p>
      <ul className="flex flex-col gap-0.5">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-[2px]" style={{ background: row.color }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{row.label}</span>
            <span className="tabular-nums">{row.value}</span>
          </li>
        ))}
      </ul>
      {footer !== null ? (
        <p className="mt-1 flex justify-between gap-3 border-t border-border pt-1">
          <span className="text-muted-foreground">Total</span>
          <span className="tabular-nums">{footer}</span>
        </p>
      ) : null}
    </div>
  );
}

function ChartTable({ chart }: { chart: Chart }): React.JSX.Element {
  const { header, rows } = chartRows(chart);
  return (
    <div className="max-w-full overflow-x-auto rounded-xl border border-border">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="border-b border-border bg-muted/50 font-medium text-muted-foreground">
          <tr>{header.map((h, i) => <th key={i} className={i === 0 ? 'px-3 py-2 text-left font-medium text-foreground' : 'px-3 py-2 text-right font-medium text-foreground'}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row, r) => (
            <tr key={r} className="transition-colors hover:bg-muted/20">
              {row.map((cell, i) => <td key={i} className={i === 0 ? 'px-3 py-2 align-top text-foreground' : 'px-3 py-2 text-right align-top tabular-nums text-foreground'}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ChartCanvas({
  chart,
  drawn,
  dark,
}: {
  chart: Chart;
  drawn: ReturnType<typeof drawChart>;
  dark: boolean;
}): React.JSX.Element {
  const [hovered, setHovered] = useState<number | null>(null);
  return (
    <div className="relative px-1 py-1" onMouseLeave={() => { setHovered(null); }}>
      <svg
        viewBox={`0 0 ${drawn.width} ${drawn.height}`}
        className="block h-auto w-full animate-pop-in overflow-visible font-sans"
        role="img"
        aria-label={describeChart(chart)}
      >
        {hovered !== null ? toReact(drawn.underlay(hovered), null, 'u') : null}
        {toReact(drawn.nodes, hovered)}
        {hovered !== null ? toReact(drawn.overlay(hovered), null, 'o') : null}
        {drawn.targets.map((target) => (
          <path key={`t${target.i}`} d={target.d} fill="transparent" onMouseEnter={() => { setHovered(target.i); }} />
        ))}
      </svg>
      {hovered !== null ? <Tooltip chart={chart} dark={dark} index={hovered} anchor={drawn.anchor(hovered)} height={drawn.height} /> : null}
    </div>
  );
}

export function ChartVisual({ code, complete }: { code: string; complete: boolean }): React.JSX.Element {
  const dark = useThemeStore((s) => s.appearance) === 'dark';
  const parsed = useMemo(() => (complete ? parseChartSpec(code) : null), [code, complete]);
  const drawn = useMemo(() => (parsed?.ok === true ? drawChart(parsed.chart, dark, LIVE_INK) : null), [parsed, dark]);
  const [showTable, setShowTable] = useState(false);
  const [pngFailed, setPngFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  if (parsed === null) {
    return (
      <figure className="my-1 bg-transparent" aria-label="Chart">
        <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
          <ChartIcon size={12} className="text-primary" />
          <span className="min-w-0 flex-1">Chart · assembling</span>
        </figcaption>
        <Assembling />
      </figure>
    );
  }

  if (!parsed.ok || drawn === null) {
    return (
      <figure className="my-1 bg-transparent" aria-label="Chart that could not be drawn">
        <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
          <AlertTriangleIcon size={12} className="text-warning" />
          <span className="min-w-0 flex-1">{parsed.ok ? 'The chart could not be drawn.' : parsed.error}</span>
        </figcaption>
        <div className="overflow-hidden rounded-xl border border-border bg-code">
          <div className="border-b border-border px-3 py-1 font-mono text-3xs text-muted-foreground">chart</div>
          <pre className="overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed">{code}</pre>
        </div>
      </figure>
    );
  }

  const chart = parsed.chart;
  const title = chart.title ?? (chart.series.length === 1 && chart.type !== 'donut' ? chart.series[0]!.label : 'Chart');
  const download = (kind: 'svg' | 'png'): void => {
    const exported = chartToSvg(chart, dark);
    if (kind === 'svg') {
      downloadBlob('chart.svg', new Blob([exported.svg], { type: 'image/svg+xml' }));
      return;
    }
    void downloadSvgAsPng('chart.png', exported.svg, exported.width, exported.height).then((ok) => { setPngFailed(!ok); });
  };

  const chartActions = (
    <>
      <button type="button" onClick={() => { setShowTable((v) => !v); }} className={visualCaptionButtonClass} aria-pressed={showTable} title={showTable ? 'Show chart' : 'Show data as a table'}>
        {showTable ? <ChartIcon size={11} /> : <ListIcon size={11} />} {showTable ? 'Chart' : 'Table'}
      </button>
      <button type="button" onClick={() => { download('svg'); }} className={visualCaptionButtonClass} title="Download as SVG" aria-label="Download chart as SVG">
        <DownloadIcon size={11} /> SVG
      </button>
      <button type="button" onClick={() => { download('png'); }} className={visualCaptionButtonClass} title={pngFailed ? 'PNG failed — use SVG' : 'Download as PNG'} aria-label="Download chart as PNG">
        <DownloadIcon size={11} /> PNG
      </button>
    </>
  );

  return (
    <figure className="my-1 bg-transparent" aria-label={describeChart(chart)}>
      <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
        <ChartIcon size={12} className="text-primary" />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <button type="button" onClick={() => { setExpanded(true); }} className={visualCaptionButtonClass} title={`Expand ${title}`} aria-label={`Expand ${title}`}>
          <ExpandIcon size={11} /> Expand
        </button>
        {chartActions}
      </figcaption>
      {chart.subtitle !== undefined ? <p className="px-1 pb-1 text-2xs text-muted-foreground">{chart.subtitle}</p> : null}
      {showTable ? (
        <ChartTable chart={chart} />
      ) : (
        <ExpandableVisualSurface label={title} onExpand={() => { setExpanded(true); }}>
          <ChartCanvas chart={chart} drawn={drawn} dark={dark} />
        </ExpandableVisualSurface>
      )}
      <VisualExpandDialog
        open={expanded}
        onClose={() => { setExpanded(false); }}
        title={title}
        description={chart.subtitle}
        actions={chartActions}
        zoomable={!showTable}
      >
        {showTable ? (
          <ChartTable chart={chart} />
        ) : (
          <div className="mx-auto w-full">
            <ChartCanvas chart={chart} drawn={drawn} dark={dark} />
          </div>
        )}
      </VisualExpandDialog>
    </figure>
  );
}
