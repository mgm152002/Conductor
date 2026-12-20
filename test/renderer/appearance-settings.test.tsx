// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expandThemeSeed } from '@shared/theme-contract';
import { AppearanceSettings } from '../../src/renderer/components/settings/AppearanceSettings';
import { useThemeStore } from '../../src/renderer/stores/theme-store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | null = null;
let root: Root | null = null;

async function mountSettings(): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(AppearanceSettings));
  });
  return container;
}

describe('AppearanceSettings AI theme generation', () => {
  const generateMock = vi.fn();

  beforeEach(() => {
    window.localStorage?.clear?.();
    useThemeStore.setState({
      system: 'dark',
      scheme: 'system',
      themeId: 'graphite',
      customThemes: [],
      appearance: 'dark',
    });
    generateMock.mockReset();
    Object.defineProperty(window, 'conductor', {
      configurable: true,
      value: {
        theme: {
          get: vi.fn().mockResolvedValue('dark'),
          generate: generateMock,
        },
        on: vi.fn(() => () => undefined),
      },
    });
  });

  afterEach(async () => {
    if (root !== null) {
      await act(async () => { root!.unmount(); });
      root = null;
    }
    container?.remove();
    container = null;
  });

  it('replaces granular palette controls with AI theme generation', async () => {
    const el = await mountSettings();

    expect(el.querySelector('input[aria-label="Describe a theme"]')).not.toBeNull();
    expect(el.textContent).toContain('Generate theme');
    expect(el.textContent).not.toContain('Palette editor');
    expect(el.querySelector('input[aria-label="Action color"]')).toBeNull();
    expect(el.querySelector('select[aria-label="light palette"]')).toBeNull();
    expect(el.querySelector('select[aria-label="dark palette"]')).toBeNull();
  });

  it('generates, activates, and deletes an AI theme', async () => {
    generateMock.mockResolvedValueOnce({
      label: 'Kyoto Cedar',
      light: expandThemeSeed({ canvas: '#faf6f0', text: '#241c15', accent: '#b85c38' }, 'light'),
      dark: expandThemeSeed({ canvas: '#191411', text: '#f4ede4', accent: '#e08b63' }, 'dark'),
    });

    const el = await mountSettings();

    const ideaButton = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Warm Kyoto cedar');
    expect(ideaButton).toBeDefined();
    await act(async () => { ideaButton!.click(); });

    const input = el.querySelector('input[aria-label="Describe a theme"]') as HTMLInputElement;
    expect(input.value).toBe('Warm Kyoto cedar');

    const form = el.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(generateMock).toHaveBeenCalledWith({ prompt: 'Warm Kyoto cedar' });
    expect(el.textContent).toContain('Kyoto Cedar');
    expect(useThemeStore.getState().customThemes).toHaveLength(1);
    expect(useThemeStore.getState().themeId).toMatch(/^ai-/);

    const deleteButton = el.querySelector('button[aria-label="Delete Kyoto Cedar theme"]') as HTMLButtonElement;
    expect(deleteButton).not.toBeNull();
    await act(async () => { deleteButton.click(); });

    expect(el.textContent).not.toContain('Kyoto Cedar');
    expect(useThemeStore.getState().themeId).toBe('graphite');
  });
});
