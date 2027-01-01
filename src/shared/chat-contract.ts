import { z } from 'zod';
import { AttachmentIdsSchema, type AttachmentRef } from './attachments';
import type { AgentTaskItem } from './agent-tasks';
import { IconDataUrl } from './icon-contract';
import type { ContextUsage } from './task-view';

export interface ChatThread {
  id: string;
  title: string;
  agentId: string;
  createdAt: string;
  updatedAt: string;
  /** Space this personal chat belongs to, or null/undefined when ungrouped. Chats in one space share context. */
  spaceId?: string | null;
}

/** A named group of personal chats ("Space"). Chats in a space share context with each other. */
export interface ChatSpace {
  id: string;
  name: string;
  /** Custom icon as a data URL (generated SVG or uploaded image); absent/null shows the default space mark. */
  icon?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Number of chats currently in the space. */
  threadCount: number;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'complete' | 'streaming' | 'failed' | 'cancelled';
  createdAt: string;
  attachments: AttachmentRef[];
  /** Agent CLI that produced this reply (assistant messages), for handoff display. */
  agentId?: string;
  /** Model that produced this reply, when the run resolved one. */
  model?: string;
  /** Durable reasoning/tool activity emitted while the assistant produced this reply. */
  activity?: ChatActivity[];
  error?: string;
}

/** A switch of CLI and/or model, shown as a divider in the answer space. */
export interface ChatHandoff {
  fromAgentId?: string;
  fromAgent?: string;
  toAgentId: string;
  toAgent: string;
  fromModel?: string;
  toModel?: string;
  /** Why the switch happened, e.g. the failure that triggered a fallback. */
  reason?: string;
}

export type ChatActivityStatus = 'neutral' | 'running' | 'completed' | 'failed';

export interface ChatActivity {
  screenshots?:string[];
  imagePath?:string;
  id: string;
  /** Stable provider tool id; start/completion updates share this key. */
  key?: string;
  label: string;
  kind: string;
  detail?: string;
  status: ChatActivityStatus;
  source?: string;
  createdAt: string;
  /**
   * Characters of the reply that preceded this activity, so the renderer
   * can interleave prose and work chronologically instead of grouping all
   * activity above the reply. Absent on messages recorded before this field.
   */
  contentOffset?: number;
  /** Set when `kind` is `handoff`: the CLI/model switch this entry records. */
  handoff?: ChatHandoff;
  /** Structured task/checklist items when an agent creates or updates tasks. */
  tasks?: AgentTaskItem[];
}

export interface ChatConversation {
  thread: ChatThread;
  messages: ChatMessage[];
  /** Latest context-window usage reported for this chat thread, if any. */
  context?: ContextUsage;
}

/** Lightweight streaming update for a single in-flight chat message. */
export interface ChatStreamDelta {
  threadId: string;
  messageId: string;
  content: string;
  activity: ChatActivity[];
  status: ChatMessage['status'];
}

const ChatRunChoice = z.object({
  model: z.string().regex(/^[\w./:@-]{1,100}$/).optional(),
  effort: z.string().regex(/^[a-z]{2,12}$/).optional(),
}).strict();

export const ChatSendRequest = z.object({
  threadId: z.string().uuid().optional(),
  /** Space for a newly created thread (ignored once the thread exists, except an explicit move). */
  spaceId: z.string().uuid().optional(),
  content: z.string().trim().min(1).max(10_000),
  agentId: z.string().trim().regex(/^[\w:.-]{1,200}$/).optional(),
  /** Model and reasoning effort for this reply. Omitted fields mean Auto. */
  runOptions: ChatRunChoice.optional(),
  /** Ids of attachments already ingested by the main process (max 10). */
  attachments: AttachmentIdsSchema.optional(),
}).strict();

export type ChatSendInput = z.infer<typeof ChatSendRequest>;

/** A Mem0 service address and API key (the key is write-only: never returned). */
export const Mem0ConnectionInput = z.object({
  url: z.string().trim().min(1).max(2048),
  apiKey: z.string().trim().min(1).max(512),
}).strict();

/** Whether the configured Mem0 connection can read from the service. */
export interface Mem0Health {
  reachable: boolean;
  /** A human-readable reason when `reachable` is false. */
  detail?: string;
  /** When the check ran (ISO-8601). */
  checkedAt: string;
}

/** A user-chosen thread title: non-blank and short enough for the sidebar. */
export const ThreadTitle = z.string().trim().min(1).max(120);

/** A user-chosen Space name: same shape as a thread title. */
export const SpaceName = ThreadTitle;

export const CHAT_SCHEMAS = {
  'chat.list': z.void(),
  'chat.get': z.object({ threadId: z.string().uuid() }).strict(),
  'chat.send': ChatSendRequest,
  'chat.cancel': z.object({ threadId: z.string().uuid() }).strict(),
  'chat.delete': z.object({ threadId: z.string().uuid() }).strict(),
  'chat.rename': z.object({ threadId: z.string().uuid(), title: ThreadTitle }).strict(),
  'chat.fork': z.object({ threadId: z.string().uuid(), messageId: z.string().uuid() }).strict(),
  'chat.listSpaces': z.void(),
  'chat.createSpace': z.object({ name: SpaceName }).strict(),
  'chat.renameSpace': z.object({ spaceId: z.string().uuid(), name: SpaceName }).strict(),
  'chat.deleteSpace': z.object({ spaceId: z.string().uuid() }).strict(),
  'chat.setSpaceIcon': z.object({ spaceId: z.string().uuid(), icon: IconDataUrl.nullable() }).strict(),
  'chat.setThreadSpace': z.object({ threadId: z.string().uuid(), spaceId: z.string().uuid().nullable() }).strict(),
  'chat.mem0Health': z.void(),
  'chat.mem0Test': Mem0ConnectionInput,
  'chat.mem0Configure': Mem0ConnectionInput,
} as const;

export interface ChatBridge {
  list(): Promise<ChatThread[]>;
  get(threadId: string): Promise<ChatConversation>;
  send(input: ChatSendInput): Promise<ChatConversation>;
  cancel(threadId: string): Promise<void>;
  delete(threadId: string): Promise<void>;
  /** Rename a chat thread; resolves to the updated thread. */
  rename(threadId: string, title: string): Promise<ChatThread>;
  /** Copy a chat up to and including one of its messages into a new chat; resolves to the new chat. */
  fork(threadId: string, messageId: string): Promise<ChatConversation>;
  /** Spaces (groups of personal chats that share context), most recently updated first. */
  listSpaces(): Promise<ChatSpace[]>;
  createSpace(name: string): Promise<ChatSpace>;
  renameSpace(spaceId: string, name: string): Promise<ChatSpace>;
  /** Delete a space; its chats become ungrouped and are not deleted. */
  deleteSpace(spaceId: string): Promise<void>;
  /** Set (or clear, with null) a space's custom icon data URL. */
  setSpaceIcon(spaceId: string, icon: string | null): Promise<ChatSpace>;
  /** Move a chat into a space, or out of any space with `null`; resolves to the updated thread. */
  setThreadSpace(threadId: string, spaceId: string | null): Promise<ChatThread>;
  /** Check whether the configured Mem0 connection can read from the service. */
  mem0Health(): Promise<Mem0Health>;
  /** Verify a Mem0 URL + API key without saving them. */
  mem0Test(input: { url: string; apiKey: string }): Promise<{ ok: boolean; detail?: string }>;
  /** Verify, save and switch to a Mem0 connection; resolves to the new health. */
  mem0Configure(input: { url: string; apiKey: string }): Promise<Mem0Health>;
}
