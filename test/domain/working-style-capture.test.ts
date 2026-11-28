import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentQuestion } from '@shared/domain';
import {
  answerObservationPayload,
  answerScopeKey,
  captureFinishedTask,
  composeStepWorkingStyle,
  isWatchedStep,
  recordAnsweredQuestion,
  safeWorkingStyleRunInput,
} from '@main/domain/working-style-capture';
import { MCP_ELICITATION_QUESTION_ID } from '@main/adapters/question-tools';
import type { WorkingStyleService } from '@main/domain/working-style-service';

const detail: AgentQuestion = {
  id: 'q1', question: 'How much detail?', header: 'Detail',
  options: [{ id: 'Short#0', label: 'Short' }, { id: 'Long#1', label: 'Long' }],
};

afterEach(() => { vi.restoreAllMocks(); });

describe('answerObservationPayload', () => {
  it('stores option labels, not ids, and free text as-is', () => {
    const payload = answerObservationPayload(
      { questions: [detail, { id: 'q2', question: 'Anything else?' }] },
      { q1: ['Short#0'], q2: ['Use pnpm'] },
    );
    expect(payload).toEqual({
      questions: [
        { question: 'How much detail?', header: 'Detail', options: ['Short', 'Long'] },
        { question: 'Anything else?' },
      ],
      answers: { 'How much detail?': ['Short'], 'Anything else?': ['Use pnpm'] },
    });
  });

  it('keeps repeated question texts apart', () => {
    const payload = answerObservationPayload(
      { questions: [{ id: 'a', question: 'Why?' }, { id: 'b', question: 'Why?' }, { id: 'c', question: 'Why?' }] },
      { a: ['one'], b: ['two'], c: ['three'] },
    );
    expect(payload?.answers).toEqual({ 'Why?': ['one'], 'Why? (2)': ['two'], 'Why? (3)': ['three'] });
  });

  it('never records an MCP elicitation request', () => {
    expect(answerObservationPayload(
      { questions: [{ id: MCP_ELICITATION_QUESTION_ID, question: 'Enter your API token' }] },
      { [MCP_ELICITATION_QUESTION_ID]: ['secret-token'] },
    )).toBeNull();
    expect(MCP_ELICITATION_QUESTION_ID).toBe('elicitation');
  });
});

describe('answerScopeKey / recordAnsweredQuestion', () => {
  const lookup = (chatIds: string[], tasks: Record<string, string>) => ({
    isChatThread: (id: string) => chatIds.includes(id),
    taskWorkspaceId: (id: string) => tasks[id],
  });

  it('chat threads are global, tasks use their workspace, unknown is undefined', () => {
    const l = lookup(['chat-1'], { 'task-1': 'ws-1' });
    expect(answerScopeKey('chat-1', l)).toBe('global');
    expect(answerScopeKey('task-1', l)).toBe('ws-1');
    expect(answerScopeKey('nope', l)).toBeUndefined();
  });

  function deps(proactiveMode: boolean) {
    const recordObservation = vi.fn(() => 'obs');
    const scheduleWriter = vi.fn();
    const service = { getConfig: () => ({ proactiveMode, interviewStarted: true }), recordObservation } as unknown as Pick<WorkingStyleService, 'getConfig' | 'recordObservation'>;
    return { recordObservation, scheduleWriter, d: { service, scheduleWriter, ...lookup(['chat-1'], { 'task-1': 'ws-1' }) } };
  }

  it('records labelled answers in the right scope and schedules the writer', () => {
    const { d, recordObservation, scheduleWriter } = deps(true);
    expect(recordAnsweredQuestion(d, { taskId: 'task-1', agent: 'codex', questions: [detail] }, { q1: ['Long#1'] })).toBe(true);
    expect(recordObservation).toHaveBeenCalledWith({
      source: 'answer', scopeKey: 'ws-1', threadId: 'task-1', agent: 'codex',
      payload: expect.objectContaining({ answers: { 'How much detail?': ['Long'] } }),
    });
    expect(scheduleWriter).toHaveBeenCalledTimes(1);
  });

  it('records nothing when off, for elicitation, or with no known scope', () => {
    const off = deps(false);
    expect(recordAnsweredQuestion(off.d, { taskId: 'chat-1', agent: 'codex', questions: [detail] }, { q1: ['Short#0'] })).toBe(false);
    const on = deps(true);
    expect(recordAnsweredQuestion(on.d, { taskId: 'chat-1', agent: 'codex', questions: [{ id: 'elicitation', question: 'Token?' }] }, { elicitation: ['x'] })).toBe(false);
    expect(recordAnsweredQuestion(on.d, { taskId: 'gone', agent: 'codex', questions: [detail] }, { q1: ['Short#0'] })).toBe(false);
    expect(off.recordObservation).not.toHaveBeenCalled();
    expect(on.recordObservation).not.toHaveBeenCalled();
    expect(on.scheduleWriter).not.toHaveBeenCalled();
  });
});

describe('isWatchedStep', () => {
  it('includes interactive agent chats and excludes background workflows and trusted automation', () => {
    expect(isWatchedStep('assisted_execution', true)).toBe(true);
    expect(isWatchedStep('read_only', undefined)).toBe(true);
    expect(isWatchedStep(undefined, undefined)).toBe(true);
    expect(isWatchedStep('trusted_automation', true)).toBe(false);
    expect(isWatchedStep('assisted_execution', false)).toBe(false);
  });
});

describe('composeStepWorkingStyle', () => {
  const item = { type: 'working_style' as const, note: 'n', preferences: [{ name: 'a', preference: 'b' }] };

  it('appends style guidance and context', () => {
    expect(composeStepWorkingStyle({ guidance: 'Base.', hadGuidance: true, contextData: [1] }, { guidance: 'Style.', contextItem: item }))
      .toEqual({ guidance: 'Base. Style.', contextData: [1, item] });
    expect(composeStepWorkingStyle({ guidance: '', hadGuidance: false, contextData: [] }, { guidance: 'Style.' }))
      .toEqual({ guidance: 'Style.', contextData: [] });
  });

  it('leaves the step input unchanged without working style', () => {
    expect(composeStepWorkingStyle({ guidance: 'Base.', hadGuidance: true, contextData: [1] }, {}))
      .toEqual({ guidance: 'Base.', contextData: [1] });
    expect(composeStepWorkingStyle({ guidance: '', hadGuidance: false, contextData: [1] }, {}))
      .toEqual({ contextData: [1] });
  });
});

describe('guards', () => {
  it('safeWorkingStyleRunInput falls back to no style when the service throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = { getConfig: () => { throw new Error('SQLITE_CORRUPT'); } } as unknown as WorkingStyleService;
    expect(safeWorkingStyleRunInput({ service, workspaceId: null, agentId: 'codex', watched: true })).toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it('captureFinishedTask records completed tasks only when enabled and never throws', () => {
    const recordNoticed = vi.fn();
    const d = { enabled: () => true, recordNoticed, lastAdapter: () => 'codex', reply: () => 'reply text' };
    captureFinishedTask(d, { id: 't1', state: 'COMPLETED', workspaceId: 'ws', threadId: 'root' });
    expect(recordNoticed).toHaveBeenCalledWith('ws', 'root', 'codex', 'reply text');
    captureFinishedTask(d, { id: 't2', state: 'FAILED', workspaceId: 'ws' });
    captureFinishedTask({ ...d, enabled: () => false }, { id: 't3', state: 'COMPLETED', workspaceId: 'ws' });
    expect(recordNoticed).toHaveBeenCalledTimes(1);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => captureFinishedTask({ ...d, enabled: () => { throw new Error('db down'); } }, { id: 't4', state: 'COMPLETED', workspaceId: 'ws' })).not.toThrow();
    expect(() => captureFinishedTask({ ...d, recordNoticed: () => { throw new Error('db down'); } }, { id: 't5', state: 'COMPLETED', workspaceId: 'ws' })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
