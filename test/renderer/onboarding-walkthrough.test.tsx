// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Mem0Health } from '@shared/chat-contract';
import { OnboardingWalkthrough } from '../../src/renderer/components/onboarding/OnboardingWalkthrough';
import { useUiStore } from '../../src/renderer/stores/ui-store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const offline: Mem0Health = { reachable: false, detail: 'Mem0 is unavailable.', checkedAt: '2026-11-28T00:00:00Z' };
const connected: Mem0Health = { reachable: true, checkedAt: '2026-11-28T00:00:01Z' };
const chat = { mem0Health: vi.fn<() => Promise<Mem0Health>>(), mem0Configure: vi.fn<() => Promise<Mem0Health>>() };
let root: Root;

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  useUiStore.setState({ onboardingOpen: false, addProjectOpen: false });
  chat.mem0Health.mockReset().mockResolvedValue(offline);
  chat.mem0Configure.mockReset().mockResolvedValue(connected);
  vi.stubGlobal('conductor', {
    chat,
    agents: { list: async () => [] },
    permissions: { getProfile: async () => 'read_only' },
    dataControl: { listConsents: async () => [], getSettings: async () => ({ indexingEnabled: false }) },
    settings: { get: async () => false },
  });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function button(name: string): HTMLButtonElement {
  return [...document.querySelectorAll('button')].find((entry) =>
    (entry.getAttribute('aria-label') ?? entry.textContent?.trim().replace(/^\d+/, '')) === name)!;
}

async function openMemory(): Promise<void> {
  await act(async () => { root.render(createElement(MemoryRouter, null, createElement(OnboardingWalkthrough))); });
  await act(async () => { button('Memory').click(); });
}

async function enterKey(): Promise<void> {
  const input = document.querySelector('input[type="password"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(input, 'new-install-key');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps a successful save when the initial health check returns late', async () => {
  let finishCheck!: (health: Mem0Health) => void;
  chat.mem0Health.mockReturnValueOnce(new Promise((resolve) => { finishCheck = resolve; }));
  await openMemory();
  await enterKey();
  await act(async () => { button('Test and save').click(); });
  await act(async () => { finishCheck(offline); });

  expect(document.querySelector('input[type="password"]')).toBeNull();
  expect(document.body.textContent).toContain('Connected');
  expect(document.body.textContent).not.toContain(offline.detail);
});

it('marks Memory complete while it is still the current step', async () => {
  chat.mem0Health.mockResolvedValueOnce(connected);
  await openMemory();

  const currentStep = document.querySelector('nav [aria-current="step"]');
  expect(currentStep?.getAttribute('aria-label')).toBe('Memory complete');
  expect(currentStep?.querySelector('svg')).not.toBeNull();
});

it('updates first-run progress when the local memory service becomes ready', async () => {
  vi.useFakeTimers();
  chat.mem0Health.mockResolvedValueOnce(offline).mockResolvedValue(connected);
  await openMemory();
  expect(document.body.textContent).toContain(offline.detail);

  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

  expect(document.querySelector('nav [aria-current="step"]')?.getAttribute('aria-label')).toBe('Memory complete');
});

it('updates the Ready summary if Mem0 starts after leaving the Memory step', async () => {
  vi.useFakeTimers();
  chat.mem0Health.mockResolvedValueOnce(offline).mockResolvedValue(connected);
  await openMemory();
  await act(async () => { button('Continue').click(); });
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Not set up (optional)');

  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

  expect(document.querySelector('[role="status"]')?.textContent).toBe('Connected');
});
