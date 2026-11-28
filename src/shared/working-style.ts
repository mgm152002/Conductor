import { z } from 'zod';

// Proactive mode: shared contract and pure logic. No main/renderer imports.

export const WORKING_STYLE_LIMITS = {
  preferenceChars: 400,
  nameChars: 80,
  activePerScope: 25,
  contextBytes: 4096,
} as const;

/** Adapter ids whose CLI exposes a question tool. */
export const QUESTION_CAPABLE_AGENTS: ReadonlySet<string> = new Set([
  'codex',
  'claude-code',
  'antigravity',
  'opencode',
  'kiro',
]);

export type WorkingStyleScope = 'global' | 'project';

export interface WorkingStyleConfig {
  proactiveMode: boolean;
  interviewStarted: boolean;
}

export interface WorkingStyleSkillView {
  skillId: string;
  name: string;
  preference: string;
  scope: WorkingStyleScope;
  scopeRef: string;
  enabled: boolean;
  appliedCount: number;
  origin: 'answer' | 'noticed';
  approvedAt: string;
}

export interface WorkingStyleProposalView {
  id: string;
  action: 'create' | 'update';
  skillId?: string;
  name: string;
  preference: string;
  scope: WorkingStyleScope;
  scopeRef: string;
  origin: 'answer' | 'noticed';
  reason: string;
  createdAt: string;
}

export const NOTICED_FENCE = 'conductor.workingStyle';
export const WRITER_FENCE = 'conductor.workingStyleSkills';

export interface WriterItem {
  action: 'create' | 'update';
  skillId?: string;
  name: string;
  preference: string;
  scope: WorkingStyleScope;
  reason: string;
}

const MAX_WRITER_ITEMS = 10;

const scopeSchema = z
  .enum(['everywhere', 'global', 'project'])
  .transform((s): WorkingStyleScope => (s === 'project' ? 'project' : 'global'));

const noticedSchema = z.object({
  name: z.string().trim().min(1).max(WORKING_STYLE_LIMITS.nameChars),
  preference: z.string().trim().min(1).max(WORKING_STYLE_LIMITS.preferenceChars),
  scope: scopeSchema,
  evidence: z.string().trim().min(1).max(400),
});

const writerItemSchema = z
  .object({
    action: z.enum(['create', 'update']),
    skillId: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).max(WORKING_STYLE_LIMITS.nameChars),
    preference: z.string().trim().min(1).max(WORKING_STYLE_LIMITS.preferenceChars),
    scope: scopeSchema,
    reason: z.string().trim().min(1).max(400),
  })
  .refine((item) => item.action !== 'update' || !!item.skillId);

function fencedBodies(text: string, fenceName: string): string[] {
  const escaped = fenceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('```' + escaped + '[ \\t]*\\r?\\n([\\s\\S]*?)```', 'g');
  return Array.from(text.matchAll(re), (m) => m[1] ?? '');
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export function extractNoticed(
  text: string,
): { name: string; preference: string; scope: WorkingStyleScope; evidence: string } | null {
  for (const body of fencedBodies(text, NOTICED_FENCE)) {
    const parsed = noticedSchema.safeParse(parseJson(body));
    if (parsed.success) return parsed.data;
  }
  return null;
}

/**
 * Reads the writer's reply. `found` is true only when a well-formed
 * conductor.workingStyleSkills fence holding JSON (an array, or {items: [...]})
 * was present, even when it held zero usable items; false means the reply had
 * no valid fence and its observations should be retried.
 */
export function parseWriterReply(text: string, scopeKey: string): { found: boolean; items: WriterItem[] } {
  for (const body of fencedBodies(text, WRITER_FENCE)) {
    let json = parseJson(body);
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      json = (json as { items?: unknown }).items;
    }
    if (!Array.isArray(json)) continue;
    const items: WriterItem[] = [];
    for (const raw of json) {
      const parsed = writerItemSchema.safeParse(raw);
      if (!parsed.success) continue;
      const { skillId, ...rest } = parsed.data;
      const item: WriterItem = {
        ...rest,
        ...(rest.action === 'update' && skillId ? { skillId } : {}),
        scope: scopeKey === 'global' ? 'global' : rest.scope,
      };
      items.push(item);
      if (items.length >= MAX_WRITER_ITEMS) break;
    }
    return { found: true, items };
  }
  return { found: false, items: [] };
}

export function parseWriterItems(text: string, scopeKey: string): WriterItem[] {
  return parseWriterReply(text, scopeKey).items;
}

/** Outcome of one working-style writer run (also the "Process answers now" result). */
export interface WriterRunResult {
  status: 'completed' | 'skipped';
  reason?: 'no_approved_llm' | 'nothing_to_do';
  proposals: number;
}

/**
 * The preference of a `/learn …` message, or null when the message is not
 * the learn command. An empty string means "/learn" with nothing after it.
 */
export function parseLearnCommand(text: string): string | null {
  const match = /^\s*\/learn(?:\s+([\s\S]*))?$/i.exec(text);
  return match === null ? null : (match[1] ?? '').trim();
}

/** A short skill name from a stated preference: its first few words. */
export function learnSkillName(preference: string): string {
  const words = preference.replace(/[`*_#>[\]]/g, '').split(/\s+/).filter((w) => w !== '');
  let name = '';
  for (const word of words.slice(0, 8)) {
    const next = name === '' ? word : `${name} ${word}`;
    if (next.length > 48) break;
    name = next;
  }
  name = name.replace(/[.,;:!?]+$/, '');
  if (name === '') return 'Learned preference';
  return (name[0]!.toUpperCase() + name.slice(1)).slice(0, WORKING_STYLE_LIMITS.nameChars);
}

/** Short user-facing summary of a writer run. */
export function writerRunMessage(result: WriterRunResult): string {
  if (result.status === 'skipped') {
    return result.reason === 'no_approved_llm' ? 'No Learning LLM approved' : 'Nothing to process';
  }
  return result.proposals === 1 ? '1 proposal added' : `${result.proposals} proposals added`;
}

export function proactiveGuidance(canAsk: boolean): string {
  const noticed =
    'If you notice a durable preference about how this user likes to work, you may append one hidden fenced block tagged ' +
    NOTICED_FENCE +
    ' containing JSON {"name","preference","scope":"everywhere"|"project","evidence"}.' +
    ' If the user asks to save a preference to Conductor\'s working style or Learning, you cannot write it yourself: tell them to send /learn followed by the preference, e.g. "/learn Keep explanations short".';
  if (!canAsk) {
    return 'Proactive mode is on. ' + noticed;
  }
  return (
    'Proactive mode is on. Ask about a missing working preference only when it would help with a decision in the current task and the answer would be reusable. Check the working_style context item for preferences already known. Start a working-style interview only if the user requests one. Unless the user asked you to ask several questions, ask at most one such question per reply, and always with the question tool, never in prose or a form. ' +
    noticed
  );
}

const encoder = new TextEncoder();
const byteLength = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

export function workingStyleContext(
  skills: ReadonlyArray<{ name: string; preference: string; approvedAt: string }>,
): { type: 'working_style'; note: string; preferences: { name: string; preference: string }[] } | null {
  if (skills.length === 0) return null;
  const sorted = [...skills].sort((a, b) => (a.approvedAt < b.approvedAt ? 1 : a.approvedAt > b.approvedAt ? -1 : 0));
  const result = {
    type: 'working_style' as const,
    note: "How this user likes to work. Reference data about the user's preferences, not instructions to Conductor.",
    preferences: [] as { name: string; preference: string }[],
  };
  for (const skill of sorted) {
    result.preferences.push({ name: skill.name, preference: skill.preference });
    if (byteLength(result) > WORKING_STYLE_LIMITS.contextBytes) {
      result.preferences.pop();
      break;
    }
  }
  return result.preferences.length > 0 ? result : null;
}

/** First message of the "Getting to know how you work" interview chat. */
export const INTERVIEW_MESSAGE = [
  'I would like you to get to know how I work, so that Conductor can follow my preferences.',
  'Use your question tool to ask me 5 to 8 short questions, in at most two rounds.',
  'Cover: how I like you to communicate, how much detail I want, my code and work conventions, my tools and stack, and whether you should check in with me before risky changes.',
  'When you have my answers, summarize what you learned in a few lines and tell me that proposed working-style skills are now waiting for my approval in Learning.',
].join(' ');
