import type { TaskEvent } from './domain';
import type { ContextUsage } from './task-view';

// Context-window usage, normalized across agent CLIs. Adapters emit it as a
// `log` stream event `{ context: { usedTokens, windowTokens? } }`; the task
// view and the renderer read the latest one.

export interface ContextSample {
  usedTokens: number;
  windowTokens?: number;
}

const MAX_TOKENS = 100_000_000;
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_TOKENS ? Math.round(value) : undefined;

/** Build a sample from raw numbers; undefined unless `used` is a valid count. */
export function contextSample(used: unknown, window?: unknown): ContextSample | undefined {
  const usedTokens = count(used);
  if (usedTokens === undefined) return undefined;
  const windowTokens = count(window);
  return { usedTokens, ...(windowTokens !== undefined && windowTokens > 0 ? { windowTokens } : {}) };
}

/** The context sample a stream event's data carries, if any. */
export function contextFromData(data: unknown): ContextSample | undefined {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const context = (data as Record<string, unknown>)['context'];
  if (context === null || typeof context !== 'object' || Array.isArray(context)) return undefined;
  const raw = context as Record<string, unknown>;
  return contextSample(raw['usedTokens'], raw['windowTokens']);
}

/** The context usage a persisted stream task event carries, if any. */
export function contextFromEvent(event: Pick<TaskEvent, 'kind' | 'payload' | 'createdAt'>): ContextUsage | undefined {
  if (event.kind !== 'stream') return undefined;
  const payload = event.payload as Record<string, unknown> | null;
  if (payload === null || typeof payload !== 'object' || payload['kind'] !== 'log') return undefined;
  const sample = contextFromData(payload['data']);
  if (sample === undefined) return undefined;
  const at = typeof payload['at'] === 'string' ? payload['at'] : event.createdAt;
  return { ...sample, at };
}

/** The newest context usage: from live events when present, else the stored value. */
export function latestContextUsage(details: { events: readonly Pick<TaskEvent, 'kind' | 'payload' | 'createdAt'>[]; context?: ContextUsage | undefined }): ContextUsage | undefined {
  for (let i = details.events.length - 1; i >= 0; i -= 1) {
    const usage = contextFromEvent(details.events[i]!);
    if (usage !== undefined) {
      // Keep a window size learned earlier when a later report omits it.
      const windowTokens = usage.windowTokens ?? details.context?.windowTokens;
      return { ...details.context, ...usage, ...(windowTokens !== undefined ? { windowTokens } : {}) };
    }
  }
  return details.context;
}

/** Percent of the window used (0–100), or undefined when the window size is unknown. */
export function contextPercent(usage: Pick<ContextUsage, 'usedTokens' | 'windowTokens'> | undefined): number | undefined {
  if (usage?.windowTokens === undefined || usage.windowTokens <= 0) return undefined;
  return Math.min(100, Math.max(0, (usage.usedTokens / usage.windowTokens) * 100));
}

/**
 * Fallback context-window size for well-known model families when neither the
 * CLI nor the models.dev catalogue reported one (e.g. offline or newly released
 * variants). Always prefer a CLI-reported or catalogue value over this.
 */
export function knownContextWindow(model: string | undefined, adapterId?: string): number | undefined {
  const clean = model?.trim().toLowerCase().replace(/^models\//, '') ?? '';
  if (clean !== '') {
    if (/(?:^|\/)gemini(?:[-.]|$)/.test(clean)) return 1_000_000;
    if (/(?:^|\/)(?:claude|haiku|sonnet|opus)(?:[-.]|$)/.test(clean)) return 200_000;
    if (/(?:^|\/)(?:gpt-5|gpt-6)/.test(clean)) return 272_000;
    if (/(?:^|\/)(?:gpt-4\.1|gpt-4o|o3|o4)/.test(clean)) return 200_000;
  }
  if (adapterId === 'antigravity') return 1_000_000;
  if (adapterId === 'claude-code') return 200_000;
  return undefined;
}
