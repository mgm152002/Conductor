// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChartVisual } from '../../src/renderer/components/chat/ChartVisual';
import { HtmlVisual } from '../../src/renderer/components/chat/HtmlVisual';
import { Markdown } from '../../src/renderer/components/chat/Markdown';
import { TemplateVisual } from '../../src/renderer/components/chat/TemplateVisual';
import {
  MAX_VISUAL_ZOOM,
  MIN_VISUAL_ZOOM,
  VISUAL_ZOOM_STEP,
  VisualExpandDialog,
  boundedVisualZoom,
  wheelVisualZoom,
  zoomAroundPoint,
} from '../../src/renderer/components/chat/VisualExpandDialog';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (_id: string, _code: string) => ({
      svg: '<svg viewBox="0 0 200 100" style="max-width: 200px;"><rect width="200" height="100" /></svg>',
    })),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | null = null;
let root: Root | null = null;

afterEach(async () => {
  if (root !== null) {
    await act(async () => { root!.unmount(); });
    root = null;
  }
  container?.remove();
  container = null;
});

async function mount(element: React.ReactElement): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
  });
  return container;
}

describe('boundedVisualZoom', () => {
  it('clamps zoom within min and max bounds', () => {
    expect(boundedVisualZoom(1, VISUAL_ZOOM_STEP)).toBe(1.25);
    expect(boundedVisualZoom(1, -VISUAL_ZOOM_STEP)).toBe(0.75);
    expect(boundedVisualZoom(MIN_VISUAL_ZOOM, -VISUAL_ZOOM_STEP)).toBe(MIN_VISUAL_ZOOM);
    expect(boundedVisualZoom(MAX_VISUAL_ZOOM, VISUAL_ZOOM_STEP)).toBe(MAX_VISUAL_ZOOM);
  });
});

describe('wheelVisualZoom and zoomAroundPoint', () => {
  it('zooms in on negative deltaY, zooms out on positive deltaY, and clamps to bounds', () => {
    expect(wheelVisualZoom(1, 0)).toBe(1);
    expect(wheelVisualZoom(1, -100)).toBe(1.2);
    expect(wheelVisualZoom(1, 100)).toBe(0.8);
    expect(wheelVisualZoom(1, -10, 0, true)).toBe(1.1);
    expect(wheelVisualZoom(1, -3, 1, false)).toBeGreaterThan(1);
    expect(wheelVisualZoom(MAX_VISUAL_ZOOM, -100)).toBe(MAX_VISUAL_ZOOM);
    expect(wheelVisualZoom(MIN_VISUAL_ZOOM, 100)).toBe(MIN_VISUAL_ZOOM);
  });

  it('keeps the cursor point anchored when zooming in and back out', () => {
    const zoomed = zoomAroundPoint({ x: 0, y: 0 }, 1, 1.5, 200, 100);
    expect(zoomed).toEqual({ x: -100, y: -50 });
    const restored = zoomAroundPoint(zoomed, 1.5, 1, 200, 100);
    expect(restored).toEqual({ x: 0, y: 0 });
  });
});

describe('VisualExpandDialog pan and scroll-wheel zoom', () => {
  it('supports drag-to-pan, scroll-wheel zoom toward pointer, and reset', async () => {
    await mount(
      createElement(VisualExpandDialog, {
        open: true,
        onClose: () => undefined,
        title: 'Architecture',
        children: createElement('svg', { width: 400, height: 200 }),
      }),
    );

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    const viewport = dialog.querySelector('[data-visual-viewport]') as HTMLElement;
    const stage = dialog.querySelector('[data-visual-stage]') as HTMLElement;
    expect(viewport).not.toBeNull();
    expect(stage.style.transform).toBe('translate3d(0px, 0px, 0) scale(1)');

    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 50,
      width: 600,
      height: 400,
      right: 700,
      bottom: 450,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });

    // Scroll wheel up zooms in around cursor (300 - 100 = 200, 150 - 50 = 100)
    const wheelEvent = new WheelEvent('wheel', {
      deltaY: -100,
      cancelable: true,
    });
    Object.defineProperties(wheelEvent, {
      clientX: { value: 300 },
      clientY: { value: 150 },
    });
    await act(async () => { viewport.dispatchEvent(wheelEvent); });
    expect(wheelEvent.defaultPrevented).toBe(true);
    expect(dialog.textContent).toContain('120%');
    expect(stage.style.transform).toBe('translate3d(-40px, -20px, 0) scale(1.2)');

    // Secondary button pointerdown should not start dragging
    await act(async () => {
      viewport.dispatchEvent(new PointerEvent('pointerdown', { button: 2, pointerId: 1, clientX: 200, clientY: 200, bubbles: true }));
      viewport.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 250, clientY: 260, bubbles: true }));
      viewport.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true }));
    });
    expect(stage.style.transform).toBe('translate3d(-40px, -20px, 0) scale(1.2)');

    // Primary button drag pans the stage by delta
    await act(async () => {
      viewport.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 2, clientX: 200, clientY: 200, bubbles: true }));
      viewport.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 265, clientY: 245, bubbles: true }));
      viewport.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, bubbles: true }));
    });
    expect(stage.style.transform).toBe('translate3d(25px, 25px, 0) scale(1.2)');

    // Reset button restores both zoom and pan
    const reset = dialog.querySelector('[aria-label="Reset zoom"]') as HTMLButtonElement;
    await act(async () => { reset.click(); });
    expect(dialog.textContent).toContain('100%');
    expect(stage.style.transform).toBe('translate3d(0px, 0px, 0) scale(1)');
  });

  it('disables pan/zoom viewport when zoomable is false', async () => {
    await mount(
      createElement(VisualExpandDialog, {
        open: true,
        onClose: () => undefined,
        title: 'Data Table',
        zoomable: false,
        children: createElement('table', null),
      }),
    );
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.querySelector('[data-visual-viewport]')).toBeNull();
    expect(dialog.querySelector('[aria-label="Zoom controls"]')).toBeNull();
  });
});

describe('Visualization click-to-expand', () => {
  it('expands ChartVisual on click, supports zoom controls, and closes on Escape', async () => {
    const spec = JSON.stringify({
      type: 'bar',
      title: 'Quarterly Revenue',
      x: 'q',
      series: ['rev'],
      data: [{ q: 'Q1', rev: 10 }, { q: 'Q2', rev: 25 }],
    });
    const el = await mount(createElement(ChartVisual, { code: spec, complete: true }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const surface = el.querySelector('[aria-label="Expand Quarterly Revenue"]') as HTMLElement;
    expect(surface).not.toBeNull();
    await act(async () => { surface.click(); });

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Quarterly Revenue');
    expect(dialog?.textContent).toContain('100%');

    const zoomIn = dialog?.querySelector('[aria-label="Zoom in"]') as HTMLButtonElement;
    await act(async () => { zoomIn.click(); });
    expect(dialog?.textContent).toContain('125%');

    const reset = dialog?.querySelector('[aria-label="Reset zoom"]') as HTMLButtonElement;
    await act(async () => { reset.click(); });
    expect(dialog?.textContent).toContain('100%');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('expands TemplateVisual SVG diagram on click', async () => {
    const spec = JSON.stringify({
      template: 'flowchart',
      title: 'Deploy Flow',
      nodes: [
        { id: 'a', label: 'Start', kind: 'start' },
        { id: 'b', label: 'Ship', kind: 'end' },
      ],
      edges: [{ from: 'a', to: 'b' }],
    });
    const el = await mount(createElement(TemplateVisual, { code: spec, complete: true }));
    const surface = el.querySelector('[role="button"][aria-label^="Expand "]') as HTMLElement;
    expect(surface).not.toBeNull();

    await act(async () => { surface.click(); });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[aria-label^="Expanded "]')).not.toBeNull();
  });

  it('expands HtmlVisual iframe via its click overlay', async () => {
    const el = await mount(createElement(HtmlVisual, {
      code: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /></svg>',
      complete: true,
    }));
    const overlayButton = el.querySelector('button[aria-label="Expand Visual"]') as HTMLButtonElement;
    expect(overlayButton).not.toBeNull();

    await act(async () => { overlayButton.click(); });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('iframe[title="Expanded visual produced by the agent"]')).not.toBeNull();
  });

  it('expands MermaidDiagram on click once rendered', async () => {
    const { MermaidDiagram } = await import('../../src/renderer/components/chat/MermaidDiagram');
    const el = await mount(createElement(MermaidDiagram, { code: 'graph TD; A-->B;', complete: true }));
    await act(async () => { await Promise.resolve(); });

    const surface = el.querySelector('[role="button"][aria-label="Expand Mermaid diagram"]') as HTMLElement;
    expect(surface).not.toBeNull();

    await act(async () => { surface.click(); });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[aria-label="Expanded Mermaid diagram"]')).not.toBeNull();
  });

  it('expands inline Markdown images on click', async () => {
    const el = await mount(createElement(Markdown, { text: '![System Diagram](https://example.com/diagram.png)' }));
    const btn = el.querySelector('button[aria-label="Expand System Diagram"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();

    await act(async () => { btn.click(); });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('img[alt="System Diagram"]')).not.toBeNull();
  });
});
