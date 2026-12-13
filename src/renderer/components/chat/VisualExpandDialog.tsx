import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { ExpandIcon, ZoomInIcon, ZoomOutIcon } from '../ui/icons';
import { Button, Dialog } from '../ui/primitives';

export const MIN_VISUAL_ZOOM = 0.5;
export const MAX_VISUAL_ZOOM = 3;
export const VISUAL_ZOOM_STEP = 0.25;

export interface VisualPan {
  x: number;
  y: number;
}

interface VisualViewState {
  zoom: number;
  pan: VisualPan;
}

const INITIAL_VIEW: VisualViewState = { zoom: 1, pan: { x: 0, y: 0 } };

export function boundedVisualZoom(zoom: number, delta: number): number {
  return Math.max(MIN_VISUAL_ZOOM, Math.min(MAX_VISUAL_ZOOM, Math.round((zoom + delta) * 100) / 100));
}

/**
 * Computes the next zoom level from a mouse wheel or trackpad pinch event.
 * Negative `deltaY` (scroll up / pinch out) zooms in; positive `deltaY` zooms out.
 */
export function wheelVisualZoom(
  zoom: number,
  deltaY: number,
  deltaMode = 0,
  ctrlKey = false,
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return zoom;
  const lineScale = deltaMode === 1 ? 16 : deltaMode === 2 ? 100 : 1;
  const clampedPixels = Math.max(-120, Math.min(120, deltaY * lineScale));
  const sensitivity = ctrlKey ? 0.01 : 0.002;
  const rawDelta = -clampedPixels * sensitivity;
  const minStep = rawDelta > 0 ? 0.01 : -0.01;
  const delta = Math.abs(rawDelta) < 0.01 ? minStep : rawDelta;
  return boundedVisualZoom(zoom, delta);
}

/**
 * Adjusts pan offset so the point `(originX, originY)` in viewport coordinates
 * stays anchored under the cursor while zooming from `prevZoom` to `nextZoom`.
 */
export function zoomAroundPoint(
  pan: VisualPan,
  prevZoom: number,
  nextZoom: number,
  originX: number,
  originY: number,
): VisualPan {
  if (prevZoom === nextZoom || prevZoom <= 0) return pan;
  const ratio = nextZoom / prevZoom;
  return {
    x: Math.round((originX - (originX - pan.x) * ratio) * 100) / 100,
    y: Math.round((originY - (originY - pan.y) * ratio) * 100) / 100,
  };
}

export const visualCaptionButtonClass =
  'flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-3xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring';

/**
 * Wraps an inline visualization so clicking anywhere on it opens the expanded
 * lightbox view. Use `overlay` for iframes whose pointer events do not bubble.
 */
export function ExpandableVisualSurface({
  label,
  onExpand,
  overlay = false,
  className,
  children,
}: {
  label: string;
  onExpand: () => void;
  overlay?: boolean;
  className?: string;
  children: ReactNode;
}): React.JSX.Element {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onExpand();
    }
  };

  if (overlay) {
    return (
      <div className={cn('group/visual relative rounded-lg transition-colors hover:bg-muted/20', className)}>
        {children}
        <button
          type="button"
          onClick={onExpand}
          aria-label={`Expand ${label}`}
          title={`Click to expand ${label}`}
          className="absolute inset-0 z-10 cursor-zoom-in rounded-lg bg-transparent focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1 rounded-md border border-border/70 bg-surface-raised/90 px-1.5 py-1 text-3xs font-medium text-foreground opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-hover/visual:opacity-100 group-focus-within/visual:opacity-100">
            <ExpandIcon size={11} />
            Expand
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Expand ${label}`}
      title={`Click to expand ${label}`}
      onClick={onExpand}
      onKeyDown={onKeyDown}
      className={cn(
        'group/visual relative cursor-zoom-in rounded-lg transition-colors hover:bg-muted/20 focus-visible:outline-2 focus-visible:outline-ring',
        className,
      )}
    >
      {children}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-2 right-2 inline-flex items-center gap-1 rounded-md border border-border/70 bg-surface-raised/90 px-1.5 py-1 text-3xs font-medium text-foreground opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-hover/visual:opacity-100 group-focus-visible/visual:opacity-100"
      >
        <ExpandIcon size={11} />
        Expand
      </span>
    </div>
  );
}

/**
 * Full-width lightbox dialog for inspecting diagrams, charts, mermaid graphs,
 * HTML/SVG visuals, and inline images with drag-to-pan, scroll-wheel zoom,
 * toolbar zoom controls, and optional export actions.
 */
export function VisualExpandDialog({
  open,
  onClose,
  title,
  description,
  actions,
  zoomable = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string | undefined;
  actions?: ReactNode;
  zoomable?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  const [view, setView] = useState<VisualViewState>(INITIAL_VIEW);
  const [dragging, setDragging] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originPan: VisualPan } | null>(null);

  const resetView = useCallback((): void => {
    dragRef.current = null;
    setDragging(false);
    setView(INITIAL_VIEW);
  }, []);

  const zoomByStep = useCallback((delta: number): void => {
    const el = viewportRef.current;
    const originX = el ? el.clientWidth / 2 : 0;
    const originY = el ? el.clientHeight / 2 : 0;
    setView((prev) => {
      const nextZoom = boundedVisualZoom(prev.zoom, delta);
      if (nextZoom === prev.zoom) return prev;
      return {
        zoom: nextZoom,
        pan: zoomAroundPoint(prev.pan, prev.zoom, nextZoom, originX, originY),
      };
    });
  }, []);

  useEffect(() => {
    if (!open || !zoomable) {
      resetView();
      return;
    }
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomByStep(VISUAL_ZOOM_STEP);
      } else if (event.key === '-') {
        event.preventDefault();
        zoomByStep(-VISUAL_ZOOM_STEP);
      } else if (event.key === '0') {
        event.preventDefault();
        resetView();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); };
  }, [open, zoomable, zoomByStep, resetView]);

  useEffect(() => {
    if (!open || !zoomable) return;
    const el = viewportRef.current;
    if (el === null) return;
    const onWheel = (event: globalThis.WheelEvent): void => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const originX = Number.isFinite(event.clientX) ? event.clientX - rect.left : rect.width / 2;
      const originY = Number.isFinite(event.clientY) ? event.clientY - rect.top : rect.height / 2;
      setView((prev) => {
        const nextZoom = wheelVisualZoom(prev.zoom, event.deltaY, event.deltaMode, event.ctrlKey);
        if (nextZoom === prev.zoom) return prev;
        return {
          zoom: nextZoom,
          pan: zoomAroundPoint(prev.pan, prev.zoom, nextZoom, originX, originY),
        };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); };
  }, [open, zoomable]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (!zoomable || event.button !== 0) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originPan: view.pan,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    setView((prev) => ({
      ...prev,
      pan: { x: drag.originPan.x + dx, y: drag.originPan.y + dy },
    }));
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  };

  const footer = (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      {zoomable ? (
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="Zoom controls">
            <Button
              size="xs"
              variant="ghost"
              aria-label="Zoom out"
              title="Zoom out (-)"
              disabled={view.zoom <= MIN_VISUAL_ZOOM}
              onClick={() => { zoomByStep(-VISUAL_ZOOM_STEP); }}
            >
              <ZoomOutIcon size={13} />
            </Button>
            <Button
              size="xs"
              variant="ghost"
              aria-label="Reset zoom"
              title="Reset zoom and position (0)"
              onClick={resetView}
              className="min-w-12 tabular-nums"
            >
              {Math.round(view.zoom * 100)}%
            </Button>
            <Button
              size="xs"
              variant="ghost"
              aria-label="Zoom in"
              title="Zoom in (+)"
              disabled={view.zoom >= MAX_VISUAL_ZOOM}
              onClick={() => { zoomByStep(VISUAL_ZOOM_STEP); }}
            >
              <ZoomInIcon size={13} />
            </Button>
          </div>
          <span className="hidden text-3xs text-muted-foreground sm:inline">
            Scroll to zoom · Drag to pan
          </span>
        </div>
      ) : <span />}
      <div className="flex flex-wrap items-center gap-1.5">
        {actions}
        <Button size="xs" variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </div>
  );

  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} width="max-w-[94vw]" footer={footer}>
      {zoomable ? (
        <div
          ref={viewportRef}
          data-visual-viewport
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDragStart={(event) => { event.preventDefault(); }}
          onDoubleClick={() => {
            if (view.zoom !== 1 || view.pan.x !== 0 || view.pan.y !== 0) resetView();
          }}
          className={cn(
            'relative h-[72vh] overflow-hidden rounded-lg border border-border/60 bg-background/60 select-none touch-none [&_iframe]:pointer-events-none',
            dragging ? 'cursor-grabbing' : 'cursor-grab',
          )}
        >
          <div
            data-visual-stage
            className="flex min-h-full w-full origin-top-left flex-col p-4"
            style={{
              transform: `translate3d(${view.pan.x}px, ${view.pan.y}px, 0) scale(${view.zoom})`,
            }}
          >
            <div className="my-auto w-full">
              {children}
            </div>
          </div>
        </div>
      ) : (
        <div className="max-h-[72vh] overflow-auto rounded-lg border border-border/60 bg-background/60 p-4">
          {children}
        </div>
      )}
    </Dialog>
  );
}
