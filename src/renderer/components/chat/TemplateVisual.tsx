import { useEffect, useMemo, useRef, useState } from 'react';
import { buildVisualSrcDoc } from '@shared/visual-html';
import { parseVisualSpec, renderVisualTemplate } from '@shared/visual';
import { downloadBlob, downloadSvgAsPng } from '../../lib/visual-download';
import { useThemeStore, useVisualTemplatesStore } from '../../stores';
import { AlertTriangleIcon, ChartIcon, DownloadIcon, ExpandIcon, ListIcon } from '../ui/icons';
import { Assembling } from './HtmlVisual';
import { ExpandableVisualSurface, VisualExpandDialog, visualCaptionButtonClass } from './VisualExpandDialog';

// A ```visual JSON block: strictly validated with Zod against Conductor's
// preconfigured templates (built-in layouts or custom templates from Settings)
// and rendered deterministically without model-generated HTML/CSS.

function CustomHtmlFrame({ html, dark }: { html: string; dark: boolean }): React.JSX.Element {
  const srcDoc = useMemo(() => buildVisualSrcDoc(html, dark), [html, dark]);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [contentHeight, setContentHeight] = useState<number>(280);
  const observerRef = useRef<ResizeObserver | null>(null);
  useEffect(() => () => { observerRef.current?.disconnect(); }, []);

  const measure = (): void => {
    const doc = frameRef.current?.contentDocument;
    if (doc === null || doc === undefined) return;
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
      title="Template visual"
      ref={frameRef}
      sandbox="allow-same-origin"
      srcDoc={srcDoc}
      onLoad={onFrameLoad}
      scrolling="no"
      className="block w-full border-0 bg-transparent"
      style={{ height: contentHeight, background: 'transparent' }}
    />
  );
}

export function TemplateVisual({ code, complete }: { code: string; complete: boolean }): React.JSX.Element {
  const dark = useThemeStore((s) => s.appearance) === 'dark';
  const templates = useVisualTemplatesStore((s) => s.templates);
  const loaded = useVisualTemplatesStore((s) => s.loaded);
  const load = useVisualTemplatesStore((s) => s.load);
  const [showJson, setShowJson] = useState(false);
  const [pngFailed, setPngFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const parsed = useMemo(() => (complete ? parseVisualSpec(code, templates) : null), [code, complete, templates]);
  const rendered = useMemo(() => (parsed?.ok === true ? renderVisualTemplate(parsed.value, dark) : null), [parsed, dark]);

  if (parsed === null) {
    return (
      <figure className="my-1 bg-transparent" aria-label="Visual">
        <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
          <ChartIcon size={12} className="text-primary" />
          <span className="min-w-0 flex-1">Visual · assembling</span>
        </figcaption>
        <Assembling />
      </figure>
    );
  }

  if (!parsed.ok || rendered === null) {
    return (
      <figure className="my-1 rounded-xl border border-border bg-card/40 p-3" aria-label="Invalid visual">
        <figcaption className="flex items-center gap-1.5 text-2xs font-medium text-destructive-foreground">
          <AlertTriangleIcon size={12} />
          <span>{parsed.ok ? 'Could not render visual.' : parsed.error}</span>
        </figcaption>
        <pre className="mt-2 overflow-x-auto rounded-lg border border-border bg-code px-3 py-2 font-mono text-xs leading-relaxed text-foreground">
          {code.trim()}
        </pre>
      </figure>
    );
  }

  const label = parsed.value.template.name;

  const downloadSvg = (): void => {
    if (rendered.format === 'svg') {
      downloadBlob(`${parsed.value.template.id}.svg`, new Blob([rendered.content], { type: 'image/svg+xml' }));
    }
  };

  const downloadPng = (): void => {
    if (rendered.format !== 'svg') return;
    void downloadSvgAsPng(`${parsed.value.template.id}.png`, rendered.content, rendered.width, rendered.height)
      .then((ok) => { if (!ok) setPngFailed(true); });
  };

  const exportButtons = rendered.format === 'svg' ? (
    <>
      <button type="button" onClick={downloadSvg} className={visualCaptionButtonClass} title="Download as SVG" aria-label="Download visual as SVG">
        <DownloadIcon size={11} /> SVG
      </button>
      <button
        type="button"
        onClick={downloadPng}
        className={visualCaptionButtonClass}
        title={pngFailed ? 'PNG failed — use SVG' : 'Download as PNG'}
        aria-label="Download visual as PNG"
      >
        <DownloadIcon size={11} /> PNG
      </button>
    </>
  ) : null;

  return (
    <figure className="my-1 bg-transparent" aria-label={label}>
      <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
        <ChartIcon size={12} className="text-primary" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <button
          type="button"
          onClick={() => { setShowJson((v) => !v); }}
          className={visualCaptionButtonClass}
          aria-pressed={showJson}
          title={showJson ? 'Show visual' : 'Inspect JSON'}
        >
          <ListIcon size={11} /> {showJson ? 'Visual' : 'JSON'}
        </button>
        <button
          type="button"
          onClick={() => { setExpanded(true); }}
          className={visualCaptionButtonClass}
          title={`Expand ${label}`}
          aria-label={`Expand ${label}`}
        >
          <ExpandIcon size={11} /> Expand
        </button>
        {exportButtons}
      </figcaption>
      {showJson ? (
        <pre className="overflow-x-auto rounded-xl border border-border bg-code px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground">
          {code.trim()}
        </pre>
      ) : rendered.format === 'svg' ? (
        <ExpandableVisualSurface label={label} onExpand={() => { setExpanded(true); }}>
          <div
            role="img"
            aria-label={label}
            className="overflow-x-auto bg-transparent py-1 [&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-w-full"
            dangerouslySetInnerHTML={{ __html: rendered.content }}
          />
        </ExpandableVisualSurface>
      ) : (
        <ExpandableVisualSurface label={label} overlay onExpand={() => { setExpanded(true); }}>
          <CustomHtmlFrame html={rendered.content} dark={dark} />
        </ExpandableVisualSurface>
      )}
      <VisualExpandDialog
        open={expanded}
        onClose={() => { setExpanded(false); }}
        title={label}
        actions={exportButtons}
      >
        {rendered.format === 'svg' ? (
          <div
            role="img"
            aria-label={`Expanded ${label}`}
            className="mx-auto w-full [&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-h-[66vh] [&>svg]:w-full [&>svg]:!max-w-none"
            dangerouslySetInnerHTML={{ __html: rendered.content }}
          />
        ) : (
          <div className="mx-auto w-full">
            <CustomHtmlFrame html={rendered.content} dark={dark} />
          </div>
        )}
      </VisualExpandDialog>
    </figure>
  );
}
