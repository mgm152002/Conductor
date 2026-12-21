// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PanelBottom, SquareMenu, TextQuote } from 'lucide-react';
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

import { ChatHeader } from '../../src/renderer/components/chat/ChatHeader';
import { Tool } from '../../src/renderer/components/desk/controls';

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

describe('ChatHeader panels & Tool labeled sizing', () => {
  afterEach(() => {
    if (root !== null) {
      act(() => { root!.unmount(); });
      root = null;
    }
    mountEl?.remove();
    mountEl = null;
  });

  it('marks labeled Tool buttons with data-labeled and excludes them from icon-only size-7 clamping in ChatHeader', () => {
    const container = mount(
      createElement(
        MemoryRouter,
        null,
        createElement(ChatHeader, {
          project: undefined,
          task: null,
          tools: null,
          panels: [
            createElement(Tool, { key: 'quote', icon: TextQuote, label: 'Quote selection', click: () => {} }, 'Quote'),
            createElement(Tool, { key: 'details', icon: SquareMenu, label: 'Thread details card', active: true, click: () => {} }),
            createElement(Tool, { key: 'terminal', icon: PanelBottom, label: 'Terminal', active: false, click: () => {} }),
          ],
        }),
      ),
    );

    const group = container.querySelector('[role="group"][aria-label="Thread panels"]');
    expect(group).not.toBeNull();
    expect(group?.className).toContain('[&>button:not([data-labeled])]:size-7');
    expect(group?.className).toContain('[&>button:not([data-labeled])]:px-0');
    expect(group?.className).not.toContain('[&>button]:size-7');
    expect(group?.className).not.toContain('[&>button]:px-0');

    const quoteButton = container.querySelector('button[aria-label="Quote selection"]');
    const detailsButton = container.querySelector('button[aria-label="Thread details card"]');
    const terminalButton = container.querySelector('button[aria-label="Terminal"]');

    expect(quoteButton?.getAttribute('data-labeled')).toBe('true');
    expect(quoteButton?.className).toContain('whitespace-nowrap');
    expect(detailsButton?.getAttribute('data-labeled')).toBeNull();
    expect(terminalButton?.getAttribute('data-labeled')).toBeNull();
  });
});
