import { memo, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import { tokenizeMarkdown, type MarkdownSegment, type MarkdownStyle } from './markdown-highlight';

// Live Markdown styling for a composer textarea. The textarea keeps doing all
// the editing (caret, selection, IME, paste, key handlers, autosize); its own
// text is made transparent and this layer, positioned exactly over it with
// the same font metrics, padding, wrapping and scroll offset, draws the same
// characters styled. Styles never change glyph advance widths, so the layer
// and the caret stay aligned: weight is a text stroke, italic is a skew per
// word, code is a tint, never a different font or size.

const STYLE_CLASS: Record<Exclude<MarkdownStyle, 'syntax' | 'italic'>, string> = {
  heading: 'text-foreground [-webkit-text-stroke:0.045em_currentColor]',
  bold: '[-webkit-text-stroke:0.035em_currentColor]',
  strike: 'line-through decoration-muted-foreground/70',
  code: 'rounded-[3px] bg-foreground/[0.07]',
  fence: 'bg-foreground/[0.05]',
  quote: 'text-muted-foreground',
  list: 'text-primary',
  link: 'text-primary underline decoration-primary/40 underline-offset-2',
  url: '',
};

/** Applied to the textarea while the layer draws its text. */
export const LIVE_MARKDOWN_TEXTAREA_STYLE: CSSProperties = { color: 'transparent', caretColor: 'var(--color-foreground)' };

const COPIED = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'fontFeatureSettings', 'fontVariationSettings',
  'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textIndent', 'textTransform', 'textRendering',
  'whiteSpace', 'overflowWrap', 'wordBreak', 'direction',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
] as const;

function classFor(styles: readonly MarkdownStyle[]): string {
  return cn(
    ...styles.map((s) => (s === 'syntax' || s === 'italic' ? '' : STYLE_CLASS[s])),
    // Markers are muted last so they win over the style they introduce.
    styles.includes('syntax') && 'text-muted-foreground/55 [-webkit-text-stroke:0]',
  );
}

function Segment({ segment }: { segment: MarkdownSegment }): React.JSX.Element {
  const className = classFor(segment.styles);
  if (!segment.styles.includes('italic') || segment.styles.includes('syntax')) {
    return className === '' ? <>{segment.text}</> : <span className={className}>{segment.text}</span>;
  }
  // Skew each word on its own so wrapping between words stays the textarea's.
  return (
    <span className={className}>
      {segment.text.split(/(\s+)/).map((part, i) => (part === '' || /^\s+$/.test(part)
        ? part
        : <span key={i} className="inline-block [transform:skewX(-9deg)]">{part}</span>))}
    </span>
  );
}

export const LiveMarkdownLayer = memo(function LiveMarkdownLayer({ text, textarea }: {
  text: string;
  textarea: RefObject<HTMLTextAreaElement | null>;
}): React.JSX.Element {
  const layer = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => tokenizeMarkdown(text), [text]);
  const sync = useRef<() => void>(() => undefined);
  sync.current = () => {
    const area = textarea.current;
    const el = layer.current;
    if (area === null || el === null) return;
    const computed = getComputedStyle(area);
    for (const key of COPIED) el.style[key] = computed[key];
    el.style.left = `${area.offsetLeft + area.clientLeft}px`;
    el.style.top = `${area.offsetTop + area.clientTop}px`;
    el.style.width = `${area.clientWidth}px`;
    el.style.height = `${area.clientHeight}px`;
    el.scrollTop = area.scrollTop;
    el.scrollLeft = area.scrollLeft;
  };
  // Every render: the text, height or wrapping may have changed.
  useLayoutEffect(() => { sync.current(); });
  useEffect(() => {
    const area = textarea.current;
    if (area === null) return undefined;
    const update = (): void => { sync.current(); };
    area.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(area);
    if (area.offsetParent instanceof Element) observer?.observe(area.offsetParent);
    return () => { area.removeEventListener('scroll', update); observer?.disconnect(); };
  }, [textarea]);
  return (
    <div ref={layer} aria-hidden="true" data-testid="live-markdown-layer"
      className="pointer-events-none absolute box-border overflow-hidden text-foreground select-none">
      {lines.map((line, index) => (
        <span key={index}>
          {line.map((segment, i) => <Segment key={i} segment={segment} />)}
          {index < lines.length - 1 ? '\n' : null}
        </span>
      ))}
      {/* A trailing newline only gets a line box with something after it. */}
      {text.endsWith('\n') ? '\u200b' : null}
    </div>
  );
});
