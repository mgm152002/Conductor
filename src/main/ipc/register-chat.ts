import type { WebContents } from 'electron';
import type { ChatConversation, ChatStreamDelta } from '@shared/chat-contract';
import { CHAT_SCHEMAS } from '@shared/chat-contract';
import type { ChatService } from '../domain/chat-service';
import type { IpcRouter } from './router';

export function registerChatHandlers(
  router: IpcRouter,
  chat: ChatService,
  options: { onSend?: (input: Parameters<ChatService['send']>[0]) => Promise<ChatConversation> | ChatConversation | undefined } = {},
): void {
  router.handle('chat.list', CHAT_SCHEMAS['chat.list'], () => chat.list());
  router.handle('chat.get', CHAT_SCHEMAS['chat.get'], (_event, { threadId }) => chat.get(threadId));
  router.handle('chat.send', CHAT_SCHEMAS['chat.send'], async (_event, input) => {
    const delegated = await options.onSend?.(input);
    return delegated !== undefined ? delegated : chat.send(input);
  });
  router.handle('chat.cancel', CHAT_SCHEMAS['chat.cancel'], (_event, { threadId }) => chat.cancel(threadId));
  router.handle('chat.delete', CHAT_SCHEMAS['chat.delete'], (_event, { threadId }) => chat.delete(threadId));
  router.handle('chat.rename', CHAT_SCHEMAS['chat.rename'], (_event, { threadId, title }) => chat.rename(threadId, title));
  router.handle('chat.fork', CHAT_SCHEMAS['chat.fork'], (_event, { threadId, messageId }) => chat.fork(threadId, messageId));
  router.handle('chat.listSpaces', CHAT_SCHEMAS['chat.listSpaces'], () => chat.listSpaces());
  router.handle('chat.createSpace', CHAT_SCHEMAS['chat.createSpace'], (_event, { name }) => chat.createSpace(name));
  router.handle('chat.renameSpace', CHAT_SCHEMAS['chat.renameSpace'], (_event, { spaceId, name }) => chat.renameSpace(spaceId, name));
  router.handle('chat.deleteSpace', CHAT_SCHEMAS['chat.deleteSpace'], (_event, { spaceId }) => chat.deleteSpace(spaceId));
  router.handle('chat.setThreadSpace', CHAT_SCHEMAS['chat.setThreadSpace'], (_event, { threadId, spaceId }) => chat.setThreadSpace(threadId, spaceId));
  router.handle('chat.setSpaceIcon', CHAT_SCHEMAS['chat.setSpaceIcon'], (_event, { spaceId, icon }) => chat.setSpaceIcon(spaceId, icon));
  router.handle('chat.mem0Health', CHAT_SCHEMAS['chat.mem0Health'], () => chat.mem0Health());
  router.handle('chat.mem0Test', CHAT_SCHEMAS['chat.mem0Test'], (_event, input) => chat.mem0Test(input));
  router.handle('chat.mem0Configure', CHAT_SCHEMAS['chat.mem0Configure'], (_event, input) => chat.mem0Configure(input));
}

export class IpcChatEventEmitter {
  private getWebContents: () => WebContents | null = () => null;

  constructor(private readonly router: IpcRouter) {}

  setWebContentsResolver(resolver: () => WebContents | null): void {
    this.getWebContents = resolver;
  }

  emit(snapshot: ChatConversation): void {
    try {
      const target = this.getWebContents();
      if (target && !target.isDestroyed()) this.router.emit(target, 'chat.updated', snapshot);
    } catch { /* A closed renderer cannot fail a conversation. */ }
  }

  emitDelta(delta: ChatStreamDelta): void {
    try {
      const target = this.getWebContents();
      if (target && !target.isDestroyed()) this.router.emit(target, 'chat.delta', delta);
    } catch { /* A closed renderer cannot fail a conversation. */ }
  }
}
