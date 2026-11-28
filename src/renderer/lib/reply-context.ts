import { createContext, useContext } from 'react';

/**
 * Sends a message as the user's next turn in the conversation the reply
 * belongs to. Provided by the chat surfaces (task threads and casual chat);
 * anywhere else (flows, file previews) it is null and interactive agent UI
 * renders read-only.
 */
export type ReplySender = (text: string) => Promise<void>;

export const ReplyContext = createContext<ReplySender | null>(null);

export const useReplySender = (): ReplySender | null => useContext(ReplyContext);
