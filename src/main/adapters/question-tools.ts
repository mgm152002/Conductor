import type { AgentQuestion, AgentQuestionAnswers } from '@shared/domain';
import type { QuestionAsker } from './tool-gate';

// Claude Code (AskUserQuestion) and Antigravity (ask_question) ask the user
// through a tool call. Their print modes have no UI to answer it, so Conductor
// catches the call at its permission gate, asks in the thread's question
// panel, and hands the answer back as the tool call's result text.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** Claude Code's and Antigravity's question tools. */
export const CLAUDE_QUESTION_TOOL = 'AskUserQuestion';
export const AGY_QUESTION_TOOL = 'ask_question';

/** Read a field whatever its casing: question, Question, is_multi_select, multiSelect… */
function field(source: Json, ...names: string[]): unknown {
  const wanted = new Set(names.map((n) => n.toLowerCase().replace(/_/g, '')));
  for (const [key, value] of Object.entries(source)) if (wanted.has(key.toLowerCase().replace(/_/g, ''))) return value;
  return undefined;
}

/**
 * The questions in a question tool's input. Accepts a `questions` list or a
 * single question at the top level, and options as strings or objects.
 */
export function parseToolQuestions(input: Json): AgentQuestion[] {
  const list = field(input, 'questions');
  const items = Array.isArray(list) ? list.map(obj).filter((q): q is Json => q !== null) : [input];
  return items.flatMap((item, index): AgentQuestion[] => {
    const question = str(field(item, 'question', 'prompt', 'text', 'title'));
    if (question === undefined) return [];
    const rawOptions = field(item, 'options', 'choices');
    const options = (Array.isArray(rawOptions) ? rawOptions : []).flatMap((raw, optionIndex) => {
      const option = obj(raw);
      const label = typeof raw === 'string' ? str(raw) : option !== null ? str(field(option, 'label', 'text', 'title', 'value', 'name')) : undefined;
      if (label === undefined) return [];
      const description = option !== null ? str(field(option, 'description', 'detail')) : undefined;
      return [{ id: `${label}#${optionIndex}`, label, ...(description !== undefined ? { description } : {}) }];
    });
    const header = str(field(item, 'header', 'label'));
    const multi = field(item, 'multiSelect', 'multiple', 'allowMultiple', 'isMultiSelect');
    return [{
      id: str(field(item, 'id')) ?? `q${index + 1}`,
      question,
      ...(header !== undefined && header !== question ? { header } : {}),
      ...(options.length > 0 ? { options } : {}),
      ...(multi === true ? { multiSelect: true } : {}),
    }];
  });
}

/**
 * Question id Codex's app-server adapter uses for an MCP server's elicitation
 * request (input a server asks for, not a question from the agent itself).
 */
export const MCP_ELICITATION_QUESTION_ID = 'elicitation';

/** The user's answer values as text: a chosen option id becomes its label; free text stays as-is. */
export function answerLabels(question: AgentQuestion, values: readonly string[]): string[] {
  return values.map((value) => question.options?.find((o) => o.id === value)?.label ?? value).filter((v) => v.trim() !== '');
}

/** The tool result the agent reads: each question with the user's answer. */
export function answerText(questions: readonly AgentQuestion[], answers: AgentQuestionAnswers): string {
  const lines = questions.map((q) => {
    const picked = answerLabels(q, answers[q.id] ?? []);
    return `- ${q.question}\n  Answer: ${picked.length > 0 ? picked.join(', ') : '(no answer)'}`;
  });
  return `The user answered your question in Conductor. This is their answer, not a refusal; continue using it:\n${lines.join('\n')}`;
}

export const NO_ANSWER_TEXT = 'Conductor could not get an answer from the user for this question. Do not call the question tool again; ask the question in your reply instead.';

/**
 * Ask the user the questions in a question tool call, through the thread's
 * question panel. Resolves with the text to hand back, or the no-answer text
 * when there is no thread to ask in, the run ended, or the user cancelled.
 */
export async function askThroughTool(
  questioner: QuestionAsker | undefined,
  context: { taskId?: string | undefined; stepId?: string | undefined; agent: string },
  input: Json,
  signal: AbortSignal,
): Promise<{ answered: boolean; text: string; questions: AgentQuestion[] }> {
  const questions = parseToolQuestions(input);
  if (questioner === undefined || context.taskId === undefined || questions.length === 0 || signal.aborted) {
    return { answered: false, text: NO_ANSWER_TEXT, questions };
  }
  try {
    const answers = await questioner({ taskId: context.taskId, ...(context.stepId ? { stepId: context.stepId } : {}), agent: context.agent, questions }, signal);
    return answers === null ? { answered: false, text: NO_ANSWER_TEXT, questions } : { answered: true, text: answerText(questions, answers), questions };
  } catch {
    return { answered: false, text: NO_ANSWER_TEXT, questions };
  }
}
