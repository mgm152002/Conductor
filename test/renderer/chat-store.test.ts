import { beforeEach, expect, it } from 'vitest';
import { useChatStore } from '../../src/renderer/stores/chat-store';
import type { ChatConversation } from '../../src/shared/chat-contract';

const snapshot = (content = 'Hello', status: 'streaming' | 'complete' = 'streaming', id = 'chat-1'): ChatConversation => ({
  thread: { id, title: content, agentId: 'codex', createdAt: '2026-10-25', updatedAt: '2026-10-25' },
  messages: [{ id: `reply-${id}`, threadId: id, role: 'assistant', content, status, createdAt: '2026-10-25', attachments: [] }],
});
beforeEach(() => { useChatStore.setState({ threads: [], spaces: [], conversations: {}, selectedId: null, drafts: {} }); });

it('keeps casual history and independent drafts when starting a new chat', () => {
  const store = useChatStore.getState();
  store.receive(snapshot());
  store.select('chat-1');
  store.setDraft('chat-1', 'Follow up');
  store.select(null);
  store.setDraft('new', 'New question');
  expect(useChatStore.getState().threads).toHaveLength(1);
  expect(useChatStore.getState().selectedId).toBeNull();
  expect(useChatStore.getState().drafts).toEqual({ 'chat-1': 'Follow up', new: 'New question' });
});

it('does not roll a completed streaming reply back when the send snapshot arrives late', () => {
  useChatStore.getState().receive(snapshot('Hello there', 'complete'));
  useChatStore.getState().receive(snapshot('Hello', 'streaming'));
  expect(useChatStore.getState().conversations['chat-1']?.messages[0]?.content).toBe('Hello there');
  expect(useChatStore.getState().conversations['chat-1']?.messages[0]?.status).toBe('complete');
});

it('applies a rename to the history entry and the loaded conversation', () => {
  const store = useChatStore.getState();
  store.receive(snapshot('First chat'));
  store.receive(snapshot('Second chat', 'complete', 'chat-2'));

  store.rename({ id: 'chat-1', title: 'Renamed chat', agentId: 'codex', createdAt: '2026-10-25', updatedAt: '2026-10-25' });

  expect(useChatStore.getState().threads.find((t) => t.id === 'chat-1')?.title).toBe('Renamed chat');
  expect(useChatStore.getState().threads.find((t) => t.id === 'chat-2')?.title).toBe('Second chat');
  expect(useChatStore.getState().conversations['chat-1']?.thread.title).toBe('Renamed chat');
  expect(useChatStore.getState().conversations['chat-1']?.messages[0]?.content).toBe('First chat');
});

it('groups threads into spaces and ungroups them when the space is removed', () => {
  const store = useChatStore.getState();
  store.receive(snapshot('First chat'));
  store.receive(snapshot('Second chat', 'complete', 'chat-2'));
  const space = { id: 'space-1', name: 'Trip', createdAt: '2026-10-25', updatedAt: '2026-10-25', threadCount: 0 };
  store.upsertSpace(space);
  store.setThreadSpace({ id: 'chat-1', title: 'First chat', agentId: 'codex', createdAt: '2026-10-25', updatedAt: '2026-10-25', spaceId: 'space-1' });

  expect(useChatStore.getState().threads.find((t) => t.id === 'chat-1')?.spaceId).toBe('space-1');
  expect(useChatStore.getState().conversations['chat-1']?.thread.spaceId).toBe('space-1');
  expect(useChatStore.getState().spaces[0]?.threadCount).toBe(1);

  store.removeSpace('space-1');
  expect(useChatStore.getState().spaces).toEqual([]);
  expect(useChatStore.getState().threads.find((t) => t.id === 'chat-1')?.spaceId).toBeNull();
  expect(useChatStore.getState().threads).toHaveLength(2);
});

it('removes cached chat state and clears the selection only for the selected thread', () => {
  const store = useChatStore.getState();
  store.receive(snapshot('First chat'));
  store.receive(snapshot('Second chat', 'complete', 'chat-2'));
  store.setDraft('chat-1', 'First draft');
  store.setDraft('chat-2', 'Second draft');
  store.select('chat-2');

  store.remove('chat-1');

  expect(useChatStore.getState()).toMatchObject({
    threads: [expect.objectContaining({ id: 'chat-2' })],
    conversations: { 'chat-2': expect.any(Object) },
    drafts: { 'chat-2': 'Second draft' },
    selectedId: 'chat-2',
  });
  expect(useChatStore.getState().conversations).not.toHaveProperty('chat-1');
  expect(useChatStore.getState().drafts).not.toHaveProperty('chat-1');

  useChatStore.getState().remove('chat-2');

  expect(useChatStore.getState()).toMatchObject({
    threads: [],
    conversations: {},
    drafts: {},
    selectedId: null,
  });
});

it('preserves threads array reference and completed message identity during streaming updates', () => {
  const store = useChatStore.getState();
  const base: ChatConversation = {
    thread: { id: 'chat-1', title: 'Hello', agentId: 'codex', createdAt: '2026-10-25', updatedAt: '2026-10-25' },
    messages: [
      { id: 'u1', threadId: 'chat-1', role: 'user', content: 'Hi', status: 'complete', createdAt: '2026-10-25', attachments: [] },
      { id: 'a1', threadId: 'chat-1', role: 'assistant', content: 'Hel', status: 'streaming', createdAt: '2026-10-25', attachments: [] },
    ],
  };
  store.receive(base);
  const threadsBefore = useChatStore.getState().threads;
  const userMsgBefore = useChatStore.getState().conversations['chat-1']?.messages[0];

  store.receive({
    thread: { ...base.thread },
    messages: [
      { ...base.messages[0]! },
      { ...base.messages[1]!, content: 'Hello world' },
    ],
  });

  expect(useChatStore.getState().threads).toBe(threadsBefore);
  expect(useChatStore.getState().conversations['chat-1']?.messages[0]).toBe(userMsgBefore);
  expect(useChatStore.getState().conversations['chat-1']?.messages[1]?.content).toBe('Hello world');
});
