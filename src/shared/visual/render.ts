// Deterministic, theme-aware SVG & HTML template renderer for validated
// ```visual JSON specs. No LLM-generated HTML/CSS/SVG is required for built-in
// templates; custom templates fill user-configured HTML/CSS safely with
// HTML-escaped values.

import { sanitizeVisualHtml } from '../visual-html';
import type {
  ArchitectureSpec,
  BuiltInVisualSpec,
  ComparisonSpec,
  FlowchartSpec,
  ParsedVisualSpec,
  SequenceSpec,
  TimelineSpec,
  UmlClassSpec,
} from './spec';
import type { VisualTemplateStyle } from './templates';

export interface RenderedVisual {
  /** 'svg' for built-in deterministic layouts, 'html' for custom HTML templates. */
  format: 'svg' | 'html';
  /** Complete <svg> markup (for 'svg') or sanitized HTML+CSS fragment (for 'html'). */
  content: string;
  width: number;
  height: number;
}

interface ThemePalette {
  bg: string;
  card: string;
  cardHeader: string;
  fg: string;
  muted: string;
  border: string;
  line: string;
  accent: string;
  accentSoft: string;
  accentText: string;
  radius: number;
  padScale: number;
}

function paletteFor(dark: boolean, style?: VisualTemplateStyle): ThemePalette {
  const accent = style?.accent ?? (dark ? '#60a5fa' : '#2563eb');
  const radius = style?.radius ?? 8;
  const padScale = style?.density === 'compact' ? 0.85 : style?.density === 'spacious' ? 1.2 : 1;
  return dark
    ? {
        bg: '#161920',
        card: '#1f242e',
        cardHeader: '#262c38',
        fg: '#e8edf5',
        muted: '#98a3b3',
        border: '#363f4f',
        line: '#7b8799',
        accent,
        accentSoft: `${accent}26`,
        accentText: '#ffffff',
        radius,
        padScale,
      }
    : {
        bg: '#ffffff',
        card: '#f8fafc',
        cardHeader: '#f1f5f9',
        fg: '#0f172a',
        muted: '#475569',
        border: '#cbd5e1',
        line: '#475569',
        accent,
        accentSoft: `${accent}1a`,
        accentText: '#ffffff',
        radius,
        padScale,
      };
}

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (current === '') {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== '') lines.push(current);
  return lines.length > 0 ? lines : [text];
}

function svgShell(width: number, height: number, defs: string, body: string, p: ThemePalette): string {
  const w = Math.ceil(width);
  const h = Math.ceil(height);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">`
    + `<defs>${defs}</defs>`
    + `<rect x="0" y="0" width="${w}" height="${h}" rx="${Math.min(14, p.radius + 4)}" fill="${p.bg}" stroke="${p.border}" stroke-width="1"/>`
    + body
    + '</svg>';
}

function titleBlock(title: string | undefined, width: number, p: ThemePalette): { svg: string; offsetY: number } {
  if (title === undefined || title.trim() === '') return { svg: '', offsetY: 24 };
  const svg = `<text x="${width / 2}" y="30" text-anchor="middle" font-family="-apple-system, 'Segoe UI', system-ui, sans-serif" font-size="15" font-weight="600" fill="${p.fg}">${esc(title)}</text>`;
  return { svg, offsetY: 52 };
}

function commonArrowDefs(p: ThemePalette): string {
  return [
    `<marker id="cv-arrow-solid" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="${p.line}"/></marker>`,
    `<marker id="cv-arrow-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5" fill="none" stroke="${p.line}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker>`,
    `<marker id="cv-arrow-hollow" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="10" markerHeight="10" orient="auto-start-reverse"><path d="M 1 1.5 L 11 6 L 1 10.5 z" fill="${p.bg}" stroke="${p.line}" stroke-width="1.5" stroke-linejoin="round"/></marker>`,
    `<marker id="cv-diamond-solid" viewBox="0 0 14 10" refX="1" refY="5" markerWidth="11" markerHeight="8" orient="auto"><path d="M 1 5 L 7 1.5 L 13 5 L 7 8.5 z" fill="${p.line}"/></marker>`,
    `<marker id="cv-diamond-hollow" viewBox="0 0 14 10" refX="1" refY="5" markerWidth="11" markerHeight="8" orient="auto"><path d="M 1 5 L 7 1.5 L 13 5 L 7 8.5 z" fill="${p.bg}" stroke="${p.line}" stroke-width="1.4"/></marker>`,
  ].join('');
}

function edgeLabel(x: number, y: number, label: string, p: ThemePalette): string {
  const w = Math.max(36, label.length * 6.8 + 14);
  return `<rect x="${x - w / 2}" y="${y - 10}" width="${w}" height="18" rx="4" fill="${p.bg}" stroke="${p.border}" stroke-width="0.75"/>`
    + `<text x="${x}" y="${y + 3}" text-anchor="middle" font-family="-apple-system, 'Segoe UI', system-ui, sans-serif" font-size="11" fill="${p.muted}">${esc(label)}</text>`;
}

// ---- 1. UML Class Diagram ----

function renderUmlClass(spec: UmlClassSpec, p: ThemePalette): RenderedVisual {
  const padX = Math.round(36 * p.padScale);
  const gapX = Math.round(56 * p.padScale);
  const gapY = Math.round(64 * p.padScale);
  const monoFont = "ui-monospace, SFMono-Regular, Menlo, monospace";
  const sansFont = "-apple-system, 'Segoe UI', system-ui, sans-serif";

  // Measure each class box from its text so nothing ever overflows.
  const boxes = spec.classes.map((cls) => {
    const fields = cls.fields ?? [];
    const methods = cls.methods ?? [];
    const hasStereo = cls.stereotype !== undefined && cls.stereotype !== 'class';
    const maxLineChars = Math.max(
      cls.name.length + 4,
      hasStereo ? (`«${cls.stereotype}»`).length + 2 : 0,
      ...fields.map((f) => f.length),
      ...methods.map((m) => m.length),
    );
    const width = Math.max(185, Math.min(340, Math.round(maxLineChars * 7.4 + 32)));
    const headerH = hasStereo ? 46 : 34;
    const fieldsH = fields.length > 0 ? fields.length * 18 + 14 : 0;
    const methodsH = methods.length > 0 ? methods.length * 18 + 14 : 0;
    const height = headerH + fieldsH + methodsH + (fieldsH === 0 && methodsH === 0 ? 10 : 0);
    return { cls, width, height, headerH, fieldsH, methodsH, x: 0, y: 0, row: 0 };
  });

  const byId = new Map(boxes.map((b) => [b.cls.id, b]));

  // Assign rows: classes that others implement/extend sit above implementers;
  // callers ("uses") sit above targets.
  const rank = new Map<string, number>(boxes.map((b) => [b.cls.id, 0]));
  for (let pass = 0; pass < boxes.length; pass += 1) {
    for (const rel of spec.relations) {
      if (!byId.has(rel.from) || !byId.has(rel.to) || rel.from === rel.to) continue;
      if (rel.kind === 'implements' || rel.kind === 'extends') {
        const parentRank = rank.get(rel.to) ?? 0;
        const childRank = rank.get(rel.from) ?? 0;
        if (childRank <= parentRank) rank.set(rel.from, parentRank + 1);
      } else if (rel.kind === 'uses') {
        const fromRank = rank.get(rel.from) ?? 0;
        const toRank = rank.get(rel.to) ?? 0;
        if (toRank <= fromRank) rank.set(rel.to, fromRank + 1);
      }
    }
  }

  // Group into rows; if everything ended up on row 0, wrap into rows of 3.
  const distinctRanks = new Set(rank.values());
  const rows = new Map<number, typeof boxes>();
  if (distinctRanks.size === 1 && boxes.length > 3) {
    boxes.forEach((b, i) => {
      const r = Math.floor(i / 3);
      b.row = r;
      const list = rows.get(r) ?? [];
      list.push(b);
      rows.set(r, list);
    });
  } else {
    const sortedRanks = [...distinctRanks].sort((a, b) => a - b);
    const rankIndex = new Map(sortedRanks.map((r, i) => [r, i]));
    for (const b of boxes) {
      const r = rankIndex.get(rank.get(b.cls.id) ?? 0) ?? 0;
      b.row = r;
      const list = rows.get(r) ?? [];
      list.push(b);
      rows.set(r, list);
    }
  }

  const orderedRows = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
  const rowWidths = orderedRows.map((list) => list.reduce((sum, b) => sum + b.width, 0) + Math.max(0, list.length - 1) * gapX);
  const contentWidth = Math.max(520, ...rowWidths) + padX * 2;
  const title = titleBlock(spec.title, contentWidth, p);

  let y = title.offsetY;
  for (const list of orderedRows) {
    const totalW = list.reduce((sum, b) => sum + b.width, 0) + Math.max(0, list.length - 1) * gapX;
    let x = (contentWidth - totalW) / 2;
    const rowH = Math.max(...list.map((b) => b.height));
    for (const b of list) {
      b.x = Math.round(x);
      b.y = Math.round(y);
      x += b.width + gapX;
    }
    y += rowH + gapY;
  }
  const totalHeight = y - gapY + 36;

  // Detect bidirectional pairs so opposite edges offset cleanly instead of overlapping.
  const pairCount = new Map<string, number>();
  const pairSeen = new Map<string, number>();
  for (const rel of spec.relations) {
    const key = [rel.from, rel.to].sort().join('::');
    pairCount.set(key, (pairCount.get(key) ?? 0) + 1);
  }

  const edgesSvg: string[] = [];
  for (const rel of spec.relations) {
    const src = byId.get(rel.from);
    const dst = byId.get(rel.to);
    if (src === undefined || dst === undefined || src === dst) continue;

    const key = [rel.from, rel.to].sort().join('::');
    const total = pairCount.get(key) ?? 1;
    const idx = pairSeen.get(key) ?? 0;
    pairSeen.set(key, idx + 1);
    const offset = total > 1 ? (idx - (total - 1) / 2) * 22 : 0;

    let d = '';
    let lx = 0;
    let ly = 0;
    if (src.row === dst.row) {
      const leftToRight = src.x < dst.x;
      const x1 = leftToRight ? src.x + src.width : src.x;
      const x2 = leftToRight ? dst.x : dst.x + dst.width;
      const yLine = Math.min(src.y + src.height, dst.y + dst.height) / 2 + Math.max(src.y, dst.y) / 2 + offset;
      d = `M ${x1} ${yLine} L ${x2} ${yLine}`;
      lx = (x1 + x2) / 2;
      ly = yLine + (offset >= 0 ? -12 : 14);
    } else {
      const goingDown = src.row < dst.row;
      const x1 = src.x + src.width / 2 + offset;
      const y1 = goingDown ? src.y + src.height : src.y;
      const x2 = dst.x + dst.width / 2 + offset;
      const y2 = goingDown ? dst.y : dst.y + dst.height;
      const midY = (y1 + y2) / 2;
      d = Math.abs(x1 - x2) < 4
        ? `M ${x1} ${y1} L ${x2} ${y2}`
        : `M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}`;
      lx = (x1 + x2) / 2;
      ly = midY - 2;
    }

    const dashed = rel.kind === 'implements' || rel.kind === 'uses' || rel.kind === 'creates';
    const markerEnd = rel.kind === 'extends' || rel.kind === 'implements'
      ? 'url(#cv-arrow-hollow)'
      : 'url(#cv-arrow-open)';
    const markerStart = rel.kind === 'composition'
      ? 'url(#cv-diamond-solid)'
      : rel.kind === 'aggregation'
        ? 'url(#cv-diamond-hollow)'
        : '';

    edgesSvg.push(
      `<path d="${d}" fill="none" stroke="${p.line}" stroke-width="1.5"${dashed ? ' stroke-dasharray="5 4"' : ''}${markerStart !== '' ? ` marker-start="${markerStart}"` : ''} marker-end="${markerEnd}"/>`,
    );
    if (rel.label !== undefined && rel.label.trim() !== '') {
      edgesSvg.push(edgeLabel(lx, ly, rel.label, p));
    }
  }

  const boxesSvg = boxes.map((b) => {
    const parts: string[] = [];
    const r = p.radius;
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="${r}" fill="${p.card}" stroke="${p.border}" stroke-width="1.5"/>`);
    parts.push(`<path d="M ${b.x + r} ${b.y} H ${b.x + b.width - r} Q ${b.x + b.width} ${b.y} ${b.x + b.width} ${b.y + r} V ${b.y + b.headerH} H ${b.x} V ${b.y + r} Q ${b.x} ${b.y} ${b.x + r} ${b.y} Z" fill="${p.cardHeader}"/>`);

    const hasStereo = b.cls.stereotype !== undefined && b.cls.stereotype !== 'class';
    if (hasStereo) {
      parts.push(`<text x="${b.x + b.width / 2}" y="${b.y + 17}" text-anchor="middle" font-family="${sansFont}" font-size="10.5" font-style="italic" fill="${p.accent}">«${esc(b.cls.stereotype!)}»</text>`);
      parts.push(`<text x="${b.x + b.width / 2}" y="${b.y + 35}" text-anchor="middle" font-family="${sansFont}" font-size="13" font-weight="600" fill="${p.fg}">${esc(b.cls.name)}</text>`);
    } else {
      parts.push(`<text x="${b.x + b.width / 2}" y="${b.y + 22}" text-anchor="middle" font-family="${sansFont}" font-size="13" font-weight="600" fill="${p.fg}">${esc(b.cls.name)}</text>`);
    }

    let cy = b.y + b.headerH;
    const fields = b.cls.fields ?? [];
    const methods = b.cls.methods ?? [];
    if (fields.length > 0) {
      parts.push(`<line x1="${b.x}" y1="${cy}" x2="${b.x + b.width}" y2="${cy}" stroke="${p.border}" stroke-width="1"/>`);
      fields.forEach((f, i) => {
        parts.push(`<text x="${b.x + 12}" y="${cy + 18 + i * 18}" font-family="${monoFont}" font-size="11.5" fill="${p.fg}">${esc(f)}</text>`);
      });
      cy += b.fieldsH;
    }
    if (methods.length > 0) {
      parts.push(`<line x1="${b.x}" y1="${cy}" x2="${b.x + b.width}" y2="${cy}" stroke="${p.border}" stroke-width="1"/>`);
      methods.forEach((m, i) => {
        parts.push(`<text x="${b.x + 12}" y="${cy + 18 + i * 18}" font-family="${monoFont}" font-size="11.5" fill="${p.fg}">${esc(m)}</text>`);
      });
    }
    return `<g>${parts.join('')}</g>`;
  });

  const body = title.svg + edgesSvg.join('') + boxesSvg.join('');
  return { format: 'svg', content: svgShell(contentWidth, totalHeight, commonArrowDefs(p), body, p), width: contentWidth, height: totalHeight };
}

// ---- 2. Flowchart ----

function renderFlowchart(spec: FlowchartSpec, p: ThemePalette): RenderedVisual {
  const sansFont = "-apple-system, 'Segoe UI', system-ui, sans-serif";
  const horizontal = spec.direction === 'LR';
  const gapMain = Math.round(64 * p.padScale);
  const gapCross = Math.round(36 * p.padScale);

  const nodes = spec.nodes.map((node) => {
    const labelLines = wrapText(node.label, 20);
    const detailLines = node.detail !== undefined ? wrapText(node.detail, 26) : [];
    const w = node.kind === 'decision'
      ? Math.max(150, Math.min(220, Math.max(...labelLines.map((l) => l.length)) * 8 + 54))
      : Math.max(155, Math.min(230, Math.max(...labelLines.map((l) => l.length), ...detailLines.map((l) => l.length)) * 7.2 + 36));
    const h = node.kind === 'decision'
      ? Math.max(76, labelLines.length * 16 + 44)
      : Math.max(48, labelLines.length * 17 + detailLines.length * 14 + (detailLines.length > 0 ? 24 : 20));
    return { node, labelLines, detailLines, w, h, x: 0, y: 0, level: 0 };
  });

  const byId = new Map(nodes.map((n) => [n.node.id, n]));
  const inDegree = new Map<string, number>(nodes.map((n) => [n.node.id, 0]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.node.id, []]));
  for (const e of spec.edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from === e.to) continue;
    adj.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  // BFS topological level assignment (cycle-safe).
  const queue = nodes.filter((n) => (inDegree.get(n.node.id) ?? 0) === 0).map((n) => n.node.id);
  if (queue.length === 0 && nodes[0] !== undefined) queue.push(nodes[0].node.id);
  const visited = new Set<string>(queue);
  let qi = 0;
  while (qi < queue.length) {
    const curId = queue[qi++]!;
    const cur = byId.get(curId)!;
    for (const nextId of adj.get(curId) ?? []) {
      const next = byId.get(nextId)!;
      if (!visited.has(nextId)) {
        visited.add(nextId);
        next.level = cur.level + 1;
        queue.push(nextId);
      } else if (next.level <= cur.level && cur.level < nodes.length) {
        next.level = cur.level + 1;
      }
    }
  }

  const levels = new Map<number, typeof nodes>();
  for (const n of nodes) {
    const list = levels.get(n.level) ?? [];
    list.push(n);
    levels.set(n.level, list);
  }
  const orderedLevels = [...levels.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);

  let width = 0;
  let height = 0;
  let titleOffset = 24;

  if (horizontal) {
    const colWidths = orderedLevels.map((list) => Math.max(...list.map((n) => n.w)));
    const colHeights = orderedLevels.map((list) => list.reduce((s, n) => s + n.h, 0) + Math.max(0, list.length - 1) * gapCross);
    width = Math.max(520, colWidths.reduce((s, w) => s + w, 0) + Math.max(0, orderedLevels.length - 1) * gapMain + 64);
    const title = titleBlock(spec.title, width, p);
    titleOffset = title.offsetY;
    const maxColH = Math.max(...colHeights, 100);
    height = titleOffset + maxColH + 36;
    let x = 32;
    orderedLevels.forEach((list, ci) => {
      const colW = colWidths[ci]!;
      const colH = colHeights[ci]!;
      let y = titleOffset + (maxColH - colH) / 2;
      for (const n of list) {
        n.x = Math.round(x + (colW - n.w) / 2);
        n.y = Math.round(y);
        y += n.h + gapCross;
      }
      x += colW + gapMain;
    });
  } else {
    const rowWidths = orderedLevels.map((list) => list.reduce((s, n) => s + n.w, 0) + Math.max(0, list.length - 1) * gapCross);
    width = Math.max(520, ...rowWidths) + 64;
    const title = titleBlock(spec.title, width, p);
    titleOffset = title.offsetY;
    let y = titleOffset;
    for (const list of orderedLevels) {
      const rowW = list.reduce((s, n) => s + n.w, 0) + Math.max(0, list.length - 1) * gapCross;
      const rowH = Math.max(...list.map((n) => n.h));
      let x = (width - rowW) / 2;
      for (const n of list) {
        n.x = Math.round(x);
        n.y = Math.round(y + (rowH - n.h) / 2);
        x += n.w + gapCross;
      }
      y += rowH + gapMain;
    }
    height = y - gapMain + 36;
  }

  const title = titleBlock(spec.title, width, p);
  const edgesSvg = spec.edges.map((e) => {
    const src = byId.get(e.from);
    const dst = byId.get(e.to);
    if (src === undefined || dst === undefined || src === dst) return '';
    let x1: number; let y1: number; let x2: number; let y2: number; let d: string;
    if (horizontal) {
      x1 = src.x + src.w; y1 = src.y + src.h / 2;
      x2 = dst.x; y2 = dst.y + dst.h / 2;
      const mx = (x1 + x2) / 2;
      d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
    } else {
      x1 = src.x + src.w / 2; y1 = src.y + src.h;
      x2 = dst.x + dst.w / 2; y2 = dst.y;
      const my = (y1 + y2) / 2;
      d = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
    }
    const label = e.label !== undefined && e.label.trim() !== ''
      ? edgeLabel((x1 + x2) / 2, (y1 + y2) / 2, e.label, p)
      : '';
    return `<path d="${d}" fill="none" stroke="${p.line}" stroke-width="1.5" marker-end="url(#cv-arrow-solid)"/>${label}`;
  }).join('');

  const nodesSvg = nodes.map((n) => {
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;
    let shape = '';
    if (n.node.kind === 'start' || n.node.kind === 'end') {
      const fill = n.node.kind === 'start' ? p.accentSoft : p.cardHeader;
      const stroke = n.node.kind === 'start' ? p.accent : p.border;
      shape = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>`;
    } else if (n.node.kind === 'decision') {
      const pts = `${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}`;
      shape = `<polygon points="${pts}" fill="${p.accentSoft}" stroke="${p.accent}" stroke-width="1.6"/>`;
    } else {
      shape = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${p.radius}" fill="${p.card}" stroke="${p.border}" stroke-width="1.5"/>`;
    }

    const totalTextH = n.labelLines.length * 16 + n.detailLines.length * 14 + (n.detailLines.length > 0 ? 4 : 0);
    let ty = cy - totalTextH / 2 + 12;
    const texts: string[] = [];
    for (const line of n.labelLines) {
      texts.push(`<text x="${cx}" y="${ty}" text-anchor="middle" font-family="${sansFont}" font-size="12.5" font-weight="600" fill="${p.fg}">${esc(line)}</text>`);
      ty += 16;
    }
    if (n.detailLines.length > 0) ty += 4;
    for (const line of n.detailLines) {
      texts.push(`<text x="${cx}" y="${ty}" text-anchor="middle" font-family="${sansFont}" font-size="11" fill="${p.muted}">${esc(line)}</text>`);
      ty += 14;
    }
    return `<g>${shape}${texts.join('')}</g>`;
  }).join('');

  return { format: 'svg', content: svgShell(width, height, commonArrowDefs(p), title.svg + edgesSvg + nodesSvg, p), width, height };
}

function truncateLine(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function wrapClamped(text: string, maxChars: number, maxLines: number): string[] {
  const safeMax = Math.max(4, maxChars);
  const raw = wrapText(text, safeMax);
  if (raw.length <= maxLines) {
    return raw.map((line) => truncateLine(line, safeMax));
  }
  const head = raw.slice(0, maxLines - 1).map((line) => truncateLine(line, safeMax));
  const tail = truncateLine(raw.slice(maxLines - 1).join(' '), safeMax);
  return [...head, tail];
}

function roundedOrthogonalPath(points: Array<{ x: number; y: number }>, radius = 8): string {
  // Collapse consecutive duplicate or collinear points.
  const pts: Array<{ x: number; y: number }> = [];
  for (const pt of points) {
    const prev = pts[pts.length - 1];
    if (prev !== undefined && Math.abs(prev.x - pt.x) < 0.5 && Math.abs(prev.y - pt.y) < 0.5) continue;
    pts.push(pt);
    while (pts.length >= 3) {
      const a = pts[pts.length - 3]!;
      const b = pts[pts.length - 2]!;
      const c = pts[pts.length - 1]!;
      const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
      const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
      if (sameX || sameY) {
        pts.splice(pts.length - 2, 1);
      } else {
        break;
      }
    }
  }
  if (pts.length < 2) return '';
  const parts: string[] = [`M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const prev = pts[i - 1]!;
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    const dx1 = prev.x - cur.x;
    const dy1 = prev.y - cur.y;
    const dx2 = next.x - cur.x;
    const dy2 = next.y - cur.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r < 0.5) {
      parts.push(`L ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`);
      continue;
    }
    const p1x = cur.x + (dx1 / len1) * r;
    const p1y = cur.y + (dy1 / len1) * r;
    const p2x = cur.x + (dx2 / len2) * r;
    const p2y = cur.y + (dy2 / len2) * r;
    parts.push(`L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${cur.x.toFixed(1)} ${cur.y.toFixed(1)} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`);
  }
  const last = pts[pts.length - 1]!;
  parts.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);
  return parts.join(' ');
}

function edgeLabelWidth(label: string): number {
  return Math.max(36, label.length * 6.8 + 14);
}

// ---- 3. Architecture Diagram ----

function renderArchitecture(spec: ArchitectureSpec, p: ThemePalette): RenderedVisual {
  const sansFont = "-apple-system, 'Segoe UI', system-ui, sans-serif";
  const baseGapX = Math.round(36 * p.padScale);
  const outerPadX = 24;
  const bandPadRight = 24;

  // 1. Measure layer labels and nodes so badges and text never collide or clip mid-word.
  const wrappedLayerNames = spec.layers.map((l) => wrapClamped(l.name, 16, 3));
  const maxLayerLabelChars = Math.max(8, ...wrappedLayerNames.flat().map((line) => line.length));
  const layerLabelW = Math.max(118, Math.min(156, Math.ceil(maxLayerLabelChars * 7.1 + 24)));

  let maxDesiredNodeW = 176;
  for (const layer of spec.layers) {
    for (const node of layer.nodes) {
      const badgeW = node.badge !== undefined && node.badge.trim() !== ''
        ? Math.ceil(node.badge.trim().length * 6.2 + 14)
        : 0;
      const topRowW = Math.ceil(node.label.length * 7.2) + (badgeW > 0 ? badgeW + 14 : 0) + 24;
      const subRowW = node.subtitle !== undefined ? Math.ceil(node.subtitle.length * 6.2) + 24 : 0;
      maxDesiredNodeW = Math.max(maxDesiredNodeW, topRowW, subRowW);
    }
  }
  const nodeW = Math.min(232, maxDesiredNodeW);

  interface ArchNodeLayout {
    id: string;
    labelLines: string[];
    subLines: string[];
    badge: string | undefined;
    badgeW: number;
    layerIdx: number;
    nodeIdx: number;
    x: number;
    y: number;
    w: number;
    h: number;
  }

  const nodeLayouts: ArchNodeLayout[][] = spec.layers.map((layer, layerIdx) => {
    const items = layer.nodes.map((node, nodeIdx) => {
      const badge = node.badge !== undefined && node.badge.trim() !== '' ? node.badge.trim() : undefined;
      const badgeW = badge !== undefined ? Math.ceil(badge.length * 6.2 + 14) : 0;
      const titleAvailW = nodeW - 24 - (badgeW > 0 ? badgeW + 10 : 0);
      const labelMaxChars = Math.max(8, Math.floor(titleAvailW / 7.2));
      const labelLines = wrapClamped(node.label, labelMaxChars, 2);
      const subMaxChars = Math.max(14, Math.floor((nodeW - 24) / 6.2));
      const subLines = node.subtitle !== undefined && node.subtitle.trim() !== ''
        ? wrapClamped(node.subtitle, subMaxChars, 2)
        : [];
      const h = Math.max(60, 18 + labelLines.length * 16 + (subLines.length > 0 ? 6 + subLines.length * 14 : 0) + 12);
      return { id: node.id, labelLines, subLines, badge, badgeW, layerIdx, nodeIdx, x: 0, y: 0, w: nodeW, h };
    });
    const layerNodeH = Math.max(60, ...items.map((it) => it.h));
    for (const it of items) it.h = layerNodeH;
    return items;
  });

  const nodeById = new Map<string, ArchNodeLayout>();
  for (const row of nodeLayouts) {
    for (const n of row) nodeById.set(n.id, n);
  }

  const validEdges = spec.edges
    .map((e, index) => {
      const s = nodeById.get(e.from);
      const d = nodeById.get(e.to);
      if (s === undefined || d === undefined || s === d) return null;
      return { index, from: e.from, to: e.to, label: e.label?.trim() ?? '', s, d };
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);

  // 2. Size per-gap horizontal spacing so labeled same-layer edges have breathing room.
  const gapsAfter: number[][] = nodeLayouts.map((row) =>
    Array.from({ length: Math.max(0, row.length - 1) }, () => baseGapX),
  );
  const sameLayerSkipEdgesPerLayer = new Array<number>(spec.layers.length).fill(0);
  const gapHasSkipHorizontal = new Array<number>(Math.max(0, spec.layers.length - 1)).fill(0);
  const gapHasLabel = new Array<boolean>(Math.max(0, spec.layers.length - 1)).fill(false);

  let skipLayerEdgeCount = 0;
  for (const e of validEdges) {
    if (e.s.layerIdx === e.d.layerIdx) {
      const diff = Math.abs(e.s.nodeIdx - e.d.nodeIdx);
      if (diff === 1) {
        const leftIdx = Math.min(e.s.nodeIdx, e.d.nodeIdx);
        if (e.label !== '') {
          const needed = Math.ceil(edgeLabelWidth(e.label) + 34);
          gapsAfter[e.s.layerIdx]![leftIdx] = Math.max(gapsAfter[e.s.layerIdx]![leftIdx]!, needed);
        }
      } else {
        sameLayerSkipEdgesPerLayer[e.s.layerIdx]! += 1;
      }
    } else if (Math.abs(e.s.layerIdx - e.d.layerIdx) === 1) {
      const upper = Math.min(e.s.layerIdx, e.d.layerIdx);
      if (e.label !== '') gapHasLabel[upper] = true;
    } else {
      skipLayerEdgeCount += 1;
      const firstGap = e.d.layerIdx > e.s.layerIdx ? e.s.layerIdx : e.s.layerIdx - 1;
      const lastGap = e.d.layerIdx > e.s.layerIdx ? e.d.layerIdx - 1 : e.d.layerIdx;
      gapHasSkipHorizontal[firstGap] = (gapHasSkipHorizontal[firstGap] ?? 0) + 1;
      if (lastGap !== firstGap) {
        gapHasSkipHorizontal[lastGap] = (gapHasSkipHorizontal[lastGap] ?? 0) + 1;
      }
      if (e.label !== '') {
        gapHasLabel[firstGap] = true;
        gapHasLabel[lastGap] = true;
      }
    }
  }

  const rowWidths = nodeLayouts.map((row, li) =>
    row.length * nodeW + (gapsAfter[li]?.reduce((acc, g) => acc + g, 0) ?? 0),
  );
  const maxRowW = Math.max(nodeW, ...rowWidths);
  const routingGutterW = skipLayerEdgeCount > 0 ? Math.min(84, 24 + skipLayerEdgeCount * 16) : 0;
  const contentStartX = outerPadX + layerLabelW + 16 + (skipLayerEdgeCount > 0 ? Math.min(48, 16 + skipLayerEdgeCount * 12) : 0);
  const width = Math.max(600, contentStartX + maxRowW + routingGutterW + bandPadRight + outerPadX);
  const title = titleBlock(spec.title, width, p);

  // 3. Position layer bands and nodes.
  const bands: Array<{ top: number; bottom: number; nodeY: number; nodeH: number }> = [];
  let y = title.offsetY;
  for (let li = 0; li < spec.layers.length; li += 1) {
    const row = nodeLayouts[li]!;
    const layerNodeH = row[0]?.h ?? 60;
    const skipCount = sameLayerSkipEdgesPerLayer[li] ?? 0;
    const bandPadTop = 18 + skipCount * 22;
    const bandPadBottom = 18;
    const bandH = bandPadTop + layerNodeH + bandPadBottom;
    const nodeY = y + bandPadTop;

    const rowW = rowWidths[li]!;
    let x = contentStartX + Math.max(0, (maxRowW - rowW) / 2);
    for (let ni = 0; ni < row.length; ni += 1) {
      const n = row[ni]!;
      n.x = Math.round(x);
      n.y = Math.round(nodeY);
      x += nodeW + (gapsAfter[li]?.[ni] ?? baseGapX);
    }

    bands.push({ top: y, bottom: y + bandH, nodeY, nodeH: layerNodeH });
    const baseGapY = Math.round((gapHasLabel[li] ? 54 : 44) * p.padScale);
    const extraGapY = Math.max(0, (gapHasSkipHorizontal[li] ?? 0) - 1) * 14;
    y += bandH + (li < spec.layers.length - 1 ? baseGapY + extraGapY : 0);
  }
  const height = y + 28;

  // 4. Render layer bands and node cards.
  const layersSvg: string[] = [];
  for (let li = 0; li < spec.layers.length; li += 1) {
    const band = bands[li]!;
    const bandH = band.bottom - band.top;
    const nameLines = wrappedLayerNames[li]!;
    const nameStartY = band.top + bandH / 2 - ((nameLines.length - 1) * 15) / 2 + 4;
    const nameSvg = nameLines
      .map((line, idx) => `<text x="${outerPadX + 16}" y="${nameStartY + idx * 15}" font-family="${sansFont}" font-size="12" font-weight="600" fill="${p.muted}">${esc(line)}</text>`)
      .join('');
    layersSvg.push(
      `<rect x="${outerPadX}" y="${band.top}" width="${width - outerPadX * 2}" height="${bandH}" rx="${p.radius + 2}" fill="${p.cardHeader}" fill-opacity="0.55" stroke="${p.border}" stroke-width="1"/>`,
      nameSvg,
    );

    for (const n of nodeLayouts[li]!) {
      const badgeSvg = n.badge !== undefined
        ? `<rect x="${n.x + n.w - n.badgeW - 10}" y="${n.y + 10}" width="${n.badgeW}" height="17" rx="8.5" fill="${p.accentSoft}"/>`
          + `<text x="${n.x + n.w - n.badgeW / 2 - 10}" y="${n.y + 21.5}" text-anchor="middle" font-family="${sansFont}" font-size="9.5" font-weight="600" fill="${p.accent}">${esc(n.badge)}</text>`
        : '';
      const labelSvg = n.labelLines
        .map((line, idx) => `<text x="${n.x + 12}" y="${n.y + 23 + idx * 16}" font-family="${sansFont}" font-size="12.5" font-weight="600" fill="${p.fg}">${esc(line)}</text>`)
        .join('');
      const subStartY = n.y + 23 + (n.labelLines.length - 1) * 16 + 19;
      const subSvg = n.subLines
        .map((line, idx) => `<text x="${n.x + 12}" y="${subStartY + idx * 14}" font-family="${sansFont}" font-size="11" fill="${p.muted}">${esc(line)}</text>`)
        .join('');
      layersSvg.push(
        `<g><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${p.radius}" fill="${p.card}" stroke="${p.border}" stroke-width="1.4"/>${labelSvg}${badgeSvg}${subSvg}</g>`,
      );
    }
  }

  // 5. Assign sorted ports along node sides so multiple edges never pile onto one point.
  type Side = 'top' | 'bottom' | 'left' | 'right';
  const portBuckets = new Map<string, Array<{ edgeIdx: number; role: 'src' | 'dst'; sortKey: number }>>();

  const registerPort = (nodeId: string, side: Side, edgeIdx: number, role: 'src' | 'dst', sortKey: number): void => {
    const key = `${nodeId}:${side}`;
    const list = portBuckets.get(key) ?? [];
    list.push({ edgeIdx, role, sortKey });
    portBuckets.set(key, list);
  };

  for (const e of validEdges) {
    let srcSide: Side;
    let dstSide: Side;
    if (e.s.layerIdx === e.d.layerIdx) {
      const diff = e.d.nodeIdx - e.s.nodeIdx;
      if (diff === 1) {
        srcSide = 'right';
        dstSide = 'left';
      } else if (diff === -1) {
        srcSide = 'left';
        dstSide = 'right';
      } else {
        srcSide = 'top';
        dstSide = 'top';
      }
    } else if (e.d.layerIdx > e.s.layerIdx) {
      srcSide = 'bottom';
      dstSide = 'top';
    } else {
      srcSide = 'top';
      dstSide = 'bottom';
    }

    const sCx = e.s.x + e.s.w / 2;
    const sCy = e.s.y + e.s.h / 2;
    const dCx = e.d.x + e.d.w / 2;
    const dCy = e.d.y + e.d.h / 2;
    registerPort(e.s.id, srcSide, e.index, 'src', srcSide === 'left' || srcSide === 'right' ? dCy : dCx);
    registerPort(e.d.id, dstSide, e.index, 'dst', dstSide === 'left' || dstSide === 'right' ? sCy : sCx);
  }

  const portCoords = new Map<string, { x: number; y: number }>();
  for (const [key, list] of portBuckets.entries()) {
    list.sort((a, b) => a.sortKey - b.sortKey || a.edgeIdx - b.edgeIdx);
    const [nodeId, side] = key.split(':') as [string, Side];
    const n = nodeById.get(nodeId)!;
    const count = list.length;
    list.forEach((item, idx) => {
      const frac = count === 1 ? 0.5 : 0.28 + (0.44 * idx) / (count - 1);
      let px = n.x + n.w / 2;
      let py = n.y + n.h / 2;
      if (side === 'top') {
        px = n.x + n.w * frac;
        py = n.y;
      } else if (side === 'bottom') {
        px = n.x + n.w * frac;
        py = n.y + n.h;
      } else if (side === 'left') {
        px = n.x;
        py = n.y + n.h * frac;
      } else {
        px = n.x + n.w;
        py = n.y + n.h * frac;
      }
      portCoords.set(`${item.edgeIdx}:${item.role}`, { x: px, y: py });
    });
  }

  // 6. Route edges cleanly outside all node rectangles.
  const sameLayerSkipLane = new Array<number>(spec.layers.length).fill(0);
  const gapLaneCursor = new Array<number>(Math.max(0, spec.layers.length - 1)).fill(0);
  let rightGutterLane = 0;
  let leftGutterLane = 0;
  const rightGutterBaseX = contentStartX + maxRowW + 18;
  const leftGutterBaseX = contentStartX - 18;

  const isVerticalXClear = (gx: number, minLayer: number, maxLayer: number): boolean => {
    for (let li = minLayer + 1; li < maxLayer; li += 1) {
      for (const n of nodeLayouts[li]!) {
        if (gx >= n.x - 10 && gx <= n.x + n.w + 10) return false;
      }
    }
    return true;
  };

  const edgePathsSvg: string[] = [];
  const pendingLabels: Array<{ x: number; y: number; text: string }> = [];

  for (const e of validEdges) {
    const p1 = portCoords.get(`${e.index}:src`)!;
    const p2 = portCoords.get(`${e.index}:dst`)!;
    let pathD = '';
    let labelX = (p1.x + p2.x) / 2;
    let labelY = (p1.y + p2.y) / 2;

    if (e.s.layerIdx === e.d.layerIdx) {
      const diff = Math.abs(e.s.nodeIdx - e.d.nodeIdx);
      if (diff === 1) {
        // Adjacent nodes in the same layer: crisp straight horizontal arrow.
        pathD = `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
        labelX = (p1.x + p2.x) / 2;
        labelY = (p1.y + p2.y) / 2;
      } else {
        // Non-adjacent nodes in the same layer: route cleanly in the top detour channel.
        const lane = sameLayerSkipLane[e.s.layerIdx]!;
        sameLayerSkipLane[e.s.layerIdx] = lane + 1;
        const channelY = bands[e.s.layerIdx]!.top + 14 + lane * 20;
        pathD = roundedOrthogonalPath([
          p1,
          { x: p1.x, y: channelY },
          { x: p2.x, y: channelY },
          p2,
        ]);
        labelX = (p1.x + p2.x) / 2;
        labelY = channelY;
      }
    } else if (Math.abs(e.s.layerIdx - e.d.layerIdx) === 1) {
      // Adjacent layers: smooth cubic bezier strictly through the inter-layer gap.
      const upper = Math.min(e.s.layerIdx, e.d.layerIdx);
      const gapMidY = (bands[upper]!.bottom + bands[upper + 1]!.top) / 2;
      pathD = `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${p1.x.toFixed(1)} ${gapMidY.toFixed(1)}, ${p2.x.toFixed(1)} ${gapMidY.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
      labelX = (p1.x + p2.x) / 2;
      labelY = gapMidY;
    } else {
      // Multi-layer skip edge: route through inter-layer gaps and a clear vertical gutter.
      const goingDown = e.d.layerIdx > e.s.layerIdx;
      const minLayer = Math.min(e.s.layerIdx, e.d.layerIdx);
      const maxLayer = Math.max(e.s.layerIdx, e.d.layerIdx);
      const firstGapIdx = goingDown ? e.s.layerIdx : e.s.layerIdx - 1;
      const lastGapIdx = goingDown ? e.d.layerIdx - 1 : e.d.layerIdx;

      const allocGapY = (gapIdx: number): number => {
        const lane = gapLaneCursor[gapIdx] ?? 0;
        gapLaneCursor[gapIdx] = lane + 1;
        const baseMid = (bands[gapIdx]!.bottom + bands[gapIdx + 1]!.top) / 2;
        const offset = lane === 0 ? 0 : (lane % 2 === 1 ? -1 : 1) * Math.ceil(lane / 2) * 12;
        return baseMid + offset;
      };

      const gap1Y = allocGapY(firstGapIdx);
      const gap2Y = allocGapY(lastGapIdx);

      const midX = (p1.x + p2.x) / 2;
      let gx: number;
      if (isVerticalXClear(midX, minLayer, maxLayer)) {
        gx = midX;
      } else {
        const distRight = Math.abs(rightGutterBaseX - midX);
        const distLeft = Math.abs(leftGutterBaseX - midX);
        if (distRight <= distLeft) {
          gx = rightGutterBaseX + rightGutterLane * 14;
          rightGutterLane += 1;
        } else {
          gx = leftGutterBaseX - leftGutterLane * 14;
          leftGutterLane += 1;
        }
      }

      pathD = roundedOrthogonalPath([
        p1,
        { x: p1.x, y: gap1Y },
        { x: gx, y: gap1Y },
        { x: gx, y: gap2Y },
        { x: p2.x, y: gap2Y },
        p2,
      ]);

      // Place label on the longer horizontal segment in the inter-layer whitespace.
      const seg1Len = Math.abs(gx - p1.x);
      const seg2Len = Math.abs(p2.x - gx);
      if (seg1Len >= seg2Len) {
        labelX = (p1.x + gx) / 2;
        labelY = gap1Y;
      } else {
        labelX = (gx + p2.x) / 2;
        labelY = gap2Y;
      }
    }

    edgePathsSvg.push(
      `<path d="${pathD}" fill="none" stroke="${p.line}" stroke-width="1.4" marker-end="url(#cv-arrow-solid)"/>`,
    );
    if (e.label !== '') {
      pendingLabels.push({ x: labelX, y: labelY, text: e.label });
    }
  }

  // 7. Place edge labels with lightweight collision avoidance against nodes and other labels.
  const allNodeBoxes = nodeLayouts.flat().map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));
  const placedLabelBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];
  const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean =>
    a.x < b.x + b.w + 2 && a.x + a.w + 2 > b.x && a.y < b.y + b.h + 2 && a.y + a.h + 2 > b.y;

  const edgeLabelsSvg = pendingLabels.map((lbl) => {
    const w = edgeLabelWidth(lbl.text);
    const h = 18;
    const candidates = [
      { dx: 0, dy: 0 },
      { dx: 0, dy: -20 },
      { dx: 0, dy: 20 },
      { dx: 36, dy: 0 },
      { dx: -36, dy: 0 },
    ];
    let bestX = lbl.x;
    let bestY = lbl.y;
    for (const c of candidates) {
      const box = { x: lbl.x + c.dx - w / 2, y: lbl.y + c.dy - 10, w, h };
      const hitsLabel = placedLabelBoxes.some((b) => overlaps(box, b));
      const hitsNode = allNodeBoxes.some((b) => overlaps(box, b));
      if (!hitsLabel && !hitsNode) {
        bestX = lbl.x + c.dx;
        bestY = lbl.y + c.dy;
        break;
      }
    }
    placedLabelBoxes.push({ x: bestX - w / 2, y: bestY - 10, w, h });
    return edgeLabel(bestX, bestY, lbl.text, p);
  }).join('');

  return {
    format: 'svg',
    content: svgShell(width, height, commonArrowDefs(p), title.svg + layersSvg.join('') + edgePathsSvg.join('') + edgeLabelsSvg, p),
    width,
    height,
  };
}

// ---- 4. Sequence Diagram ----

function renderSequence(spec: SequenceSpec, p: ThemePalette): RenderedVisual {
  const sansFont = "-apple-system, 'Segoe UI', system-ui, sans-serif";
  const colGap = Math.round(160 * p.padScale);
  const boxW = 132;
  const boxH = 36;
  const msgStep = Math.round(46 * p.padScale);

  const width = Math.max(520, spec.participants.length * colGap + 64);
  const title = titleBlock(spec.title, width, p);
  const topY = title.offsetY + 6;
  const firstMsgY = topY + boxH + 34;
  const bottomY = firstMsgY + spec.messages.length * msgStep + 14;
  const height = bottomY + boxH + 26;

  const span = width - 128;
  const stepX = spec.participants.length > 1 ? span / (spec.participants.length - 1) : 0;
  const colX = new Map<string, number>();

  const actorsSvg = spec.participants.map((part, i) => {
    const cx = Math.round(64 + i * stepX);
    colX.set(part.id, cx);
    const bx = cx - boxW / 2;
    return [
      `<line x1="${cx}" y1="${topY + boxH}" x2="${cx}" y2="${bottomY}" stroke="${p.border}" stroke-width="1.3" stroke-dasharray="5 4"/>`,
      `<rect x="${bx}" y="${topY}" width="${boxW}" height="${boxH}" rx="${p.radius}" fill="${p.card}" stroke="${p.border}" stroke-width="1.4"/>`,
      `<text x="${cx}" y="${topY + 22}" text-anchor="middle" font-family="${sansFont}" font-size="12" font-weight="600" fill="${p.fg}">${esc(part.label)}</text>`,
      `<rect x="${bx}" y="${bottomY}" width="${boxW}" height="${boxH}" rx="${p.radius}" fill="${p.card}" stroke="${p.border}" stroke-width="1.4"/>`,
      `<text x="${cx}" y="${bottomY + 22}" text-anchor="middle" font-family="${sansFont}" font-size="12" font-weight="600" fill="${p.fg}">${esc(part.label)}</text>`,
    ].join('');
  }).join('');

  const msgsSvg = spec.messages.map((msg, i) => {
    const x1 = colX.get(msg.from);
    const x2 = colX.get(msg.to);
    if (x1 === undefined || x2 === undefined) return '';
    const y = firstMsgY + i * msgStep;
    const dashed = msg.kind === 'reply';
    const marker = msg.kind === 'sync' ? 'url(#cv-arrow-solid)' : 'url(#cv-arrow-open)';
    if (x1 === x2) {
      return `<path d="M ${x1} ${y - 8} H ${x1 + 42} V ${y + 12} H ${x1}" fill="none" stroke="${p.line}" stroke-width="1.5" marker-end="${marker}"/>`
        + `<text x="${x1 + 48}" y="${y + 5}" font-family="${sansFont}" font-size="11.5" fill="${p.fg}">${esc(msg.label)}</text>`;
    }
    const midX = (x1 + x2) / 2;
    return `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${p.line}" stroke-width="1.5"${dashed ? ' stroke-dasharray="5 4"' : ''} marker-end="${marker}"/>`
      + `<text x="${midX}" y="${y - 8}" text-anchor="middle" font-family="${sansFont}" font-size="11.5" fill="${p.fg}">${esc(msg.label)}</text>`;
  }).join('');

  return { format: 'svg', content: svgShell(width, height, commonArrowDefs(p), title.svg + actorsSvg + msgsSvg, p), width, height };
}

// ---- 5. Timeline & Roadmap ----

function renderTimeline(spec: TimelineSpec, p: ThemePalette): RenderedVisual {
  const sansFont = "-apple-system, 'Segoe UI', system-ui, sans-serif";
  const width = 660;
  const title = titleBlock(spec.title, width, p);
  const spineX = 128;
  const cardX = 160;
  const cardW = width - cardX - 28;
  const gapY = Math.round(16 * p.padScale);

  const itemsSvg: string[] = [];
  let y = title.offsetY + 6;
  const centers: number[] = [];

  for (const item of spec.items) {
    const summaryLines = item.summary !== undefined ? wrapText(item.summary, 62) : [];
    const cardH = Math.max(54, 34 + summaryLines.length * 16 + (summaryLines.length > 0 ? 10 : 0));
    const cy = y + cardH / 2;
    centers.push(cy);

    const dotFill = item.status === 'done' ? p.accent : item.status === 'active' ? p.bg : p.cardHeader;
    const dotStroke = item.status === 'upcoming' ? p.border : p.accent;

    itemsSvg.push(
      `<text x="${spineX - 20}" y="${cy + 4}" text-anchor="end" font-family="${sansFont}" font-size="11.5" font-weight="600" fill="${p.muted}">${esc(item.date)}</text>`,
      `<rect x="${cardX}" y="${y}" width="${cardW}" height="${cardH}" rx="${p.radius}" fill="${p.card}" stroke="${item.status === 'active' ? p.accent : p.border}" stroke-width="${item.status === 'active' ? 1.8 : 1.2}"/>`,
      `<text x="${cardX + 14}" y="${y + 23}" font-family="${sansFont}" font-size="13" font-weight="600" fill="${p.fg}">${esc(item.title)}</text>`,
      ...summaryLines.map((line, li) => `<text x="${cardX + 14}" y="${y + 42 + li * 16}" font-family="${sansFont}" font-size="11.5" fill="${p.muted}">${esc(line)}</text>`),
      `<circle cx="${spineX}" cy="${cy}" r="7" fill="${dotFill}" stroke="${dotStroke}" stroke-width="2"/>`,
      item.status === 'active' ? `<circle cx="${spineX}" cy="${cy}" r="3" fill="${p.accent}"/>` : '',
    );
    y += cardH + gapY;
  }

  const spine = centers.length > 1
    ? `<line x1="${spineX}" y1="${centers[0]!}" x2="${spineX}" y2="${centers[centers.length - 1]!}" stroke="${p.border}" stroke-width="2"/>`
    : '';
  const height = y - gapY + 28;
  return { format: 'svg', content: svgShell(width, height, '', title.svg + spine + itemsSvg.join(''), p), width, height };
}

// ---- 6. Comparison Matrix ----

function renderComparison(spec: ComparisonSpec, p: ThemePalette): RenderedVisual {
  const sansFont = "-apple-system, 'Segoe UI', system-ui, sans-serif";
  const labelColW = 150;
  const colW = Math.max(150, Math.floor(540 / spec.columns.length));
  const tableW = labelColW + colW * spec.columns.length;
  const width = tableW + 48;
  const title = titleBlock(spec.title, width, p);
  const startX = 24;
  let y = title.offsetY + 4;

  const headerH = 48;
  const parts: string[] = [];
  parts.push(`<rect x="${startX}" y="${y}" width="${tableW}" height="${headerH}" rx="${p.radius}" fill="${p.cardHeader}" stroke="${p.border}" stroke-width="1.2"/>`);
  spec.columns.forEach((col, ci) => {
    const cx = startX + labelColW + ci * colW;
    parts.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + headerH}" stroke="${p.border}" stroke-width="1"/>`);
    parts.push(`<text x="${cx + 12}" y="${y + (col.badge !== undefined ? 21 : 29)}" font-family="${sansFont}" font-size="12.5" font-weight="600" fill="${p.fg}">${esc(col.title)}</text>`);
    if (col.badge !== undefined) {
      parts.push(`<text x="${cx + 12}" y="${y + 38}" font-family="${sansFont}" font-size="10.5" fill="${p.accent}">${esc(col.badge)}</text>`);
    }
  });
  y += headerH;

  const maxChars = Math.max(14, Math.floor((colW - 24) / 6.8));
  spec.rows.forEach((row, ri) => {
    const wrappedCells = spec.columns.map((_, ci) => wrapText(row.values[ci] ?? '—', maxChars));
    const maxLines = Math.max(1, ...wrappedCells.map((lines) => lines.length));
    const rowH = Math.max(36, maxLines * 16 + 18);
    const fill = ri % 2 === 0 ? p.card : p.bg;
    parts.push(`<rect x="${startX}" y="${y}" width="${tableW}" height="${rowH}" fill="${fill}" stroke="${p.border}" stroke-width="1"/>`);
    parts.push(`<text x="${startX + 12}" y="${y + 23}" font-family="${sansFont}" font-size="12" font-weight="600" fill="${p.muted}">${esc(row.label)}</text>`);
    wrappedCells.forEach((lines, ci) => {
      const cx = startX + labelColW + ci * colW;
      parts.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + rowH}" stroke="${p.border}" stroke-width="1"/>`);
      lines.forEach((line, li) => {
        parts.push(`<text x="${cx + 12}" y="${y + 22 + li * 16}" font-family="${sansFont}" font-size="12" fill="${p.fg}">${esc(line)}</text>`);
      });
    });
    y += rowH;
  });

  const height = y + 26;
  return { format: 'svg', content: svgShell(width, height, '', title.svg + parts.join(''), p), width, height };
}

// ---- Custom HTML Template Filler ----

function renderBlock(template: string, scope: Record<string, unknown>): string {
  // Expand {{#each field}}...{{/each}} blocks (supports nesting one level deep for details).
  const eachRe = /\{\{#each\s+([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/each\}\}/g;
  const withLoops = template.replace(eachRe, (_match, key: string, inner: string) => {
    const list = scope[key];
    if (!Array.isArray(list)) return '';
    return list.map((item) => {
      if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
        return inner.replace(/\{\{\s*this\s*\}\}/g, esc(String(item)));
      }
      if (typeof item === 'object' && item !== null) {
        return renderBlock(inner, item as Record<string, unknown>);
      }
      return '';
    }).join('');
  });

  return withLoops.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = scope[key];
    if (val === undefined || val === null) return '';
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return esc(String(val));
    return '';
  });
}

function renderCustomHtml(data: Record<string, unknown>, htmlTemplate: string, css: string | undefined, p: ThemePalette): RenderedVisual {
  const vars = [
    `:root {`,
    `--tpl-fg: ${p.fg};`,
    `--tpl-muted: ${p.muted};`,
    `--tpl-surface: ${p.bg};`,
    `--tpl-card: ${p.card};`,
    `--tpl-border: ${p.border};`,
    `--tpl-accent: ${p.accent};`,
    `--tpl-accent-soft: ${p.accentSoft};`,
    `--tpl-radius: ${p.radius}px;`,
    `}`,
  ].join(' ');
  const filled = renderBlock(htmlTemplate, data);
  const combined = `<style>${vars}\n${css ?? ''}</style>${filled}`;
  return { format: 'html', content: sanitizeVisualHtml(combined), width: 720, height: 420 };
}

// ---- Public entrypoint ----

function renderBuiltIn(spec: BuiltInVisualSpec, p: ThemePalette): RenderedVisual {
  switch (spec.template) {
    case 'uml-class': return renderUmlClass(spec, p);
    case 'flowchart': return renderFlowchart(spec, p);
    case 'architecture': return renderArchitecture(spec, p);
    case 'sequence': return renderSequence(spec, p);
    case 'timeline': return renderTimeline(spec, p);
    case 'comparison': return renderComparison(spec, p);
  }
}

export function renderVisualTemplate(parsed: ParsedVisualSpec, dark: boolean): RenderedVisual {
  const p = paletteFor(dark, parsed.template.style);
  if (parsed.kind === 'layout') return renderBuiltIn(parsed.spec, p);
  return renderCustomHtml(parsed.data, parsed.template.htmlTemplate ?? '', parsed.template.css, p);
}
