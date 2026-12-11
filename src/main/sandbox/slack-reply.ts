import { artifactFileName, splitArtifactBlocks } from '@shared/generated-artifacts';
import { generateArtifactFile } from '../artifacts/generate-artifact';

export interface SlackUpload {
  name: string;
  read(): Uint8Array | Promise<Uint8Array>;
}

const COMPACT_TABLE_MAX_COLS = 4;
const COMPACT_TABLE_MAX_WIDTH = 64;
const SEPARATOR_CELL = /^:?-{3,}:?$/;
const MARKDOWN_LINK_RE = /!?\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/;

/** Split one GFM table row into trimmed cell strings, respecting escaped pipes `\|` and inline code. */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 2 && cells.every((cell) => SEPARATOR_CELL.test(cell));
}

function isTableHeaderLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes('|') && splitTableRow(trimmed).length >= 2;
}

function renderCompactMonospaceTable(headers: readonly string[], rows: readonly string[][]): string {
  const colCount = headers.length;
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)),
  );
  const formatRow = (cells: readonly string[]): string =>
    Array.from({ length: colCount }, (_, i) => (cells[i] ?? '').padEnd(widths[i]!)).join(' | ').trimEnd();
  const divider = widths.map((w) => '-'.repeat(w)).join('-+-');
  return [
    '```',
    formatRow(headers),
    divider,
    ...rows.map(formatRow),
    '```',
  ].join('\n');
}

function renderStructuredListTable(headers: readonly string[], rows: readonly string[][]): string {
  const headerSummary = headers.filter(Boolean).join(' · ');
  const lines: string[] = [];
  if (headerSummary !== '') lines.push(`**${headerSummary}**`);
  for (const row of rows) {
    const primary = (row[0] ?? '').trim();
    const rest: string[] = [];
    for (let i = 1; i < headers.length; i += 1) {
      const value = (row[i] ?? '').trim();
      if (value === '') continue;
      if (headers.length > 3) {
        const label = headers[i]?.trim();
        rest.push(label ? `${label}: ${value}` : value);
      } else {
        rest.push(value);
      }
    }
    const lead = primary !== '' ? `**${primary}**` : '';
    const tail = rest.join(' · ');
    if (lead !== '' && tail !== '') lines.push(`- ${lead} — ${tail}`);
    else if (lead !== '') lines.push(`- ${lead}`);
    else if (tail !== '') lines.push(`- ${tail}`);
  }
  return lines.join('\n');
}

function formatTableForSlack(headers: readonly string[], rows: readonly string[][]): string {
  const normalizedRows = rows.map((row) =>
    Array.from({ length: headers.length }, (_, i) => (row[i] ?? '').trim()),
  );
  const hasRichFormatting = [...headers, ...normalizedRows.flat()].some((cell) =>
    MARKDOWN_LINK_RE.test(cell) || /[*_~`]/.test(cell) || cell.includes('http://') || cell.includes('https://'),
  );
  if (!hasRichFormatting && headers.length <= COMPACT_TABLE_MAX_COLS) {
    const widths = headers.map((h, i) =>
      Math.max(h.length, ...normalizedRows.map((r) => (r[i] ?? '').length)),
    );
    const totalWidth = widths.reduce((sum, w) => sum + w, 0) + Math.max(0, widths.length - 1) * 3;
    if (totalWidth <= COMPACT_TABLE_MAX_WIDTH) {
      return renderCompactMonospaceTable(headers, normalizedRows);
    }
  }
  return renderStructuredListTable(headers, normalizedRows);
}

/**
 * Deterministically translate GFM pipe tables (as rendered on the Electron
 * frontend) into Slack-friendly formats while leaving fenced code blocks
 * untouched:
 * - Compact plain-text tables -> aligned monospace code-block table
 * - Wide tables or tables containing links/formatting -> structured bullet rows
 *   with clickable links preserved
 */
export function translateTablesForSlack(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let fence: { char: string; length: number } | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      if (fence === undefined) {
        fence = { char: marker[0]!, length: marker.length };
      } else if (marker[0] === fence.char && marker.length >= fence.length && line.trim().slice(marker.length).trim() === '') {
        fence = undefined;
      }
      out.push(line);
      continue;
    }
    if (fence !== undefined) {
      out.push(line);
      continue;
    }

    if (i + 1 < lines.length && isTableHeaderLine(line) && isTableSeparatorLine(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length) {
        const rowLine = lines[j]!;
        if (rowLine.trim() === '' || !rowLine.includes('|') || /^ {0,3}(`{3,}|~{3,})/.test(rowLine)) break;
        rows.push(splitTableRow(rowLine));
        j += 1;
      }
      if (rows.length > 0) {
        out.push(formatTableForSlack(headers, rows));
        i = j - 1;
        continue;
      }
    }

    out.push(line);
  }
  return out.join('\n');
}

/** Convert standard Markdown (after table translation) to Slack `mrkdwn` fallback text. */
export function markdownToSlackMrkdwn(markdown: string): string {
  const translated = translateTablesForSlack(markdown);
  const lines = translated.split(/\r?\n/);
  const out: string[] = [];
  let fence: { char: string; length: number } | undefined;

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      if (fence === undefined) fence = { char: marker[0]!, length: marker.length };
      else if (marker[0] === fence.char && marker.length >= fence.length && line.trim().slice(marker.length).trim() === '') fence = undefined;
      out.push(line);
      continue;
    }
    if (fence !== undefined) {
      out.push(line);
      continue;
    }

    // Protect inline code spans while transforming links, bold, headings, and bullets.
    const codeSpans: string[] = [];
    let work = line.replace(/`[^`]+`/g, (match) => {
      const token = `\u0000CODE${codeSpans.length}\u0000`;
      codeSpans.push(match);
      return token;
    });
    work = work
      .replace(/^ {0,3}#{1,6}\s+(.+)$/, '*$1*')
      .replace(/^(\s*)[-*]\s+/, '$1• ')
      .replace(/!?\[([^\]]+)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g, '<$2|$1>')
      .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
      .replace(/~~([^~\n]+)~~/g, '~$1~');
    work = work.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] ?? '');
    out.push(work);
  }
  return out.join('\n');
}

export function prepareSlackReply(text: string): { markdown: string; files: SlackUpload[] } {
  const prose: string[] = [];
  const files: SlackUpload[] = [];
  for (const segment of splitArtifactBlocks(text)) {
    if (segment.type === 'markdown') {
      prose.push(segment.text
        .replace(/^\s*```conductor\.workingStyle[ \t]*\r?\n[\s\S]*?(?:^\s*```[ \t]*$|$(?![\s\S]))/gm, '')
        .replace(/^\s*```a2ui[ \t]*\r?\n[\s\S]*?(?:^\s*```[ \t]*$|$(?![\s\S]))/gm, 'Open this reply in Conductor to use its interactive form.'));
    } else if (segment.spec !== null) {
      const spec = segment.spec;
      files.push({ name: artifactFileName(spec), read: () => Buffer.from(generateArtifactFile(spec).dataBase64, 'base64') });
    } else {
      prose.push('Conductor could not generate one of the attached files.');
    }
  }
  return { markdown: translateTablesForSlack(prose.join('\n\n').trim()), files };
}

/** Slack accepts 12,000 characters of Markdown. Keep fenced code readable across posts. */
export function slackMarkdownChunks(markdown: string): string[] {
  const limit = 12_000;
  if (markdown.length <= limit) return [markdown];
  const chunks: string[] = [];
  let rest = markdown;
  let fence: { marker: string; opener: string } | undefined;
  while (rest.length > 0) {
    const prefix: string = fence === undefined ? '' : `${fence.opener}\n`;
    // Leave room to close a fence before sending and reopen it in the next post.
    const budget: number = limit - prefix.length - 260;
    let split: number = rest.length;
    if (split > budget) {
      const paragraph: number = rest.lastIndexOf('\n\n', budget - 2) + 2;
      const line: number = rest.lastIndexOf('\n', budget - 1) + 1;
      split = paragraph >= budget * 0.6 ? paragraph : line >= budget * 0.6 ? line : budget;
      if (/[\uD800-\uDBFF]/.test(rest.charAt(split - 1))) split -= 1;
    }
    const section: string = rest.slice(0, split);
    for (const match of section.matchAll(/^ {0,3}(`{3,256}|~{3,256})([^\r\n]{0,240})\r?$/gm)) {
      const marker: string = match[1]!;
      if (fence === undefined) fence = { marker, opener: match[0].trim() };
      else if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && match[2]?.trim() === '') fence = undefined;
    }
    chunks.push(`${prefix}${section}${fence === undefined ? '' : `\n${fence.marker}`}`);
    rest = rest.slice(split);
  }
  return chunks;
}
