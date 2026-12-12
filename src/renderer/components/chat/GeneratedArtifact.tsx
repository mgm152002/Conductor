import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useArtifactPanel } from '../../hooks/useArtifactPanel';
import { createPortal } from 'react-dom';
import {
  artifactFileName, artifactLabel, normalizeSpec, type ArtifactImageData, type GeneratedArtifactSpec,
} from '@shared/generated-artifacts';
import { ChevronRightIcon, DatabaseIcon, DownloadIcon, FileTextIcon, ImageIcon, LayersIcon, PlayIcon, Spinner, XIcon } from '../ui/icons';
import { DownloadButton, FileViewer, base64ToBlob, downloadUrl as download, formatBytes } from './FileViewer';
import { cn } from '../../lib/cn';
import { prepareSpec } from '../../lib/artifact-visuals';
import { renderMermaid } from './MermaidDiagram';
import { useVisualTemplatesStore } from '../../stores';
import { buildVisualSrcDoc, normalizeSvgForImage } from '../../lib/visuals';
import { contentBounds } from '@shared/content-bounds';
import { stripInline } from '@shared/artifact-text';

/** Match the 10 × 7.5 inch deck, including its exported raster and text order.
 * Dense slides remain readable by scrolling instead of clipping the bottom. */
function SlidesPreview({ spec, images }: { spec: GeneratedArtifactSpec; images: Record<string, ArtifactImageData> }): React.JSX.Element {
  const slides = spec.slides ?? [];
  const [index, setIndex] = useState(0);
  const slide = slides[index];
  if (!slide) return <p className="text-sm text-muted-foreground">This deck has no slides.</p>;
  const image = slide.imageId ? images[slide.imageId] : undefined;
  const control = 'cursor-pointer rounded-md px-2 py-1.5 hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-40';
  return (
    <div className="flex min-w-0 flex-col gap-3 [container-type:inline-size]">
      <div key={index} className="flex aspect-[4/3] w-full flex-col gap-[1.5cqw] overflow-auto rounded-lg border border-border bg-white px-[5%] py-[3%] text-[max(13px,2.1cqw)] leading-snug wrap-anywhere text-zinc-900 shadow-sm">
        <h3 className="min-h-[13cqw] shrink-0 text-[max(18px,4.45cqw)] leading-tight font-bold">{stripInline(slide.title)}</h3>
        {slide.body ? <p className="shrink-0 whitespace-pre-wrap">{stripInline(slide.body)}</p> : null}
        {slide.bullets.length > 0 ? (
          <ul className="flex shrink-0 list-disc flex-col gap-[0.6cqw] pl-[1.3em]">
            {slide.bullets.map((bullet, i) => <li key={i}>{stripInline(bullet)}</li>)}
          </ul>
        ) : null}
        {image ? (
          <img src={`data:image/png;base64,${image.dataBase64}`} alt={`Diagram on slide ${index + 1}`}
            className={cn('mt-auto w-full shrink-0 object-contain', slide.body || slide.bullets.length ? 'h-[31cqw]' : 'h-[52cqw]')} />
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground">
        <button type="button" disabled={index === 0} onClick={() => { setIndex(index - 1); }} className={control}>Previous</button>
        <output className="tabular-nums">Slide {index + 1} of {slides.length}</output>
        <button type="button" disabled={index === slides.length - 1} onClick={() => { setIndex(index + 1); }} className={control}>Next</button>
      </div>
    </div>
  );
}

// A deliverable Conductor generated from an agent's artifact spec. In the
// conversation it is one compact card (what it is, its state, Download);
// clicking the card opens the artifact panel at the right of the window with
// the preview. A video shows its render canvas under the card while it
// records, then plays in the panel.

export { formatBytes };

export function artifactIcon(fileName: string): typeof FileTextIcon {
  if (/\.(mp4|webm|mov|mp3|wav)$/i.test(fileName)) return PlayIcon;
  if (/\.(zip|pptx?)$/i.test(fileName)) return LayersIcon;
  if (/\.(csv|tsv|json|xml|ya?ml|sql|xlsx?)$/i.test(fileName)) return DatabaseIcon;
  if (/\.(svg|png|jpe?g|gif|webp|bmp|avif|heic|tiff?)$/i.test(fileName)) return ImageIcon;
  return FileTextIcon;
}

/**
 * The artifact card shown in a conversation. The card itself opens the
 * artifact; `action` is the trailing control (usually Download).
 */
export function ArtifactCard({ icon, title, meta, onOpen, open = false, busy = false, progress, error = false, action, label }: {
  icon: ReactNode;
  title: string;
  /** One line under the title: kind, size or state. */
  meta: ReactNode;
  /** Omit while there is nothing to open yet. */
  onOpen?: (() => void) | undefined;
  open?: boolean;
  busy?: boolean;
  /** 0–1 while generating; draws a progress line on the card's lower edge. */
  progress?: number | undefined;
  error?: boolean;
  action?: ReactNode;
  label: string;
}): React.JSX.Element {
  return (
    <div className={cn(
      'relative flex w-full min-w-0 max-w-md items-stretch overflow-hidden rounded-xl border bg-card transition-[border-color,box-shadow]',
      open ? 'border-primary/50 ring-1 ring-primary/10' : error ? 'border-destructive/30' : 'border-border hover:border-border-strong hover:shadow-lift',
    )}>
      <button
        type="button"
        onClick={onOpen}
        disabled={onOpen === undefined || busy}
        aria-busy={busy}
        aria-expanded={onOpen !== undefined ? open : undefined}
        aria-label={label}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2.5 pr-2 pl-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
      >
        <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-lg', error ? 'bg-destructive/10 text-destructive-foreground' : 'bg-primary/12 text-primary')}>
          {busy ? <Spinner size={16} /> : icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[13px] font-medium text-foreground" title={title}>{title}</span>
          <span className={cn('text-xs leading-4', error ? 'wrap-anywhere text-destructive-foreground' : 'truncate text-muted-foreground')}>{meta}</span>
        </span>
        {onOpen !== undefined ? <ChevronRightIcon size={14} className={cn('shrink-0 text-muted-foreground transition-transform', open && 'rotate-90 text-primary')} /> : null}
      </button>
      {action !== undefined ? <div className="flex shrink-0 items-center border-l border-border px-1.5">{action}</div> : null}
      {progress !== undefined ? (
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-accent">
          <span className="block h-full bg-primary transition-[width] duration-200" style={{ width: `${Math.max(6, Math.min(1, progress) * 100)}%` }} />
        </span>
      ) : null}
    </div>
  );
}

/** The trailing icon button on an artifact card or in the panel header. */
export function ArtifactAction({ label, onClick, children, disabled }: { disabled?: boolean; label: string; onClick: () => void; children: ReactNode }): React.JSX.Element {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} title={label} className="flex size-8 cursor-pointer disabled:cursor-default disabled:opacity-40 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      {children}
    </button>
  );
}

/**
 * The artifact panel: a sheet docked to the right edge of the window, under
 * the top bar, showing one artifact. Escape or the close button dismisses it;
 * the conversation stays usable beside it.
 */
export function ArtifactPanel({ title, meta, icon, actions, onClose, children }: {
  title: string;
  meta: ReactNode;
  icon: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}): React.JSX.Element | null {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closeRef.current(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); };
  }, []);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <aside
      role="complementary"
      aria-label={`Artifact: ${title}`}
      className="animate-slide-in fixed top-(--bar-height) right-0 bottom-0 z-40 flex w-full sm:w-[clamp(24rem,58vw,44rem)] flex-col border-l border-border bg-background shadow-pop"
    >
      <header className="flex min-h-(--topbar-height) shrink-0 items-center gap-2 border-b border-border bg-toolbar py-2 pr-2 pl-3 sm:pl-4">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">{icon}</span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[13px] leading-tight font-semibold text-foreground" title={title}>{title}</h2>
          <p className="truncate text-2xs text-muted-foreground">{meta}</p>
        </div>
        {actions}
        <ArtifactAction label="Close artifact" onClick={onClose}><XIcon size={15} /></ArtifactAction>
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-3 sm:p-5">{children}</div>
    </aside>,
    document.body,
  );
}

interface Ready {
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  /** Absent for videos, which play directly from the recording. */
  dataBase64?: string;
  deck?: { spec: GeneratedArtifactSpec; images: Record<string, ArtifactImageData> };
  missingDiagrams?: number;
  missingReason?: string;
}
type State = { status: 'generating'; progress: number } | { status: 'ready'; ready: Ready } | { status: 'failed'; error: string };

// Session cache so scrolling/remounting never regenerates a file (a video
// render takes real time).
const cache = new Map<string, Promise<Ready>>();

const VIDEO_W = 1280;
const VIDEO_H = 720;

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = out[out.length - 1];
    if (last !== undefined && ctx.measureText(`${last} ${word}`).width < maxWidth) out[out.length - 1] = `${last} ${word}`;
    else out.push(word);
  }
  return out.length > 0 ? out : [''];
}

/** Render the scenes to a WebM by painting them on a canvas while it records. */
async function generateVideo(spec: GeneratedArtifactSpec, canvas: HTMLCanvasElement, onProgress: (value: number) => void): Promise<Ready> {
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Video canvas is unavailable');
  const slides = (normalizeSpec(spec).slides ?? []).slice(0, 12);
  if (slides.length === 0) throw new Error('The video has no scenes');
  // Lay out each scene once before starting the clock. Loading a diagram
  // midway through recording would otherwise cost frames and shift the text.
  let missingDiagrams = 0;
  const scenes: { title: string[]; image: HTMLImageElement | undefined; stacked: boolean; width: number; lines: string[]; size: number; capacity: number }[] = [];
  for (const slide of slides) {
    let image: HTMLImageElement | undefined;
    if (slide.svg) {
      try {
        const raster = await rasterizeSvg(slide.svg, 'video');
        image = await loadDiagramImage(`data:image/png;base64,${raster.dataBase64}`, 'Could not load scene image');
      } catch { missingDiagrams++; }
    }
    const stacked = image !== undefined && image.naturalWidth >= 2 * image.naturalHeight;
    const width = image && !stacked ? 560 : VIDEO_W - 160;
    ctx.font = '600 48px system-ui, sans-serif';
    const title = wrapText(ctx, stripInline(slide.title), width);
    const paragraphs = [slide.body ?? '', ...slide.bullets.map((bullet) => `• ${bullet}`)].filter(Boolean);
    const available = (stacked ? 280 : 520) - Math.min(title.length, 3) * 56;
    let size = 30;
    let lines: string[] = [];
    for (; size >= 22; size -= 2) {
      ctx.font = `400 ${size}px system-ui, sans-serif`;
      lines = paragraphs.flatMap((line) => wrapText(ctx, stripInline(line), width));
      if (lines.length * (size + 10) <= available || size <= 22) break;
    }
    scenes.push({ title, image, stacked, width, lines, size, capacity: Math.floor(available / (size + 10)) });
  }
  const stream = canvas.captureStream(30);
  // MP4 first: MediaRecorder WebM has no duration metadata (duration is
  // Infinity), which leaves the player at 0:00 with a dead progress bar.
  // MP4 recordings carry real durations and play/seek everywhere.
  const mimeType = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find((candidate) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate)) ?? '';
  const recorder = new MediaRecorder(stream, mimeType === '' ? undefined : { mimeType, videoBitsPerSecond: 2_500_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
  const stopped = new Promise<void>((resolve) => { recorder.onstop = () => { resolve(); }; });
  const totalMs = slides.reduce((sum, s) => sum + (s.durationSeconds ?? 2.5) * 1000, 0);
  recorder.start(250);
  const started = performance.now();
  await new Promise<void>((resolve) => {
    const draw = (now: number): void => {
      const elapsed = now - started;
      onProgress(Math.min(1, elapsed / totalMs));
      let cursor = 0;
      let index = slides.length - 1;
      let local = (slides[index]?.durationSeconds ?? 2.5) * 1000;
      for (let i = 0; i < slides.length; i += 1) {
        const duration = (slides[i]?.durationSeconds ?? 2.5) * 1000;
        if (elapsed < cursor + duration) { index = i; local = elapsed - cursor; break; }
        cursor += duration;
      }
      const slide = slides[index]!;
      const duration = (slide.durationSeconds ?? 2.5) * 1000;
      const fade = Math.min(1, local / 350, (duration - local) / 350);
      const gradient = ctx.createLinearGradient(0, 0, VIDEO_W, VIDEO_H);
      gradient.addColorStop(0, '#101613');
      gradient.addColorStop(1, '#1d2b23');
      ctx.globalAlpha = 1;
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
      ctx.globalAlpha = Math.max(0.25, fade);
      const { title, image, stacked, width, lines, size, capacity } = scenes[index]!;
      if (image) {
        const scale = Math.min((stacked ? 1088 : 480) / image.naturalWidth, (stacked ? 212 : 490) / image.naturalHeight);
        const w = image.naturalWidth * scale;
        const h = image.naturalHeight * scale;
        const x = (stacked ? VIDEO_W / 2 : 940) - w / 2;
        const y = (stacked ? 514 : VIDEO_H / 2) - h / 2;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x - 16, y - 16, w + 32, h + 32);
        ctx.drawImage(image, x, y, w, h);
      }
      let y = 130;
      const paintLines = (rows: string[], limit: number, advance: number): void => {
        for (let row = 0; row < Math.min(limit, rows.length); row++) {
          const suffix = row === limit - 1 && rows.length > limit ? '…' : '';
          ctx.fillText(rows[row]! + suffix, 80, y, width);
          y += advance;
        }
      };
      ctx.fillStyle = '#e9f0e8';
      ctx.font = '600 48px system-ui, sans-serif';
      paintLines(title, 3, 56);
      ctx.font = `400 ${size}px system-ui, sans-serif`;
      ctx.fillStyle = '#c4d2c6';
      paintLines(lines, capacity, size + 10);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#3f5a49';
      ctx.fillRect(80, VIDEO_H - 56, VIDEO_W - 160, 6);
      ctx.fillStyle = '#9fd3a8';
      ctx.fillRect(80, VIDEO_H - 56, (VIDEO_W - 160) * Math.min(1, elapsed / totalMs), 6);
      ctx.fillStyle = '#7d8f83';
      ctx.font = '400 22px -apple-system, "Segoe UI", sans-serif';
      ctx.fillText(`${index + 1} / ${slides.length}`, VIDEO_W - 150, 64);
      if (elapsed >= totalMs) { resolve(); return; }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  });
  recorder.stop();
  await stopped;
  for (const track of stream.getTracks()) track.stop();
  const recordedType = (recorder.mimeType || mimeType || 'video/webm').split(';')[0]!;
  const blob = new Blob(chunks, { type: recordedType });
  const fileName = artifactFileName(spec).replace(/\.(webm|mp4)$/, recordedType === 'video/mp4' ? '.mp4' : '.webm');
  return { url: URL.createObjectURL(blob), fileName, mimeType: recordedType, sizeBytes: blob.size, ...(missingDiagrams ? { missingDiagrams } : {}) };
}

/** Diagram images use data URLs, which the renderer's img-src policy allows. */
async function loadDiagramImage(src: string, errorMessage: string): Promise<HTMLImageElement> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => { reject(new Error('Diagram render timed out')); }, 10_000);
    image.onload = () => { window.clearTimeout(timer); resolve(); };
    image.onerror = () => { window.clearTimeout(timer); reject(new Error(errorMessage)); };
    image.src = src;
  });
  return image;
}

/** Load one standalone SVG text as an image and paint it to a raster. */
async function paintSvg(svgText: string, kind: GeneratedArtifactSpec['kind']): Promise<ArtifactImageData> {
  const image = await loadDiagramImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`, 'Could not render a diagram');
  const naturalWidth = image.naturalWidth > 0 ? image.naturalWidth : 1200;
  const naturalHeight = image.naturalHeight > 0 ? image.naturalHeight : 800;
  // Supersample small drawings for print. Bound both axes for tall diagrams.
  const scale = Math.min(2, 1800 / naturalWidth, 2400 / naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Image canvas is unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  // Crop surrounding white so the diagram embeds at full size.
  let outCanvas = canvas;
  try {
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const bounds = contentBounds(pixels.data, canvas.width, canvas.height, 12);
    if (bounds !== null && (bounds.width < canvas.width || bounds.height < canvas.height)) {
      const cropped = document.createElement('canvas');
      cropped.width = bounds.width;
      cropped.height = bounds.height;
      const outCtx = cropped.getContext('2d');
      if (outCtx !== null) {
        outCtx.fillStyle = '#ffffff';
        outCtx.fillRect(0, 0, bounds.width, bounds.height);
        outCtx.drawImage(canvas, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
        outCanvas = cropped;
      }
    }
  } catch { /* keep the uncropped paint */ }
  const mime = kind === 'pdf' ? 'image/jpeg' : 'image/png';
  const dataUrl = outCanvas.toDataURL(mime, 0.92);
  return { dataBase64: dataUrl.slice(dataUrl.indexOf(',') + 1), width: outCanvas.width, height: outCanvas.height };
}

/**
 * Rasterize an agent diagram so the file generators can embed it (JPEG for
 * PDF, PNG otherwise). Tries the SVG directly in the renderer; if that
 * fails — or the "diagram" is really an HTML fragment — the main process
 * paints it in an offscreen window and captures it (a foreignObject paint
 * would taint the canvas and cannot be exported).
 */
async function rasterizeSvg(fragment: string, kind: GeneratedArtifactSpec['kind']): Promise<ArtifactImageData> {
  // Keep captions, sibling drawings and styles together when painting HTML.
  const standalone = /^\s*<svg\b/i.test(fragment) && !/<\/svg>\s*<[^/]/i.test(fragment) && !/<foreignObject\b/i.test(fragment)
    ? normalizeSvgForImage(fragment) : null;
  if (standalone !== null) {
    try { return await paintSvg(standalone, kind); } catch { /* fall through to the main-process paint */ }
  }
  const html = buildVisualSrcDoc(fragment, false, 'capture');
  const painted = await window.conductor.artifacts.rasterize(html);
  if (kind !== 'pdf') return painted;
  // The capture is PNG; PDFs embed JPEG — repaint it through a canvas.
  const image = await loadDiagramImage(`data:image/png;base64,${painted.dataBase64}`, 'Could not convert diagram');
  const canvas = document.createElement('canvas');
  canvas.width = painted.width;
  canvas.height = painted.height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('Image canvas is unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  return { dataBase64: dataUrl.slice(dataUrl.indexOf(',') + 1), width: painted.width, height: painted.height };
}

function generate(spec: GeneratedArtifactSpec, canvas: HTMLCanvasElement | null, onProgress: (value: number) => void): Promise<Ready> {
  const key = JSON.stringify(spec);
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const pending = (async (): Promise<Ready> => {
    if (spec.kind === 'video') {
      if (canvas === null) throw new Error('Video canvas is unavailable');
      return generateVideo(spec, canvas, onProgress);
    }
    onProgress(0.35);
    // Rasterize embedded SVGs and clamp to the IPC schema caps, whatever
    // built this spec.
    // Text files and archives are delivered exactly as written: nothing to rasterize.
    const verbatim = spec.kind === 'markdown' || spec.kind === 'zip' || spec.kind === 'file';
    if (!verbatim && /```(?:visual|diagram)/i.test(spec.content ?? '')) await useVisualTemplatesStore.getState().load();
    const prepared = verbatim
      ? { spec: normalizeSpec(spec), images: {}, missing: 0, missingReason: undefined }
      : await prepareSpec(spec, rasterizeSvg, (code) => renderMermaid(code, false, `artifact-${crypto.randomUUID()}`), useVisualTemplatesStore.getState().templates);
    const file = await window.conductor.artifacts.generate(prepared.spec, prepared.images);
    onProgress(0.9);
    const blob = base64ToBlob(file.dataBase64, file.mimeType);
    return {
      ...file,
      url: URL.createObjectURL(blob),
      ...(spec.kind === 'presentation' ? { deck: { spec: prepared.spec, images: prepared.images } } : {}),
      ...(prepared.missing > 0 ? { missingDiagrams: prepared.missing } : {}),
      ...(prepared.missingReason ? { missingReason: prepared.missingReason } : {}),
    };
  })();
  cache.set(key, pending);
  void pending.catch(() => { cache.delete(key); });
  return pending;
}

/** The live canvas a video is painted and recorded on while it renders. */
function VideoCanvas({ canvasRef }: { canvasRef: React.RefObject<HTMLCanvasElement | null> }): React.JSX.Element {
  return <canvas ref={canvasRef} width={VIDEO_W} height={VIDEO_H} className="mt-2 aspect-video w-full max-w-md rounded-xl border border-border" aria-hidden="true" />;
}

export function GeneratedArtifact({ spec, complete = true }: { spec: GeneratedArtifactSpec | null; complete?: boolean }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<State>({ status: 'generating', progress: 0 });
  const [previewOpen, setPreviewOpen] = useArtifactPanel();
  // Keyed by value, not object identity: reply re-renders re-parse the spec
  // into a fresh object, which must not restart (or flicker) generation.
  const specKey = spec === null ? null : JSON.stringify(spec);

  useEffect(() => {
    if (!complete || specKey === null) return;
    const parsed = JSON.parse(specKey) as GeneratedArtifactSpec;
    let active = true;
    setState({ status: 'generating', progress: 0 });
    // The video canvas must be mounted before it can record; it renders as
    // part of the generating state, so wait a frame for it.
    const frame = requestAnimationFrame(() => {
      void generate(parsed, canvasRef.current, (progress) => { if (active) setState({ status: 'generating', progress }); })
        .then((ready) => { if (active) setState({ status: 'ready', ready }); })
        .catch((error: unknown) => { if (active) setState({ status: 'failed', error: error instanceof Error ? error.message : 'Could not generate the file' }); });
    });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [specKey, complete]);

  const meta = { label: artifactLabel(spec ?? { kind: 'pdf', title: '' }) };
  const KindIcon = spec ? artifactIcon(artifactFileName(spec)) : FileTextIcon;
  const icon = <KindIcon size={17} />;
  if (!complete) {
    return (
      <div className="my-1" role="status" aria-label={`Generating ${meta.label.toLowerCase()}…`}>
        <ArtifactCard icon={icon} busy progress={0.15} title={spec?.title ?? meta.label} meta={<span className="text-shimmer">Writing {meta.label.toLowerCase()}…</span>} label={`Generating ${meta.label.toLowerCase()}`} />
      </div>
    );
  }
  if (spec === null) {
    return <p className="bg-transparent px-1 py-1 text-2xs text-muted-foreground">The agent’s file description could not be read, so no file was created.</p>;
  }

  const ready = state.status === 'ready' ? state.ready : null;
  const cardMeta = state.status === 'generating'
    ? <span className="text-shimmer">Generating {meta.label.toLowerCase()}…{spec.kind === 'video' ? ` ${Math.round(state.progress * 100)}%` : ''}</span>
    : state.status === 'failed'
      ? `Could not generate this ${meta.label.toLowerCase()}: ${state.error}`
      : `${meta.label}, ${formatBytes(state.ready.sizeBytes)}`;
  return (
    <figure className="my-1 min-w-0" aria-label={`${meta.label}: ${spec.title}`}>
      <div role={state.status === 'failed' ? 'alert' : state.status === 'generating' ? 'status' : undefined}>
        <ArtifactCard
          icon={icon}
          title={spec.title}
          meta={cardMeta}
          busy={state.status === 'generating'}
          progress={state.status === 'generating' ? state.progress : undefined}
          error={state.status === 'failed'}
          open={previewOpen}
          onOpen={ready !== null ? () => { setPreviewOpen(!previewOpen); } : undefined}
          label={ready !== null ? `${previewOpen ? 'Close' : 'Open'} ${ready.fileName}` : `${meta.label}: ${spec.title}`}
          action={ready !== null ? (
            <ArtifactAction label={`Download ${ready.fileName}`} onClick={() => { download(ready.url, ready.fileName); }}><DownloadIcon size={15} /></ArtifactAction>
          ) : undefined}
        />
      </div>
      {state.status === 'generating' && spec.kind === 'video' ? <VideoCanvas canvasRef={canvasRef} /> : null}
      {ready !== null && ready.missingDiagrams !== undefined ? (
        <p className="mt-1.5 px-1 text-2xs text-muted-foreground">{ready.missingDiagrams} diagram{ready.missingDiagrams === 1 ? '' : 's'} could not be embedded in the file{ready.missingReason !== undefined ? ` (${ready.missingReason})` : ''}.</p>
      ) : null}
      {ready !== null && previewOpen ? (
        <ArtifactPanel
          title={spec.title}
          meta={`${ready.fileName}, ${formatBytes(ready.sizeBytes)}`}
          icon={<KindIcon size={14} />}
          onClose={() => { setPreviewOpen(false); }}
          actions={<DownloadButton onClick={() => { download(ready.url, ready.fileName); }} />}
        >
          {spec.kind === 'video' || ready.dataBase64 === undefined
            ? <video controls preload="metadata" src={ready.url} className="aspect-video w-full rounded-xl border border-border bg-black" aria-label={spec.title} />
            : ready.deck
              ? <SlidesPreview {...ready.deck} />
              // The real file, rendered: PDF pages, the Word document's
              // formatted text, Markdown, or the archive's contents.
              : <FileViewer fileName={ready.fileName} mimeType={ready.mimeType} dataBase64={ready.dataBase64} url={ready.url} cacheKey={specKey ?? ready.fileName} archiveFiles={spec.files} onDownload={() => { download(ready.url, ready.fileName); }} />}
        </ArtifactPanel>
      ) : null}
    </figure>
  );
}
