// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { splitMarkdownBlocks, stabilizeStreamingMarkdown } from '../../src/renderer/components/chat/Markdown';
import { useAutoScroll, type AutoScrollHandle } from '../../src/renderer/hooks/useAutoScroll';
import { useSmoothText } from '../../src/renderer/hooks/useSmoothText';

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
  vi.restoreAllMocks();
});

describe('stabilizeStreamingMarkdown', () => {
  it('holds incomplete ATX heading markers until heading text arrives', () => {
    expect(stabilizeStreamingMarkdown('Intro\n\n###')).toBe('Intro\n');
    expect(stabilizeStreamingMarkdown('Intro\n\n## ')).toBe('Intro\n');
    expect(stabilizeStreamingMarkdown('Intro\n\n### Title')).toBe('Intro\n\n### Title');
  });

  it('prevents trailing setext dashes/equals from flashing the previous paragraph into a heading', () => {
    expect(stabilizeStreamingMarkdown('Some paragraph\n-')).toBe('Some paragraph');
    expect(stabilizeStreamingMarkdown('Some paragraph\n---')).toBe('Some paragraph');
    expect(stabilizeStreamingMarkdown('Some paragraph\n===')).toBe('Some paragraph');
    expect(stabilizeStreamingMarkdown('Some paragraph\n---\n')).toBe('Some paragraph\n---\n');
  });

  it('holds incomplete fence openers until the newline arrives, without touching open fences', () => {
    expect(stabilizeStreamingMarkdown('Code:\n\n```ts')).toBe('Code:\n');
    expect(stabilizeStreamingMarkdown('Code:\n\n```chart')).toBe('Code:\n');
    expect(stabilizeStreamingMarkdown('Code:\n\n```ts\nconst x = 1;')).toBe('Code:\n\n```ts\nconst x = 1;');
  });

  it('prevents incomplete trailing link/image URLs from inflating and collapsing height', () => {
    expect(stabilizeStreamingMarkdown('Read [the docs](https://example.com/very/long')).toBe('Read the docs');
    expect(stabilizeStreamingMarkdown('Read [the docs](https://example.com/very/long)')).toBe('Read [the docs](https://example.com/very/long)');
    expect(stabilizeStreamingMarkdown('Pic: ![diagram](https://example.com/a.png')).toBe('Pic: ');
    expect(stabilizeStreamingMarkdown('Code `arr[0](x`')).toBe('Code `arr[0](x`');
  });
});

describe('splitMarkdownBlocks', () => {
  it('splits paragraphs consistently even below 256 characters so crossing 256 chars never remounts blocks', () => {
    expect(splitMarkdownBlocks('First paragraph.\n\nSecond paragraph.')).toEqual([
      'First paragraph.',
      'Second paragraph.',
    ]);
  });
});

describe('useSmoothText', () => {
  it('keeps a single rAF loop running across rapid streaming updates without cancelling pending frames', async () => {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      callbacks.delete(id);
    });

    function Probe({ text, live }: { text: string; live: boolean }) {
      const shown = useSmoothText(text, live);
      return createElement('div', { 'data-testid': 'out' }, shown);
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(createElement(Probe, { text: 'Hello world', live: true }));
    });
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).not.toHaveBeenCalled();

    // New chunk arrives before the first animation frame fires: loop must NOT restart.
    await act(async () => {
      root!.render(createElement(Probe, { text: 'Hello world, more streaming text!', live: true }));
    });
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).not.toHaveBeenCalled();

    // When live ends, full text renders immediately and the loop stops.
    await act(async () => {
      root!.render(createElement(Probe, { text: 'Hello world, more streaming text!', live: false }));
    });
    expect(container.textContent).toBe('Hello world, more streaming text!');
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});

describe('useAutoScroll', () => {
  it('disables overflow-anchor, pins synchronously on resize, and does not unstick on smooth scrollToBottom or shrink', async () => {
    let resizeCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) { resizeCallback = cb; }
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    let handle: AutoScrollHandle | null = null;
    function Scroller() {
      const auto = useAutoScroll({ resetKey: 'thread-1', threshold: 40 });
      handle = auto;
      return createElement(
        'div',
        { ref: auto.ref, onScroll: auto.onScroll, 'data-testid': 'scroller' },
        createElement('div', null, 'content'),
      );
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(createElement(Scroller));
    });

    const el = container.querySelector('[data-testid="scroller"]') as HTMLDivElement;
    expect(el.style.overflowAnchor).toBe('none');

    let scrollHeight = 1000;
    const clientHeight = 400;
    Object.defineProperty(el, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(el, 'clientHeight', { get: () => clientHeight, configurable: true });

    // Growth triggers synchronous pinning before paint (scrollTop = 1000 - 400 = 600).
    scrollHeight = 1200;
    await act(async () => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    expect(el.scrollTop).toBe(800);
    expect(handle!.showJump).toBe(false);

    // Slight shrink while pinned (e.g., markdown reflow) must NOT unstick.
    scrollHeight = 1160;
    el.scrollTop = 760;
    await act(async () => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(handle!.showJump).toBe(false);

    // User scrolls up well away from bottom -> unsticks and shows jump button.
    el.scrollTop = 200;
    await act(async () => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(handle!.showJump).toBe(true);

    // Smooth scrollToBottom: intermediate scroll events moving downward must NOT re-unstick.
    el.scrollTo = vi.fn();
    await act(async () => {
      handle!.scrollToBottom('smooth');
    });
    expect(handle!.showJump).toBe(false);
    el.scrollTop = 450;
    await act(async () => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(handle!.showJump).toBe(false);

    vi.unstubAllGlobals();
  });
});
