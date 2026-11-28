import type { AgentQuestionAnswers, AgentQuestionRequest, Task } from '@shared/domain';
import { MCP_ELICITATION_QUESTION_ID, answerLabels } from '../adapters/question-tools';
import { workingStyleRunInput, type WorkingStyleContextItem } from './working-style-input';
import type { WorkingStyleService } from './working-style-service';

// Proactive mode wiring used by bootstrap, kept here as small pure (or
// injected) functions so it can be unit-tested: what an answered question
// records, which scope it belongs to, which Work runs are watched, how a task
// step's input gets its working style, and the guarded calls that keep a
// working-style failure from ever failing a chat or task run.

export interface AnswerObservationPayload {
  questions: { question: string; header?: string; options?: string[]; multiSelect?: boolean }[];
  /** Question text (suffixed " (2)", " (3)"… when repeated) → the answers as text. */
  answers: Record<string, string[]>;
}

/**
 * The observation recorded for an answered agent question, or null when it
 * must not be recorded. Only agent questions (question tools, Codex
 * requestUserInput) are recorded; an MCP server's elicitation request never
 * is. Answers are stored as text: an option id becomes its label.
 */
export function answerObservationPayload(
  request: Pick<AgentQuestionRequest, 'questions'>,
  answers: AgentQuestionAnswers,
): AnswerObservationPayload | null {
  const questions = request.questions.filter((q) => q.id !== MCP_ELICITATION_QUESTION_ID);
  if (questions.length === 0) return null;
  const seen = new Map<string, number>();
  const answerEntries: [string, string[]][] = [];
  for (const q of questions) {
    const count = (seen.get(q.question) ?? 0) + 1;
    seen.set(q.question, count);
    const key = count === 1 ? q.question : `${q.question} (${count})`;
    answerEntries.push([key, answerLabels(q, answers[q.id] ?? [])]);
  }
  return {
    questions: questions.map((q) => ({
      question: q.question,
      ...(q.header !== undefined ? { header: q.header } : {}),
      ...(q.options !== undefined ? { options: q.options.map((o) => o.label) } : {}),
      ...(q.multiSelect !== undefined ? { multiSelect: q.multiSelect } : {}),
    })),
    answers: Object.fromEntries(answerEntries),
  };
}

/**
 * Scope key for an answered question: a chat thread's questions carry the
 * thread id and belong to 'global'; Work questions carry a task id and belong
 * to that task's workspace. Undefined when neither is known.
 */
export function answerScopeKey(
  taskId: string,
  lookup: { isChatThread(id: string): boolean; taskWorkspaceId(id: string): string | undefined },
): string | undefined {
  if (lookup.isChatThread(taskId)) return 'global';
  return lookup.taskWorkspaceId(taskId);
}

/** Records an answered question as an observation (Proactive mode on, agent question, known scope). */
export function recordAnsweredQuestion(
  deps: {
    service: Pick<WorkingStyleService, 'getConfig' | 'recordObservation'>;
    scheduleWriter: () => void;
    isChatThread(id: string): boolean;
    taskWorkspaceId(id: string): string | undefined;
  },
  request: Pick<AgentQuestionRequest, 'taskId' | 'agent' | 'questions'>,
  answers: AgentQuestionAnswers,
): boolean {
  if (!deps.service.getConfig().proactiveMode) return false;
  const payload = answerObservationPayload(request, answers);
  if (payload === null) return false;
  const scopeKey = answerScopeKey(request.taskId, deps);
  if (scopeKey === undefined) return false;
  deps.service.recordObservation({ source: 'answer', scopeKey, threadId: request.taskId, agent: request.agent, payload });
  deps.scheduleWriter();
  return true;
}

/** Preference questions need an interactive conversation. */
export function isWatchedStep(mode: unknown, interactive = true): boolean {
  return interactive && mode !== 'trusted_automation';
}

/**
 * Adds a step's working style to its already-prepared guidance and context.
 * `guidance` is the joined guidance so far; `hadGuidance` whether the step
 * input should carry a guidance field even without working style.
 */
export function composeStepWorkingStyle(
  prepared: { guidance: string; hadGuidance: boolean; contextData: unknown[] },
  style: { guidance?: string; contextItem?: WorkingStyleContextItem },
): { guidance?: string; contextData: unknown[] } {
  const contextData = style.contextItem === undefined ? prepared.contextData : [...prepared.contextData, style.contextItem];
  let guidance: string | undefined;
  if (style.guidance !== undefined) {
    guidance = prepared.guidance === '' ? style.guidance : `${prepared.guidance} ${style.guidance}`;
  } else if (prepared.hadGuidance) {
    guidance = prepared.guidance;
  }
  return { ...(guidance !== undefined ? { guidance } : {}), contextData };
}

/**
 * workingStyleRunInput, but a working-style failure (e.g. a DB problem) only
 * warns and falls back to no working style: it never fails the run.
 */
export function safeWorkingStyleRunInput(
  input: Parameters<typeof workingStyleRunInput>[0],
): ReturnType<typeof workingStyleRunInput> {
  try {
    return workingStyleRunInput(input);
  } catch (err) {
    console.warn('[working-style] skipped working style for this run', err);
    return {};
  }
}

/**
 * On a finished task: record a noticed preference from its final reply when
 * Proactive mode is on. Never throws, so the rest of onFinished (auto PR)
 * always runs.
 */
export function captureFinishedTask(
  deps: {
    enabled(): boolean;
    recordNoticed(scopeKey: string, threadId: string, agent: string, text: string): void;
    lastAdapter(taskId: string): string | undefined;
    reply(taskId: string): string;
  },
  task: Pick<Task, 'id' | 'state' | 'workspaceId' | 'threadId'>,
): void {
  try {
    if (task.state !== 'COMPLETED' || !deps.enabled()) return;
    deps.recordNoticed(task.workspaceId, task.threadId ?? task.id, deps.lastAdapter(task.id) ?? 'agent', deps.reply(task.id));
  } catch (err) {
    console.warn('[working-style] could not capture a noticed preference', err);
  }
}
