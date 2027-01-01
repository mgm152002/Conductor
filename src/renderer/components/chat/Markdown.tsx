import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
// Match the markup produced by rehype-katex's locked KaTeX version.
import '../../../../node_modules/rehype-katex/node_modules/katex/dist/katex.min.css';
import { Suspense, lazy, memo, createContext, useContext, useMemo, useState, isValidElement, type ImgHTMLAttributes, type ReactNode } from 'react';
import type { Element } from 'hast';
import type { PluggableList } from 'unified';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { LocalFileLink, isLocalFileHref } from './LocalFileLink';
import remarkGfm from 'remark-gfm';
import { remarkLatexDelimiters } from './remark-latex-delimiters';
import { cn } from '../../lib/cn';
import { splitVideoUrls, splitVisualBlocks, visualSourceToSvg } from '../../lib/visuals';
import { splitArtifactBlocks } from '@shared/generated-artifacts';
import { HtmlVisual } from './HtmlVisual';
import { TemplateVisual } from './TemplateVisual';
import { MermaidDiagram } from './MermaidDiagram';
import { chartSourceToSvg } from '@shared/chart/draw';
import { ChartVisual } from './ChartVisual';
import { GeneratedArtifact } from './GeneratedArtifact';
import { Assembling } from './HtmlVisual';
import { VisualErrorBoundary } from './VisualErrorBoundary';
import { VisualExpandDialog } from './VisualExpandDialog';
import { ExpandIcon } from '../ui/icons';

// Interactive agent UI (A2UI) pulls in its own runtime; load it only when a reply has one.
const A2uiBlock = lazy(() => import('./a2ui/A2uiBlock').then((m) => ({ default: m.A2uiBlock })));

/** react-markdown drops `file:` links by default; keep them so they can open in the viewer. */
function keepFileUrls(url: string): string {
  return /^file:\/\//i.test(url) ? url : defaultUrlTransform(url);
}

/** Context to signal whether inline code is inside a `<pre>` code block. */
const InPreContext = createContext(false);

/** Context to track list nesting depth for indentation. */
const ListDepthContext = createContext(0);

/** Hoisted plugin arrays so react-markdown keeps one unified processor across renders. */
// Single-dollar math is handled by `remarkLatexDelimiters` with currency-safe Pandoc rules,
// while `remarkMath` handles `$$...$$` display/inline math.
const REMARK_PLUGINS: PluggableList = [remarkGfm, [remarkMath, { singleDollarTextMath: false }], remarkLatexDelimiters];
const REHYPE_PLUGINS = [rehypeKatex];

// Matches a reference-style link/footnote definition like `[id]: https://...`.
// Documents using reference definitions are parsed as a single block so
// definitions at the bottom always resolve links above them.
const REFERENCE_DEF_RE = /^ {0,3}\[[^\]]+\]:[ \t]/m;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const INDENTED_LINE_RE = /^[ \t]+/;
const LIST_OR_QUOTE_RE = /^(?:[-*+][ \t]|\d+[.)][ \t]|>)/;
const INCOMPLETE_FENCE_LINE_RE = /^ {0,3}(?:`{3,}[^`\n]*|~{3,}[^~\n]*|`{1,2}[ \t]*|~{1,2}[ \t]*)$/;
const INCOMPLETE_HEADING_LINE_RE = /^ {0,3}#{1,6}[ \t]*$/;
const INCOMPLETE_SETEXT_LINE_RE = /^ {0,3}(?:-+|=+)[ \t]*$/;
const INCOMPLETE_LINK_RE = /(!?)\[([^\]]*)\]\([^)\n]*$/;
const INCOMPLETE_CODEX_CITATION_RE = /:codex-file-citation(?:\[[^\]]*\])?\{[^}\n]*$/;
const CODEX_CITATION_RE = /:codex-file-citation(?:\[([^\]]*)\])?\{([^}\n]+)\}/g;
const CODEX_ATTR_RE = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/g;

function localCitationHref(filePath: string, line?: string): string | null {
  const suffix = line !== undefined && /^\d+$/.test(line) ? `#L${line}` : '';
  if (filePath.startsWith('/')) {
    return `file://${encodeURI(filePath).replace(/[()#]/g, (ch) => encodeURIComponent(ch))}${suffix}`;
  }
  if (/^file:\/\//i.test(filePath) || filePath.startsWith('~/')) {
    return `${filePath.replace(/[ ()#]/g, (ch) => encodeURIComponent(ch))}${suffix}`;
  }
  return null;
}

function replaceCodexCitationsInSegment(segment: string): string {
  return segment.replace(CODEX_CITATION_RE, (full, bracketLabel: string | undefined, rawAttrs: string) => {
    const attrs: Record<string, string> = {};
    for (const match of rawAttrs.matchAll(CODEX_ATTR_RE)) {
      const key = match[1]!;
      const value = match[2] ?? match[3] ?? match[4] ?? '';
      attrs[key] = value;
    }
    const filePath = attrs['path']?.trim();
    if (!filePath) return full;
    const line = attrs['line'] ?? attrs['start_line'];
    const baseName = filePath.replace(/\\/g, '/').split('/').pop() || filePath;
    const rawLabel = (attrs['label'] ?? bracketLabel ?? '').trim() || baseName;
    const display = line !== undefined && /^\d+$/.test(line) && !rawLabel.endsWith(`:${line}`)
      ? `${rawLabel}:${line}`
      : rawLabel;
    const href = localCitationHref(filePath, line);
    if (href === null) return `\`${display}\``;
    const escapedDisplay = display.replace(/[[\]]/g, '\\$&');
    return `[${escapedDisplay}](${href})`;
  });
}

const TABLE_DELIMITER_ROW_RE = /^ {0,3}\|(?::?-{1,}:?\|)+[ \t]*$/;

function countUnescapedPipes(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '|') count += 1;
  }
  return count;
}

/**
 * Repair GFM tables where a model emitted a literal `\n` between pipe-delimited
 * rows (e.g. `|---|---:|\n| Sep 2026 | $800.00 |`), which otherwise breaks table
 * parsing and collapses the entire table into a paragraph. Leaves fenced code
 * blocks and inline code spans untouched.
 */
export function normalizeTableNewlines(source: string): string {
  if (!source.includes('|\\n|')) return source;
  const lines = source.split('\n');
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      const ch = marker[0] as '`' | '~';
      if (fenceChar === null) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      }
      if (fenceChar === ch && marker.length >= fenceLen && line.trim() === marker) {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar !== null || !line.includes('|\\n|') || !line.trimStart().startsWith('|')) continue;
    // Split on literal `|\n|` only outside inline code spans and only when the
    // left side is a complete delimiter row or both sides look like multi-column rows.
    let result = '';
    let segmentStart = 0;
    let inCode = false;
    let codeTicks = 0;
    for (let j = 0; j < line.length; j += 1) {
      if (line[j] === '`') {
        let ticks = 1;
        while (j + ticks < line.length && line[j + ticks] === '`') ticks += 1;
        if (!inCode) {
          inCode = true;
          codeTicks = ticks;
        } else if (ticks === codeTicks) {
          inCode = false;
          codeTicks = 0;
        }
        j += ticks - 1;
        continue;
      }
      if (inCode) continue;
      if (line[j] === '|' && line[j + 1] === '\\' && line[j + 2] === 'n' && line[j + 3] === '|') {
        const left = line.slice(segmentStart, j + 1);
        const right = line.slice(j + 3);
        const isDelimiterLeft = TABLE_DELIMITER_ROW_RE.test(left);
        const looksLikeRowBoundary = isDelimiterLeft
          || (countUnescapedPipes(left) >= 3 && countUnescapedPipes(right) >= 3);
        if (looksLikeRowBoundary) {
          result += `${left}\n`;
          segmentStart = j + 3;
          j += 2;
        }
      }
    }
    if (segmentStart > 0) {
      lines[i] = result + line.slice(segmentStart);
    }
  }
  return lines.join('\n');
}

/**
 * Convert Codex inline file-citation directives (`:codex-file-citation{path="..." purpose="output"}`)
 * outside fenced and inline code into clickable Markdown file links so they open in Conductor's viewer
 * instead of rendering as raw directive syntax.
 */
export function normalizeCodexCitations(source: string): string {
  if (!source.includes(':codex-file-citation')) return source;
  const lines = source.split('\n');
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      const ch = marker[0] as '`' | '~';
      if (fenceChar === null) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      }
      if (fenceChar === ch && marker.length >= fenceLen && line.trim() === marker) {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar !== null || !line.includes(':codex-file-citation')) continue;
    // Skip inline code spans so literal examples in backticks stay untouched.
    const parts = line.split(/(`[^`]*`)/g);
    lines[i] = parts.map((part, idx) => (idx % 2 === 1 ? part : replaceCodexCitationsInSegment(part))).join('');
  }
  return lines.join('\n');
}

/**
 * Stabilizes incomplete trailing Markdown syntax while a reply is actively
 * streaming so block types and line wrapping don't oscillate up and down
 * (e.g., partial ATX headings, setext underlines turning the previous
 * paragraph into an H2, partial fence openers, or raw link URLs wrapping
 * and then collapsing when `)` arrives). Never called on finished text.
 */
export function stabilizeStreamingMarkdown(source: string): string {
  if (source === '') return source;
  const lines = source.split('\n');
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;
  for (let i = 0; i < lines.length - 1; i += 1) {
    const line = lines[i]!;
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch === null) continue;
    const marker = fenceMatch[1]!;
    const ch = marker[0] as '`' | '~';
    if (fenceChar === null) {
      fenceChar = ch;
      fenceLen = marker.length;
    } else if (fenceChar === ch && marker.length >= fenceLen && line.trim() === marker) {
      fenceChar = null;
      fenceLen = 0;
    }
  }
  if (fenceChar !== null) return source;

  const lastIndex = lines.length - 1;
  const lastLine = lines[lastIndex]!;
  const prevLine = lastIndex > 0 ? lines[lastIndex - 1]! : '';

  if (
    INCOMPLETE_FENCE_LINE_RE.test(lastLine)
    || INCOMPLETE_HEADING_LINE_RE.test(lastLine)
    || (prevLine.trim() !== '' && INCOMPLETE_SETEXT_LINE_RE.test(lastLine))
  ) {
    return lines.slice(0, lastIndex).join('\n');
  }

  const linkMatch = INCOMPLETE_LINK_RE.exec(lastLine);
  if (linkMatch !== null) {
    const beforeLink = lastLine.slice(0, linkMatch.index);
    const backticksBefore = (beforeLink.match(/`/g) ?? []).length;
    if (backticksBefore % 2 === 0) {
      const isImage = linkMatch[1] === '!';
      const label = linkMatch[2] ?? '';
      lines[lastIndex] = beforeLink + (isImage ? '' : label);
      return lines.join('\n');
    }
  }

  const citationMatch = INCOMPLETE_CODEX_CITATION_RE.exec(lastLine);
  if (citationMatch !== null) {
    const beforeCitation = lastLine.slice(0, citationMatch.index);
    const backticksBefore = (beforeCitation.match(/`/g) ?? []).length;
    if (backticksBefore % 2 === 0) {
      lines[lastIndex] = beforeCitation;
      return lines.join('\n');
    }
  }

  return source;
}

/**
 * Split markdown text into independent top-level blocks on blank lines outside
 * fenced code blocks. While streaming a long reply, memoizing each block lets
 * React skip re-parsing every completed paragraph, table, and code block above
 * the growing tail — cutting streaming markdown work from O(N^2) to O(N).
 */
export function splitMarkdownBlocks(source: string): string[] {
  if (!source.includes('\n\n') || REFERENCE_DEF_RE.test(source)) {
    return [source];
  }
  const lines = source.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      const ch = marker[0] as '`' | '~';
      if (fenceChar === null) {
        fenceChar = ch;
        fenceLen = marker.length;
      } else if (fenceChar === ch && marker.length >= fenceLen && line.trim() === marker) {
        fenceChar = null;
        fenceLen = 0;
      }
    }

    if (fenceChar === null && line.trim() === '') {
      // Peek ahead to the next non-blank line; keep loose lists, indented
      // list continuations, and blockquotes together in one block so ordered
      // numbering and list wrappers stay intact.
      let nextIdx = i + 1;
      while (nextIdx < lines.length && lines[nextIdx]!.trim() === '') nextIdx += 1;
      const nextLine = nextIdx < lines.length ? lines[nextIdx]! : '';
      const continuesCurrent = INDENTED_LINE_RE.test(nextLine)
        || (LIST_OR_QUOTE_RE.test(nextLine) && current.length > 0 && LIST_OR_QUOTE_RE.test(current[0]!));
      if (current.length > 0 && nextLine !== '' && !continuesCurrent) {
        blocks.push(current.join('\n'));
        current = [];
        i = nextIdx - 1;
        continue;
      }
    }
    current.push(line);
  }
  if (current.length > 0) blocks.push(current.join('\n'));
  return blocks.length > 0 ? blocks : [source];
}

const MarkdownBlock = memo(function MarkdownBlock({ text, embeddedImages }: { text: string; embeddedImages?: readonly string[] | undefined }): React.JSX.Element {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}
      skipHtml={true}
      urlTransform={embeddedImages !== undefined
        ? (url, key) => {
          const image = key === 'src' ? /^embedded-image-(\d+)$/.exec(url) : null;
          return image ? embeddedImages[Number(image[1])] ?? '' : keepFileUrls(url);
        }
        : keepFileUrls}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
});

function ExpandableMarkdownImage({ src, alt, className, ...props }: ImgHTMLAttributes<HTMLImageElement>): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const label = alt && alt.trim().length > 0 ? alt : 'Image';
  if (!src) {
    return (
      <img
        src={src}
        alt={alt}
        className={cn('mx-auto h-auto max-w-full rounded-lg border border-border', className)}
        {...props}
      />
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => { setExpanded(true); }}
        aria-label={`Expand ${label}`}
        title={`Click to expand ${label}`}
        className="group/visual relative mx-auto block max-w-full cursor-zoom-in rounded-lg focus-visible:outline-2 focus-visible:outline-ring"
      >
        <img
          src={src}
          alt={alt}
          className={cn('mx-auto block h-auto max-w-full rounded-lg border border-border', className)}
          {...props}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1 rounded-md border border-border/70 bg-surface-raised/90 px-1.5 py-1 text-3xs font-medium text-foreground opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-hover/visual:opacity-100 group-focus-visible/visual:opacity-100"
        >
          <ExpandIcon size={11} />
          Expand
        </span>
      </button>
      <VisualExpandDialog open={expanded} onClose={() => { setExpanded(false); }} title={label}>
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="mx-auto block max-h-[66vh] max-w-full rounded-md object-contain"
        />
      </VisualExpandDialog>
    </>
  );
}

const components: Components = {
  h1: ({ node: _node, children, className, ...props }) => (
    <h1 className={cn('text-base font-semibold text-foreground', className)} {...props}>
      {children}
    </h1>
  ),
  h2: ({ node: _node, children, className, ...props }) => (
    <h2 className={cn('text-base font-semibold text-foreground', className)} {...props}>
      {children}
    </h2>
  ),
  h3: ({ node: _node, children, className, ...props }) => (
    <h3 className={cn('text-sm font-semibold text-foreground', className)} {...props}>
      {children}
    </h3>
  ),
  h4: ({ node: _node, children, className, ...props }) => (
    <h4 className={cn('text-sm font-semibold text-foreground', className)} {...props}>
      {children}
    </h4>
  ),
  h5: ({ node: _node, children, className, ...props }) => (
    <h5 className={cn('text-sm font-semibold text-foreground', className)} {...props}>
      {children}
    </h5>
  ),
  h6: ({ node: _node, children, className, ...props }) => (
    <h6 className={cn('text-xs font-semibold text-muted-foreground', className)} {...props}>
      {children}
    </h6>
  ),
  p: ({ node: _node, children, className, ...props }) => (
    <p className={cn('whitespace-pre-wrap leading-relaxed', className)} {...props}>
      {children}
    </p>
  ),
  strong: ({ node: _node, children, className, ...props }) => (
    <strong className={cn('font-semibold text-foreground', className)} {...props}>
      {children}
    </strong>
  ),
  em: ({ node: _node, children, className, ...props }) => (
    <em className={cn('italic', className)} {...props}>
      {children}
    </em>
  ),
  del: ({ node: _node, children, className, ...props }) => (
    <del className={cn('line-through text-muted-foreground', className)} {...props}>
      {children}
    </del>
  ),
  hr: ({ node: _node, className, ...props }) => (
    <hr className={cn('my-2 border-t border-border', className)} {...props} />
  ),
  blockquote: ({ node: _node, children, className, ...props }) => (
    <blockquote
      className={cn(
        'flex flex-col gap-2 border-l-2 border-border pl-3 text-muted-foreground',
        className,
      )}
      {...props}
    >
      {children}
    </blockquote>
  ),
  ul: ({ node: _node, className, children, ...props }) => {
    const depth = useContext(ListDepthContext);
    const isTaskList = className?.includes('contains-task-list');
    return (
      <ListDepthContext.Provider value={depth + 1}>
        <ul
          className={cn(
            'flex flex-col gap-1',
            isTaskList
              ? depth === 0
                ? 'list-none pl-1'
                : 'list-none pl-5'
              : 'list-disc pl-5 marker:text-muted-foreground',
            className,
          )}
          {...props}
        >
          {children}
        </ul>
      </ListDepthContext.Provider>
    );
  },
  ol: ({ node: _node, className, children, ...props }) => {
    const depth = useContext(ListDepthContext);
    return (
      <ListDepthContext.Provider value={depth + 1}>
        <ol
          className={cn(
            'flex flex-col gap-1 pl-5 list-decimal marker:text-muted-foreground',
            className,
          )}
          {...props}
        >
          {children}
        </ol>
      </ListDepthContext.Provider>
    );
  },
  li: ({ node: _node, className, children, ...props }) => {
    const isTaskItem = className?.includes('task-list-item');
    return (
      <li
        className={cn('leading-relaxed', isTaskItem && 'list-none', className)}
        {...props}
      >
        {children}
      </li>
    );
  },
  input: ({ node: _node, type, checked, disabled, className, ...props }) => {
    if (type === 'checkbox') {
      return (
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled ?? true}
          readOnly
          className={cn(
            'mr-2 size-3.5 shrink-0 cursor-default rounded border border-border accent-primary align-middle pointer-events-none',
            className,
          )}
          {...props}
        />
      );
    }
    return <input type={type} checked={checked} disabled={disabled} className={className} {...props} />;
  },
  // Links are kept completely inert so renderer navigation remains locked to the app.
  // Only http(s) links are clickable; the main process opens them in the
  // system browser (window-open handler), never inside the app window.
  a: ({ node: _node, href, title, children, className, ...props }) => {
    const linkClass = cn('text-primary underline decoration-primary/40 underline-offset-2 break-words', className);
    if (href !== undefined && /^https?:\/\//i.test(href)) {
      return <a href={href} target="_blank" rel="noopener noreferrer" className={cn(linkClass, 'cursor-pointer hover:decoration-primary')} title={href || title} {...props}>{children}</a>;
    }
    // A file on this Mac opens in the in-app viewer (never by navigation).
    if (isLocalFileHref(href)) return <LocalFileLink href={href} className={cn(linkClass, 'text-left')}>{children}</LocalFileLink>;
    return <span className={linkClass} title={href || title} {...props}>{children}</span>;
  },
  pre: ({ node, children, className, ...props }) => {
    let lang = '';
    if (node && 'children' in node && Array.isArray(node.children)) {
      const codeChild = node.children.find(
        (c): c is Element => c.type === 'element' && c.tagName === 'code',
      );
      if (codeChild?.properties?.className) {
        const classNames = Array.isArray(codeChild.properties.className)
          ? codeChild.properties.className
          : [codeChild.properties.className];
        const langClass = classNames.find(
          (cls): cls is string => typeof cls === 'string' && cls.startsWith('language-'),
        );
        if (langClass) {
          lang = langClass.replace(/^language-/, '');
        }
      }
    }
    if (!lang && isValidElement(children)) {
      const childProps = children.props as { className?: string };
      const match = /language-(\S+)/.exec(childProps?.className ?? '');
      if (match) {
        lang = match[1]!;
      }
    }

    return (
      <div className="my-1 overflow-hidden rounded-xl border border-border bg-code">
        {lang ? (
          <div className="border-b border-border px-3 py-1 font-mono text-3xs text-muted-foreground">
            {lang}
          </div>
        ) : null}
        <InPreContext.Provider value={true}>
          <pre
            className={cn('overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed', className)}
            {...props}
          >
            {children}
          </pre>
        </InPreContext.Provider>
      </div>
    );
  },
  code: ({ node: _node, children, className, ...props }) => {
    const inPre = useContext(InPreContext);
    if (inPre) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className={cn(
          'rounded-md border border-border bg-code px-1 py-px font-mono text-[0.85em]',
          className,
        )}
        {...props}
      >
        {children}
      </code>
    );
  },
  table: ({ node: _node, children, className, ...props }) => (
    <div className="group/table relative my-1 max-w-full overflow-x-auto">
      <div className="absolute top-0 right-0 flex justify-end rounded-md border border-border bg-popover px-2 py-1 text-xs text-muted-foreground opacity-0 transition-opacity group-hover/table:opacity-100 focus-within:opacity-100"><select aria-label="Copy table" value="" onChange={e=>{
        const table=e.currentTarget.parentElement?.nextElementSibling as HTMLTableElement;
        const rows=Array.from(table.rows,r=>Array.from(r.cells,c=>c.innerText));
        const format=e.target.value;
        const result=format==='HTML'?table.outerHTML:format==='CSV'?rows.map(row=>row.map(cell=>'"'+cell.replaceAll('"','""')+'"').join(',')).join('\n'):format==='Markdown'?rows.flatMap((row,i)=>['| '+row.map(c=>c.replaceAll('|','\\|')).join(' | ')+' |',...(i===0?['| '+'--- | '.repeat(row.length)]:[])]).join('\n'):table.innerText;
        void navigator.clipboard.writeText(result);
      }}><option disabled value="">Copy table</option>{['CSV','Markdown','HTML','Text'].map(f=><option key={f}>{f}</option>)}</select></div>
      <table className={cn('w-full border-collapse text-left text-sm', className)} {...props}>
        {children}
      </table>
    </div>
  ),
  thead: ({ node: _node, children, className, ...props }) => (
    <thead
      className={cn('border-b border-border font-medium text-foreground', className)}
      {...props}
    >
      {children}
    </thead>
  ),
  tbody: ({ node: _node, children, className, ...props }) => (
    <tbody className={cn('divide-y divide-border', className)} {...props}>
      {children}
    </tbody>
  ),
  tr: ({ node: _node, children, className, ...props }) => (
    <tr className={cn('transition-colors hover:bg-muted/20', className)} {...props}>
      {children}
    </tr>
  ),
  th: ({ node: _node, children, className, ...props }) => (
    <th className={cn('px-2 py-2 text-left font-semibold text-foreground first:pl-1 last:pr-1', className)} {...props}>
      {children}
    </th>
  ),
  td: ({ node: _node, children, className, ...props }) => (
    <td className={cn('px-2 py-2 text-foreground align-top first:pl-1 last:pr-1', className)} {...props}>
      {children}
    </td>
  ),
  img: ({ node: _node, src, alt, className, ...props }) => (
    <ExpandableMarkdownImage src={src} alt={alt} className={className} {...props} />
  ),
};

export interface MarkdownProps {
  /** The Markdown source text. Supports assistant replies or attachment previews. */
  text?: string;
  embeddedImages?: readonly string[] | undefined;
  /** Children prop alternative to `text`. */
  children?: ReactNode;
  /** Optional class names applied to the outer container. */
  className?: string;
  /** True while this text is still streaming in; finished text treats an
   *  unclosed artifact block as complete so its file still gets generated. */
  live?: boolean;
}

/**
 * Renders GitHub Flavored Markdown (GFM) using react-markdown and remark-gfm.
 * Raw HTML is disallowed, and links are rendered inert as text spans so that
 * renderer navigation remains locked to the app. Tables support horizontal
 * scrolling when wide. Usable for streaming assistant replies and attachment previews.
 */
function MarkdownView({ text, children, className, live = false, embeddedImages }: MarkdownProps): React.JSX.Element {
  const rawContent = typeof text === 'string' ? text : typeof children === 'string' ? children : '';
  const { artifactSegments, replyVisuals } = useMemo(() => {
    const stabilized = live ? stabilizeStreamingMarkdown(rawContent) : rawContent;
    const content = normalizeTableNewlines(normalizeCodexCitations(stabilized));
    const segments = splitArtifactBlocks(content);
    const hasArtifacts = segments.some((segment) => segment.type === 'artifact');
    const visuals = hasArtifacts
      ? segments.flatMap((segment) => segment.type === 'markdown' ? splitVisualBlocks(segment.text) : [])
        .map((s) => s.type === 'html' && s.complete && s.code.includes('<svg')
          ? s.code.trim()
          : s.type === 'visual' && s.complete
            ? visualSourceToSvg(s.code) ?? undefined
            : s.type === 'chart' && s.complete ? chartSourceToSvg(s.code) ?? undefined : undefined)
        .filter((svg): svg is string => svg !== undefined)
      : [];
    return { artifactSegments: segments, replyVisuals: visuals };
  }, [rawContent, live]);
  const specHasVisual = (spec: (typeof artifactSegments)[number]): boolean =>
    spec.type === 'artifact' && spec.spec !== null
    && ((spec.spec.slides ?? []).some((s) => s.svg !== undefined) || /```(?:svg|html|visual|diagram|mermaid|chart)/i.test(spec.spec.content ?? ''));
  const attachVisuals = (segment: (typeof artifactSegments)[number]): typeof segment => {
    if (segment.type !== 'artifact' || segment.spec === null || replyVisuals.length === 0 || specHasVisual(segment)) return segment;
    const spec = segment.spec;
    if (spec.kind === 'presentation' || spec.kind === 'video') {
      let next = 0;
      const slides = (spec.slides ?? []).map((slide) => {
        if (slide.svg !== undefined || next >= replyVisuals.length) return slide;
        const svg = replyVisuals[next]!;
        next += 1;
        return { ...slide, svg };
      });
      return { ...segment, spec: { ...spec, slides } };
    }
    // Only laid-out documents embed diagrams; text files and archives stay as written.
    if (spec.kind !== 'pdf' && spec.kind !== 'document') return segment;
    return { ...segment, spec: { ...spec, content: `${spec.content ?? ''}\n${replyVisuals.map((svg) => `\`\`\`svg\n${svg}\n\`\`\``).join('\n')}` } };
  };

  return (
    <div className={cn('flex flex-col gap-3 text-sm leading-relaxed break-words text-foreground', className)}>
      {artifactSegments.map((segment, index) => {
        if (segment.type === 'artifact') {
          const attached = attachVisuals(segment);
          return (
            <VisualErrorBoundary key={index} label="file" source={JSON.stringify(segment.spec ?? null, null, 2)}>
              <GeneratedArtifact spec={attached.type === 'artifact' ? attached.spec : null} complete={segment.complete || !live} />
            </VisualErrorBoundary>
          );
        }
        return splitVisualBlocks(segment.text).map((visual, visualIndex) => visual.type === 'visual'
          ? <VisualErrorBoundary key={`${index}:${visualIndex}`} label="visual" source={visual.code}><TemplateVisual code={visual.code} complete={visual.complete || !live} /></VisualErrorBoundary>
          : visual.type === 'html'
            ? <VisualErrorBoundary key={`${index}:${visualIndex}`} label="visual" source={visual.code}><HtmlVisual code={visual.code} complete={visual.complete || !live} /></VisualErrorBoundary>
          : visual.type === 'chart'
            ? <VisualErrorBoundary key={`${index}:${visualIndex}`} label="chart" source={visual.code}><ChartVisual code={visual.code} complete={visual.complete || !live} /></VisualErrorBoundary>
          : visual.type === 'a2ui'
            ? (
              <VisualErrorBoundary key={`${index}:${visualIndex}`} label="interactive form" source={visual.code}>
                <Suspense fallback={<Assembling />}>
                  <A2uiBlock code={visual.code} complete={visual.complete || !live} />
                </Suspense>
              </VisualErrorBoundary>
            )
          : visual.type === 'mermaid'
            ? <VisualErrorBoundary key={`${index}:${visualIndex}`} label="diagram" source={visual.code}><MermaidDiagram code={visual.code} complete={visual.complete || !live} /></VisualErrorBoundary>
            : splitVideoUrls(visual.text).map((part, partIndex) => part.type === 'video'
              ? (
                <figure key={`${index}:${visualIndex}:${partIndex}`} className="my-1 bg-transparent" aria-label="Video result">
                  <video controls preload="metadata" src={part.url} className="aspect-video w-full rounded-lg border border-border bg-black" />
                </figure>
              )
              : splitMarkdownBlocks(part.text).map((block, blockIndex) => (
                <MarkdownBlock key={`${index}:${visualIndex}:${partIndex}:${blockIndex}`} text={block} embeddedImages={embeddedImages} />
              ))));
      })}
    </div>
  );
}

/** Parsing is the costly part of a chat render, so a reply is only re-parsed when its text changes. */
export const Markdown = memo(MarkdownView);
