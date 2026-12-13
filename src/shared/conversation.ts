import { z } from 'zod';
import { AttachmentIdsSchema } from './attachments';

// Composer and conversation features: editing an earlier prompt (rewind),
// session commands (/compact, /clear, /restart), conductor://prompt links and
// dictation. Request schemas are merged into the IPC allowlist; the helpers
// below are pure so both processes (and tests) share them.

const uuid = z.uuid();
const agentId = z.string().trim().regex(/^[\w:.-]{1,200}$/);
const runChoice = z.object({
  model: z.string().regex(/^[\w./:@-]{1,100}$/).optional(),
  effort: z.string().regex(/^[a-z]{2,12}$/).optional(),
});

// ---- Session commands ----

export const SESSION_COMMANDS = ['compact', 'clear', 'restart'] as const;
export type SessionCommand = (typeof SESSION_COMMANDS)[number];

export const SESSION_COMMAND_DESCRIPTIONS: Record<SessionCommand, string> = {
  compact: 'Summarize the conversation and continue in a fresh agent session',
  clear: 'Start a fresh agent session; earlier messages stay visible',
  restart: 'Stop the agent process for this thread and run the message again',
};

/**
 * Agents that can compact their own provider session. Every current adapter
 * starts one process per turn and keeps no session open between turns, so
 * none can; /compact then summarizes and seeds a fresh session instead.
 */
export const NATIVE_COMPACT_AGENTS: ReadonlySet<string> = new Set<string>();

/** Which session commands the agent's adapter supports. Remote agents run elsewhere, so they cannot be restarted from here. */
export function sessionCommandsFor(agent: { id: string; remote?: boolean } | undefined): { name: SessionCommand; description: string }[] {
  if (agent === undefined) return [];
  const names: SessionCommand[] = agent.remote === true ? ['compact', 'clear'] : ['compact', 'clear', 'restart'];
  return names.map((name) => ({ name, description: SESSION_COMMAND_DESCRIPTIONS[name] }));
}

/** `/compact`, `/clear` or `/restart` typed alone in the box. */
export function parseSessionCommand(text: string): SessionCommand | undefined {
  const match = /^\/(compact|clear|restart)\s*$/.exec(text.trim());
  return match ? (match[1] as SessionCommand) : undefined;
}

/** The instruction sent for /compact when the agent cannot compact natively. */
export const COMPACT_PROMPT = '/compact: Summarize this conversation so far for a fresh session that will not see the earlier messages. '
  + 'Keep the goal, decisions made, the current state of the work (files changed, commands that matter), open questions and next steps. '
  + 'Reply with the summary only, without making any changes.';

// ---- Prompt links: conductor://prompt?text=&project=&model=&pr= ----

export const PROMPT_LINK_SCHEME = 'conductor';
export const PROMPT_LINK_LIMITS = { url: 32_768, text: 8_000, project: 200, model: 200 } as const;

export interface PromptLink {
  text: string;
  /** Project id or name. */
  project?: string;
  /** Agent id, `agent/model`, or a model id. */
  model?: string;
  /** Pull request number in the project. */
  pr?: number;
}

// eslint-disable-next-line no-control-regex -- strips control characters
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
// eslint-disable-next-line no-control-regex -- detects control characters
const ANY_CONTROL = /[\u0000-\u001f\u007f]/;

/** Parse and validate a prompt link. Returns null for anything that is not a well-formed prompt link. */
export function parsePromptLink(raw: string): PromptLink | null {
  if (typeof raw !== 'string' || raw.length > PROMPT_LINK_LIMITS.url) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== `${PROMPT_LINK_SCHEME}:` || url.hostname !== 'prompt' || (url.pathname !== '' && url.pathname !== '/')) return null;
  if (url.username || url.password || url.port) return null;
  const known = new Set(['text', 'project', 'model', 'pr']);
  for (const key of url.searchParams.keys()) if (!known.has(key)) return null;
  for (const key of known) if (url.searchParams.getAll(key).length > 1) return null;
  const text = (url.searchParams.get('text') ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();
  if (text === '' || text.length > PROMPT_LINK_LIMITS.text) return null;
  const link: PromptLink = { text };
  const project = url.searchParams.get('project')?.trim();
  if (project) {
    if (project.length > PROMPT_LINK_LIMITS.project || ANY_CONTROL.test(project)) return null;
    link.project = project;
  }
  const model = url.searchParams.get('model')?.trim();
  if (model) {
    if (model.length > PROMPT_LINK_LIMITS.model || !/^[\w./:@-]+$/.test(model)) return null;
    link.model = model;
  }
  const pr = url.searchParams.get('pr')?.trim();
  if (pr) {
    if (!/^[1-9]\d{0,6}$/.test(pr)) return null;
    link.pr = Number(pr);
  }
  return link;
}

/** Build a prompt link (text is truncated to the accepted limit). */
export function promptLinkUrl(link: PromptLink): string {
  const params = new URLSearchParams();
  params.set('text', link.text.slice(0, PROMPT_LINK_LIMITS.text));
  if (link.project) params.set('project', link.project.slice(0, PROMPT_LINK_LIMITS.project));
  if (link.model) params.set('model', link.model);
  if (link.pr !== undefined) params.set('pr', String(link.pr));
  return `${PROMPT_LINK_SCHEME}://prompt?${params.toString().replace(/\+/g, '%20')}`;
}

/** The prompt link among command-line arguments (second instance, cold start on Windows/Linux). */
export function promptLinkFromArgv(argv: readonly string[]): string | undefined {
  return argv.find((arg) => arg.startsWith(`${PROMPT_LINK_SCHEME}://prompt`));
}

// ---- Dictation ----

/** Raw audio accepted per transcription (the IPC payload limit is 1 MiB). */
export const MAX_DICTATION_AUDIO_BYTES = 960 * 1024;
export const DICTATION_SETTINGS_KEY = 'dictation.config';
export const DICTATION_SECRET_OWNER = 'dictation';
export const DICTATION_MIME_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav'] as const;

/** https, or plain http to this machine (a local Whisper server). Never credentials in the URL. */
export function validTranscriptionEndpoint(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export const DictationConfigSchema = z.object({
  endpoint: z.string().trim().max(2048).refine(validTranscriptionEndpoint, 'Use an https:// endpoint (or http://localhost)'),
  model: z.string().trim().regex(/^[\w./:@-]{1,100}$/),
  /** ISO 639-1 code such as `en` or `pt-BR`; empty lets the service detect it. */
  language: z.string().trim().regex(/^(?:[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)?$/),
  /** Names and terms the transcriber should spell this way (sent as its prompt). */
  words: z.array(z.string().trim().min(1).max(60)).max(200),
});
export type DictationConfig = z.infer<typeof DictationConfigSchema>;

export interface DictationStatus extends DictationConfig {
  /** An API key is stored (the value is never returned). */
  hasKey: boolean;
  configured: boolean;
}

export const DEFAULT_DICTATION_CONFIG: DictationConfig = {
  endpoint: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1', language: '', words: [],
};

/** The transcription prompt: the custom dictionary, bounded to what Whisper-style APIs read. */
export function dictationPrompt(words: readonly string[]): string {
  const unique = [...new Set(words.map((word) => word.trim()).filter(Boolean))];
  let prompt = '';
  for (const word of unique) {
    const next = prompt === '' ? word : `${prompt}, ${word}`;
    if (next.length > 800) break;
    prompt = next;
  }
  return prompt;
}

// ---- IPC request schemas ----

export const CONVERSATION_SCHEMAS = {
  /** Edit an earlier prompt: supersede it and every later turn, then run the edit as the next turn. */
  'task.rewind': z.object({
    taskId: uuid,
    objective: z.string().trim().min(1).max(10_000),
    restoreFiles: z.boolean(),
    /** Required when restoring files; the renderer sends it only after the user confirms. */
    confirmed: z.literal(true).optional(),
    agentId: agentId.optional(),
    runOptions: z.object({ main: runChoice.optional() }).optional(),
    attachmentIds: AttachmentIdsSchema.optional(),
  }).refine((input) => !input.restoreFiles || input.confirmed === true, 'Confirm restoring files first.'),
  /** Whether files can be restored to the snapshot taken when this turn started. */
  'task.restorable': z.object({ taskId: uuid }),
  'task.session': z.object({ taskId: uuid, command: z.enum(SESSION_COMMANDS) }),
  'prompt.pending': z.object({}),
  'dictation.status': z.object({}),
  'dictation.configure': DictationConfigSchema.extend({
    apiKey: z.string().trim().min(1).max(4096).optional(),
    removeKey: z.boolean().optional(),
  }),
  'dictation.microphone': z.object({}),
  'dictation.transcribe': z.object({
    audio: z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength > 0 && bytes.byteLength <= MAX_DICTATION_AUDIO_BYTES, 'The recording is too long. Keep dictation under about two minutes.'),
    mimeType: z.enum(DICTATION_MIME_TYPES),
  }),
};

export type ConversationInput<K extends keyof typeof CONVERSATION_SCHEMAS> = z.infer<(typeof CONVERSATION_SCHEMAS)[K]>;

export interface SessionCommandResult { notice: string; taskId?: string }
export interface Restorable { available: boolean; reason?: string }

export interface ConversationBridge {
  rewind(input: ConversationInput<'task.rewind'>): Promise<import('./domain').Task>;
  restorable(taskId: string): Promise<Restorable>;
  session(taskId: string, command: SessionCommand): Promise<SessionCommandResult>;
  pendingPromptLink(): Promise<PromptLink | null>;
  dictation: {
    status(): Promise<DictationStatus>;
    configure(input: ConversationInput<'dictation.configure'>): Promise<DictationStatus>;
    microphone(): Promise<boolean>;
    transcribe(audio: Uint8Array, mimeType: (typeof DICTATION_MIME_TYPES)[number]): Promise<string>;
  };
}
