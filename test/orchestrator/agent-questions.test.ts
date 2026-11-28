import { describe, expect, it } from 'vitest';
import type { AgentQuestionRequest } from '../../src/shared/domain';
import { AgentQuestionBroker } from '../../src/main/orchestrator/agent-questions';

describe('agent question broker', () => {
  it('parks a question until the user answers it', async () => {
    const seen: AgentQuestionRequest[] = [];
    const broker = new AgentQuestionBroker((request) => { seen.push(request); });
    const pending = broker.ask({ taskId: 'task-1', agent: 'Codex', questions: [{ id: 'q1', question: 'Which database?' }] });
    expect(broker.listPending()).toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: 'pending', agent: 'Codex' });
    expect(broker.answer(seen[0]!.id, { q1: ['Postgres'] })).toBe(true);
    await expect(pending).resolves.toEqual({ q1: ['Postgres'] });
    expect(broker.listPending()).toHaveLength(0);
    expect(broker.answer(seen[0]!.id, {})).toBe(false);
  });

  it('resolves with null when the task is cancelled or the caller aborts', async () => {
    const broker = new AgentQuestionBroker();
    const byTask = broker.ask({ taskId: 'task-2', agent: 'Codex', questions: [{ id: 'q1', question: 'Ok?' }] });
    broker.cancelTask('task-2');
    await expect(byTask).resolves.toBeNull();

    const controller = new AbortController();
    const bySignal = broker.ask({ taskId: 'task-3', agent: 'Codex', questions: [{ id: 'q1', question: 'Ok?' }] }, controller.signal);
    controller.abort();
    await expect(bySignal).resolves.toBeNull();
  });

  it('onAnswered receives answers, not cancellations', async () => {
    const seen: [AgentQuestionRequest, Record<string, string[]>][] = [];
    const broker = new AgentQuestionBroker(undefined, (request, answers) => { seen.push([request, answers]); });
    const answered = broker.ask({ taskId: 't1', agent: 'Codex', questions: [{ id: 'q1', question: 'Which database?' }] });
    const id = broker.listPending()[0]!.id;
    broker.answer(id, { q1: ['Postgres'] });
    await answered;
    expect(seen).toHaveLength(1);
    expect(seen[0]![0]).toMatchObject({ taskId: 't1', agent: 'Codex' });
    expect(seen[0]![1]).toEqual({ q1: ['Postgres'] });

    const cancelled = broker.ask({ taskId: 't2', agent: 'Codex', questions: [{ id: 'q1', question: 'Ok?' }] });
    broker.cancelTask('t2');
    await cancelled;
    expect(seen).toHaveLength(1);
  });

  it('a throwing onAnswered does not block the answer', async () => {
    const broker = new AgentQuestionBroker(undefined, () => { throw new Error('boom'); });
    const answered = broker.ask({ taskId: 't1', agent: 'Codex', questions: [{ id: 'q1', question: 'Ok?' }] });
    expect(broker.answer(broker.listPending()[0]!.id, { q1: ['y'] })).toBe(true);
    await expect(answered).resolves.toEqual({ q1: ['y'] });
  });
});
