import { randomUUID } from 'node:crypto';
import type { Registry } from '../registry/registry';
import { responseText } from '../adapters/objective-cli-adapter';

export interface ReadOnlyAgentInput {
  agentId: string;
  model?: string;
  objective: string;
  guidance: string;
  sandboxPath: string;
  /** Prefix for the synthetic task id and step id (e.g. "learning"). */
  idPrefix: string;
}

/**
 * Runs a user-approved agent read-only, conversation-only, in a sandbox and
 * returns its reply text. Throws if the agent is unavailable or the run fails
 * (the session is cancelled on any error).
 */
export async function runReadOnlyAgent(registry: Registry, input: ReadOnlyAgentInput): Promise<string> {
  const record = registry.listAdapters().find((a) => a.id === input.agentId);
  if (record === undefined || !record.available) throw new Error(`Approved learning LLM ${input.agentId} is not available`);
  const adapter = registry.resolve(input.agentId);
  const handle = await adapter.start({
    objective: input.objective,
    description: 'Read-only analysis; reply only with the requested block.',
    guidance: input.guidance,
    taskId: `${input.idPrefix}-${randomUUID()}`,
    stepId: `${input.idPrefix}-analysis`,
    rootPath: input.sandboxPath,
    mode: 'read_only',
    conversationOnly: true,
    ...(input.model !== undefined ? { models: { [input.agentId]: input.model } } : {}),
  });
  let text = '';
  try {
    for await (const event of adapter.stream(handle)) {
      if (event.kind === 'stdout' && typeof event.data === 'string') {
        const chunk = adapter.record.id === 'codex' ? responseText(event.data) : event.data;
        text = text === '' || chunk === text || chunk.startsWith(text) ? chunk || text : `${text}\n${chunk}`;
      }
      if (event.kind === 'log') {
        const data = event.data as { kind?: unknown; message?: unknown } | null;
        if (data?.kind === 'reply' && typeof data.message === 'string') text = data.message;
      }
    }
    const result = await adapter.await(handle);
    if (typeof result.output === 'string' && result.output.trim() !== '') text = adapter.record.id === 'codex' ? responseText(result.output) || text : result.output;
    if (result.status !== 'succeeded') throw new Error(result.error ?? 'Learning LLM run failed');
  } catch (error) {
    await adapter.cancel(handle).catch(() => undefined);
    throw error;
  }
  return text;
}
