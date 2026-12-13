import { useEffect, useMemo, useRef, useState } from 'react';
import { buildVisualSrcDoc, sanitizeVisualHtml, visualAspectRatio } from '../../lib/visuals';
import { responsiveSvg, svgViewport } from '@shared/svg-size';
import { downloadBlob, downloadSvgAsPng } from '../../lib/visual-download';
import { useThemeStore } from '../../stores';
import { ChartIcon, DownloadIcon, ExpandIcon } from '../ui/icons';
import { ExpandableVisualSurface, VisualExpandDialog, visualCaptionButtonClass } from './VisualExpandDialog';

// Downloads hand the visual back as a file. SVG keeps the vector original
// (a pure-HTML fragment is wrapped in a foreignObject SVG); PNG rasterizes
// the first SVG at 2x. PNG needs an SVG in the fragment — HTML-only visuals
// offer SVG only.
function standaloneSvg(code: string, dark: boolean): { svg: string; width: number; height: number } | null {
  const doc = new DOMParser().parseFromString(responsiveSvg(sanitizeVisualHtml(code)), 'text/html');
  const styles = [...doc.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
  const svgEl = doc.querySelector('svg');
  const foreground = dark ? '#e6ede3' : '#1d2822';
  if (svgEl !== null) {
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const { width, height } = svgViewport(clone.outerHTML) ?? { width: 640, height: 400 };
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = styles;
    if (!clone.hasAttribute('font-family')) clone.setAttribute('font-family', 'system-ui, sans-serif');
    clone.insertBefore(style, clone.firstChild);
    if (!clone.hasAttribute('color') && !clone.style.color) clone.style.color = foreground;
    return { svg: new XMLSerializer().serializeToString(clone), width, height };
  }
  const body = doc.body.innerHTML;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"><style>div { font-family: -apple-system, 'Segoe UI', system-ui, sans-serif; color: ${foreground}; } ${styles}</style><foreignObject width="800" height="500"><div xmlns="http://www.w3.org/1999/xhtml">${body}</div></foreignObject></svg>`;
  return { svg, width: 800, height: 500 };
}

// A model-supplied diagram/chart, rendered live in the chat. The fragment
// is placed in a sandboxed frame with no script permission and an opaque
// origin: it can paint HTML/SVG/CSS but can never run code, reach the app,
// the preload bridge, or the network. Assembly is animated on our side —
// pieces fade/rise in sequence, bars grow — when the frame first mounts.

export function Assembling(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2 px-3 py-3" role="status" aria-label="Assembling visual">
      {[72, 48, 88, 60].map((width, i) => (
        <div
          key={width}
          className="animate-pop-in h-3 rounded-sm bg-accent"
          style={{ width: `${width}%`, animationDelay: `${i * 110}ms` }}
        />
      ))}
      <p className="text-2xs text-muted-foreground">Assembling visual…</p>
    </div>
  );
}

function VisualIframe({
  srcDoc,
  ratio,
  title,
}: {
  srcDoc: string;
  ratio: number | null;
  title: string;
}): React.JSX.Element {
  // The frame has no script permission; allow-same-origin only lets *this*
  // component read its laid-out height so the whole graphic shows with no
  // inner scrollbar. Re-measured whenever the content or width changes.
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  useEffect(() => () => { observerRef.current?.disconnect(); }, []);
  const measure = (): void => {
    const doc = frameRef.current?.contentDocument;
    if (doc === null || doc === undefined) return;
    // Measure the content box, not the document: documentElement.scrollHeight
    // can never be smaller than the frame itself, so it would never shrink.
    const root = doc.querySelector('.cv-root');
    if (root === null) return;
    const height = Math.ceil(root.getBoundingClientRect().bottom + (doc.defaultView?.scrollY ?? 0));
    if (height > 0) setContentHeight(height);
  };
  const onFrameLoad = (): void => {
    measure();
    const doc = frameRef.current?.contentDocument;
    observerRef.current?.disconnect();
    if (doc?.body !== undefined && typeof ResizeObserver !== 'undefined') {
      observerRef.current = new ResizeObserver(measure);
      observerRef.current.observe(doc.body);
      const root = doc.querySelector('.cv-root');
      if (root !== null) observerRef.current.observe(root);
    }
  };

  return (
    <iframe
      title={title}
      ref={frameRef}
      sandbox="allow-same-origin"
      srcDoc={srcDoc}
      onLoad={onFrameLoad}
      scrolling="no"
      className="block w-full border-0 bg-transparent"
      style={contentHeight !== null
        ? { height: contentHeight, background: 'transparent' }
        : ratio !== null ? { aspectRatio: String(ratio), background: 'transparent' } : { height: 320, background: 'transparent' }}
    />
  );
}

export function HtmlVisual({ code, complete }: { code: string; complete: boolean }): React.JSX.Element {
  const dark = useThemeStore((s) => s.appearance) === 'dark';
  const srcDoc = useMemo(() => buildVisualSrcDoc(code, dark), [code, dark]);
  const ratio = visualAspectRatio(code);
  const [pngFailed, setPngFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const hasSvg = /<svg[\s>]/i.test(code);

  const downloadSvg = (): void => {
    const standalone = standaloneSvg(code, dark);
    if (standalone !== null) downloadBlob('visual.svg', new Blob([standalone.svg], { type: 'image/svg+xml' }));
  };
  const downloadPng = (): void => {
    const standalone = standaloneSvg(code, dark);
    if (standalone === null) return;
    void downloadSvgAsPng('visual.png', standalone.svg, standalone.width, standalone.height)
      .then((ok) => { setPngFailed(!ok); });
  };

  const exportButtons = (
    <>
      <button type="button" onClick={downloadSvg} className={visualCaptionButtonClass} title="Download as SVG" aria-label="Download visual as SVG">
        <DownloadIcon size={11} /> SVG
      </button>
      {hasSvg ? (
        <button type="button" onClick={downloadPng} className={visualCaptionButtonClass} title={pngFailed ? 'PNG failed — use SVG' : 'Download as PNG'} aria-label="Download visual as PNG">
          <DownloadIcon size={11} /> PNG
        </button>
      ) : null}
    </>
  );

  return (
    <figure className="my-1 bg-transparent" aria-label="Diagram">
      <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
        <ChartIcon size={12} className="text-primary" />
        <span className="min-w-0 flex-1">{complete ? 'Visual' : 'Visual · assembling'}</span>
        {complete ? (
          <>
            <button type="button" onClick={() => { setExpanded(true); }} className={visualCaptionButtonClass} title="Expand visual" aria-label="Expand visual">
              <ExpandIcon size={11} /> Expand
            </button>
            {exportButtons}
          </>
        ) : null}
      </figcaption>
      {complete ? (
        <>
          <ExpandableVisualSurface label="Visual" overlay onExpand={() => { setExpanded(true); }}>
            <VisualIframe srcDoc={srcDoc} ratio={ratio} title="Visual produced by the agent" />
          </ExpandableVisualSurface>
          <VisualExpandDialog
            open={expanded}
            onClose={() => { setExpanded(false); }}
            title="Visual"
            actions={exportButtons}
          >
            <div className="mx-auto w-full">
              <VisualIframe srcDoc={srcDoc} ratio={ratio} title="Expanded visual produced by the agent" />
            </div>
          </VisualExpandDialog>
        </>
      ) : (
        <Assembling />
      )}
    </figure>
  );
}
