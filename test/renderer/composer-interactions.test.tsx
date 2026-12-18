// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CasualChat } from '../../src/renderer/components/chat/CasualChat';
import { Composer } from '../../src/renderer/components/chat/Composer';
import { useChatStore } from '../../src/renderer/stores/chat-store';
import { usePreferences } from '../../src/renderer/stores/preferences';

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterAll(() => { vi.unstubAllGlobals(); });

const snapshot = { thread: { id: 'chat', title: 'Conversation', agentId: 'codex' }, messages: [] };
let root: Root;
let container: HTMLElement;
const send = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('conductor', {
    agents: {
      list: async () => [{ id: 'codex', name: 'Codex', available: true, remote: false }],
      models: async () => ({ models: [], efforts: [] }),
    },
    permissions: { getProfile: async () => 'assisted_execution' },
    chat: { get: async () => snapshot, listSpaces: async () => [], mem0Health: async () => ({ reachable: true }), send },
    task: { create: send },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  useChatStore.setState({ drafts: {}, selectedId: null, threads: [], conversations: {} });
  usePreferences.setState({ modifiedEnter: false });
  send.mockReset();
});

it.each(['Work', 'Chat'])('%s respects the send shortcut and keeps edits made during submission', async (mode) => {
  usePreferences.setState({ modifiedEnter: true });
  let finish!: () => void;
  send.mockImplementation(() => new Promise((resolve) => {
    finish = () => resolve(mode === 'Work' ? { id: 'task' } : snapshot);
  }));
  await act(async () => {
    root.render(<MemoryRouter>{mode === 'Work' ? <Composer task={null} variant="hero" /> : <CasualChat />}</MemoryRouter>);
  });
  const input = container.querySelector('textarea')!;
  const type = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const enter = (options: KeyboardEventInit) => act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }));
  });

  await type('first');
  await enter({});
  await enter({ ctrlKey: true, shiftKey: true });
  await enter({ ctrlKey: true, isComposing: true });
  await enter({ ctrlKey: true, repeat: true });
  expect(send).not.toHaveBeenCalled();

  await enter({ ctrlKey: true });
  expect(send).toHaveBeenCalledTimes(1);
  expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  await type('next draft');
  await enter({ ctrlKey: true });
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); });
  if (mode === 'Work') expect(input.value).toBe('next draft');
  else expect(useChatStore.getState().drafts.new).toBe('next draft');
});
