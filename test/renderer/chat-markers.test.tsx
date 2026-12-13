// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const memoryStorage = new Map<string, string>();
  const storageStub: Storage = {
    get length() { return memoryStorage.size; },
    clear() { memoryStorage.clear(); },
    getItem(key: string) { return memoryStorage.get(key) ?? null; },
    key(index: number) { return Array.from(memoryStorage.keys())[index] ?? null; },
    removeItem(key: string) { memoryStorage.delete(key); },
    setItem(key: string, value: string) { memoryStorage.set(key, value); },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storageStub, configurable: true });
});

import { ChatMarkers, type ChatMarkerItem } from '../../src/renderer/components/chat/ChatMarkers';
import { usePreferences } from '../../src/renderer/stores/preferences';

const sampleItems: ChatMarkerItem[] = [
  { id: 'turn-1', label: 'Refactor the auth middleware', at: '2026-12-12T10:00:00Z' },
  { id: 'turn-2', label: 'Add unit tests for token refresh', at: '2026-12-12T10:05:00Z' },
  { id: 'turn-3', label: 'Fix edge case when session expires', at: '2026-12-12T10:10:00Z', live: true },
];

let mountEl: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(element: React.JSX.Element): HTMLDivElement {
  mountEl = document.createElement('div');
  document.body.appendChild(mountEl);
  root = createRoot(mountEl);
  act(() => {
    root!.render(element);
  });
  return mountEl;
}

describe('ChatMarkers', () => {
  afterEach(() => {
    if (root !== null) {
      act(() => { root!.unmount(); });
      root = null;
    }
    mountEl?.remove();
    mountEl = null;
    usePreferences.setState({ minimap: true, reduceMotion: false });
  });

  it('renders nothing when fewer than two markers exist', () => {
    const container = mount(createElement(ChatMarkers, {
      scrollerRef: createRef<HTMLDivElement>(),
      items: [sampleItems[0]!],
    }));
    expect(container.innerHTML).toBe('');
  });

  it('respects the Turn navigation (minimap) preference', () => {
    usePreferences.setState({ minimap: false });
    const container = mount(createElement(ChatMarkers, {
      scrollerRef: createRef<HTMLDivElement>(),
      items: sampleItems,
    }));
    expect(container.innerHTML).toBe('');
  });

  it('renders animated markers for every turn with accessible labels and live indicator', () => {
    const container = mount(createElement(ChatMarkers, {
      scrollerRef: createRef<HTMLDivElement>(),
      items: sampleItems,
    }));

    expect(container.querySelector('nav[aria-label="Conversation markers"]')).not.toBeNull();
    expect(container.querySelectorAll('button[data-marker-id]').length).toBe(3);
    expect(container.querySelector('button[data-marker-id="turn-1"]')?.getAttribute('aria-label'))
      .toContain('Jump to message 1: Refactor the auth middleware');
    expect(container.querySelector('button[data-marker-id="turn-3"] .chat-marker-live')).not.toBeNull();
  });

  it('shows a preview popover on focus/hover and jumps to the target message on click', () => {
    const scroller = document.createElement('div');
    const target = document.createElement('section');
    target.setAttribute('data-chat-marker', 'turn-2');
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    scroller.appendChild(target);
    document.body.appendChild(scroller);

    const ref = { current: scroller };
    const container = mount(createElement(ChatMarkers, {
      scrollerRef: ref,
      items: sampleItems,
    }));

    const secondBtn = container.querySelector<HTMLButtonElement>('button[data-marker-id="turn-2"]');
    expect(secondBtn).not.toBeNull();

    act(() => {
      secondBtn!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    const tooltip = container.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain('2 / 3');
    expect(tooltip?.textContent).toContain('Add unit tests for token refresh');

    act(() => {
      secondBtn!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    scroller.remove();
  });

  it('supports compact layout for narrower panes such as side threads', () => {
    const container = mount(createElement(ChatMarkers, {
      scrollerRef: createRef<HTMLDivElement>(),
      items: sampleItems,
      compact: true,
    }));

    expect(container.innerHTML).toContain('right-1.5');
    expect(container.innerHTML).toContain('w-6');
  });
});
