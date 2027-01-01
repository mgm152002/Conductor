import { create } from 'zustand';
import type { ChatConversation, ChatSpace, ChatStreamDelta, ChatThread } from '@shared/chat-contract';

interface ChatState {
  threads: ChatThread[];
  spaces: ChatSpace[];
  conversations: Record<string, ChatConversation>;
  selectedId: string | null;
  drafts: Record<string, string>;
  select: (id: string | null) => void;
  remove: (threadId: string) => void;
  /** Apply a renamed thread to the history list and any loaded conversation. */
  rename: (thread: ChatThread) => void;
  setDraft: (id: string, content: string) => void;
  setThreads: (threads: ChatThread[]) => void;
  receive: (conversation: ChatConversation) => void;
  receiveDelta: (delta: ChatStreamDelta) => void;
  setSpaces: (spaces: ChatSpace[]) => void;
  /** Insert or replace a space (create/rename/move replies). */
  upsertSpace: (space: ChatSpace) => void;
  /** Remove a space and ungroup its threads locally (chats are kept). */
  removeSpace: (spaceId: string) => void;
  /** Apply a thread's new space assignment everywhere it is cached. */
  setThreadSpace: (thread: ChatThread) => void;
}

export const useChatStore = create<ChatState>((set) => ({
  threads: [], spaces: [], conversations: {}, selectedId: null, drafts: {},
  select: (selectedId) => { set({ selectedId }); },
  remove: (threadId) => { set((state) => {
    const { [threadId]: _conversation, ...conversations } = state.conversations;
    const { [threadId]: _draft, ...drafts } = state.drafts;
    return {
      threads: state.threads.filter((thread) => thread.id !== threadId),
      conversations,
      drafts,
      selectedId: state.selectedId === threadId ? null : state.selectedId,
    };
  }); },
  rename: (thread) => { set((state) => {
    const conversation = state.conversations[thread.id];
    return {
      threads: state.threads.map((item) => (item.id === thread.id ? thread : item)),
      ...(conversation !== undefined
        ? { conversations: { ...state.conversations, [thread.id]: { ...conversation, thread } } }
        : {}),
    };
  }); },
  setSpaces: (spaces) => { set({ spaces: [...spaces].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }); },
  upsertSpace: (space) => { set((state) => ({ spaces: [space, ...state.spaces.filter((item) => item.id !== space.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) })); },
  removeSpace: (spaceId) => { set((state) => ({
    spaces: state.spaces.filter((space) => space.id !== spaceId),
    threads: state.threads.map((thread) => (thread.spaceId === spaceId ? { ...thread, spaceId: null } : thread)),
    conversations: Object.fromEntries(Object.entries(state.conversations).map(([id, conv]) => [id, conv.thread.spaceId === spaceId ? { ...conv, thread: { ...conv.thread, spaceId: null } } : conv])),
  })); },
  setThreadSpace: (thread) => { set((state) => {
    const conversation = state.conversations[thread.id];
    // Keep thread counts in sync without a refetch.
    const spaces = state.spaces.map((space) => ({
      ...space,
      threadCount: space.id === thread.spaceId
        ? state.threads.filter((item) => item.spaceId === space.id && item.id !== thread.id).length + 1
        : state.threads.filter((item) => item.spaceId === space.id && item.id !== thread.id).length,
    }));
    return {
      spaces,
      threads: state.threads.map((item) => (item.id === thread.id ? thread : item)),
      ...(conversation !== undefined ? { conversations: { ...state.conversations, [thread.id]: { ...conversation, thread } } } : {}),
    };
  }); },
  setDraft: (id, content) => { set((state) => ({ drafts: { ...state.drafts, [id]: content } })); },
  setThreads: (threads) => { set((state) => {
    const merged = new Map(threads.map((thread) => [thread.id, thread]));
    for (const thread of state.threads) {
      const incoming = merged.get(thread.id);
      if (!incoming || incoming.updatedAt <= thread.updatedAt) merged.set(thread.id, thread);
    }
    return { threads: [...merged.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  }); },
  receive: (incoming) => { set((state) => {
    const previous = state.conversations[incoming.thread.id];
    if (previous && (previous.messages.length > incoming.messages.length || previous.thread.updatedAt > incoming.thread.updatedAt)) return state;
    // IPC replies and live events can cross. Preserve the more advanced reply.
    const previousById = previous !== undefined
      ? new Map(previous.messages.map((item) => [item.id, item]))
      : undefined;
    const messages = incoming.messages.map((message) => {
      const old = previousById?.get(message.id);
      if (old && message.status === 'streaming' && (old.status !== 'streaming' || old.content.length > message.content.length)) return old;
      // Preserve identical message object identity so memoized message rows skip re-rendering.
      if (old && old.content === message.content && old.status === message.status
        && old.error === message.error && old.agentId === message.agentId && old.model === message.model
        && old.attachments.length === message.attachments.length
        && (old.activity?.length ?? 0) === (message.activity?.length ?? 0)
        && old.status !== 'streaming') {
        return old;
      }
      return message;
    });
    // Avoid cloning and re-sorting the sidebar threads list on streaming chunks
    // when the thread metadata and ordering have not changed.
    const existingThread = state.threads.find((thread) => thread.id === incoming.thread.id);
    const threadUnchanged = existingThread !== undefined
      && existingThread.title === incoming.thread.title
      && existingThread.agentId === incoming.thread.agentId
      && existingThread.spaceId === incoming.thread.spaceId
      && existingThread.updatedAt === incoming.thread.updatedAt;
    return {
      conversations: { ...state.conversations, [incoming.thread.id]: { ...incoming, messages } },
      ...(threadUnchanged
        ? {}
        : { threads: [...state.threads.filter((thread) => thread.id !== incoming.thread.id), incoming.thread].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }),
    };
  }); },
  receiveDelta: (delta) => { set((state) => {
    const previous = state.conversations[delta.threadId];
    if (previous === undefined) return state;
    const index = previous.messages.findIndex((m) => m.id === delta.messageId);
    if (index === -1) return state;
    const existing = previous.messages[index]!;
    if (existing.status !== 'streaming') return state;
    if (existing.content.length > delta.content.length) return state;
    const updated = {
      ...existing,
      content: delta.content,
      activity: delta.activity,
      status: delta.status,
    };
    const messages = previous.messages.slice();
    messages[index] = updated;
    return {
      conversations: { ...state.conversations, [delta.threadId]: { ...previous, messages } },
    };
  }); },
}));
