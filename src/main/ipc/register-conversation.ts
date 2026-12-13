import { CONVERSATION_SCHEMAS as C } from '@shared/conversation';
import { parseRunOptions } from '../agents/run-resolver';
import type { DictationService } from '../domain/dictation-service';
import type { ConversationControl } from '../orchestrator/conversation-control';
import type { IpcRouter } from './router';

// IPC for edit-and-rewind, session commands and dictation. Desktop-only
// channels (microphone access, prompt links) are registered in main/index.ts.

export function registerConversationHandlers(deps: { router: IpcRouter; conversation: ConversationControl; dictation: DictationService }): void {
  const { router, conversation, dictation } = deps;
  router.handle('task.rewind', C['task.rewind'], (_e, i) => conversation.rewind({
    taskId: i.taskId, objective: i.objective, restoreFiles: i.restoreFiles,
    ...(i.agentId !== undefined ? { agentId: i.agentId } : {}),
    ...(i.runOptions !== undefined ? { runOptions: parseRunOptions(i.runOptions) } : {}),
    ...(i.attachmentIds !== undefined ? { attachmentIds: i.attachmentIds } : {}),
  }));
  router.handle('task.restorable', C['task.restorable'], (_e, i) => conversation.restorable(i.taskId));
  router.handle('task.session', C['task.session'], (_e, i) => conversation.session(i.taskId, i.command));
  const local = { localOnly: true };
  router.handle('dictation.status', C['dictation.status'], () => dictation.status(), local);
  router.handle('dictation.configure', C['dictation.configure'], (_e, i) => dictation.configure(i), local);
  router.handle('dictation.transcribe', C['dictation.transcribe'], (_e, i) => dictation.transcribe(i.audio, i.mimeType), local);
}
