import { compareAgentPreference } from '@shared/agent-preference';
import { INTERVIEW_MESSAGE, QUESTION_CAPABLE_AGENTS } from '@shared/working-style';
import type { Registry } from '../registry/registry';
import type { ChatService } from './chat-service';

export const INTERVIEW_THREAD_TITLE = 'Getting to know how you work';

export interface InterviewDeps {
  registry: Pick<Registry, 'listAdapters'>;
  chat: Pick<ChatService, 'send' | 'rename'>;
}

/**
 * Start the "Getting to know how you work" chat. Prefers the agent casual chat
 * would use by default (the same eligibility and ordering as ChatService), when
 * it can ask questions; otherwise the first available capable agent.
 */
export async function startInterview(deps: InterviewDeps): Promise<{ threadId: string }> {
  const available = deps.registry.listAdapters()
    .filter((a) => a.available && a.class === 'local_cli_agent' && a.capabilities.some((c) => c.id === 'objective.fulfill'))
    .map((a) => a.id)
    .sort(compareAgentPreference);
  const chatDefault = available[0];
  const agentId = chatDefault !== undefined && QUESTION_CAPABLE_AGENTS.has(chatDefault)
    ? chatDefault
    : [...QUESTION_CAPABLE_AGENTS].find((id) => available.includes(id));
  if (agentId === undefined) throw new Error('No agent that can ask questions is available');
  const conversation = await deps.chat.send({ content: INTERVIEW_MESSAGE, agentId });
  const threadId = conversation.thread.id;
  try { deps.chat.rename(threadId, INTERVIEW_THREAD_TITLE); } catch (err) {
    // The chat already started; the title is cosmetic.
    console.warn('[working-style] could not title the interview chat', err);
  }
  return { threadId };
}
