import { describe, expect, it, vi } from 'vitest';
import { startInterview } from '@main/domain/working-style-interview';
import { INTERVIEW_MESSAGE } from '@shared/working-style';

const adapter = (id: string, available = true) => ({
  id, available, class: 'local_cli_agent', capabilities: [{ id: 'objective.fulfill' }],
});

function setup(adapters: ReturnType<typeof adapter>[]) {
  const send = vi.fn(async () => ({ thread: { id: 'thread-1' } }));
  const rename = vi.fn();
  const run = () => startInterview({
    registry: { listAdapters: () => adapters } as never,
    chat: { send, rename } as never,
  });
  return { send, rename, run };
}

describe('startInterview', () => {
  it('uses the chat default agent when it can ask questions', async () => {
    const s = setup([adapter('claude-code'), adapter('opencode')]);
    expect(await s.run()).toEqual({ threadId: 'thread-1' });
    expect(s.send).toHaveBeenCalledWith({ content: INTERVIEW_MESSAGE, agentId: 'opencode' });
    expect(s.rename).toHaveBeenCalledWith('thread-1', 'Getting to know how you work');
  });

  it('skips unavailable agents and agents that cannot ask', async () => {
    const s = setup([adapter('gemini'), adapter('kiro'), adapter('codex', false), adapter('opencode', false)]);
    await s.run();
    expect(s.send).toHaveBeenCalledWith({ content: INTERVIEW_MESSAGE, agentId: 'kiro' });
  });

  it('throws when no capable agent is available', async () => {
    const s = setup([adapter('gemini'), adapter('codex', false)]);
    await expect(s.run()).rejects.toThrow('No agent that can ask questions is available');
    expect(s.send).not.toHaveBeenCalled();
  });

  it('warns but still returns the thread when renaming fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const s = setup([adapter('codex')]);
    s.rename.mockImplementation(() => { throw new Error('no such thread'); });
    expect(await s.run()).toEqual({ threadId: 'thread-1' });
    expect(warn).toHaveBeenCalledWith('[working-style] could not title the interview chat', expect.any(Error));
    warn.mockRestore();
  });
});
