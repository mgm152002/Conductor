import { MAX_A2UI_SOURCE, splitA2uiActionReply } from '@shared/a2ui';
import { hasDeliveredFileLink, requestedArtifactKind } from '@shared/generated-artifacts';
import { quizAnswerForm } from '@shared/quiz';

const REQUEST = /\b(?:(?:quiz|test|question) me|ask me (?:\w+ ){0,3}questions?|mcqs?|multiple[- ]choice questions?|interactive (?:practice questions?|quiz)|(?:make|create|generate|give|start|take|do|run|build|write|prepare|want|need|into) (?:[\w-]+ ){0,4}quiz(?:zes)?)\b|^quiz\b/i;
const STATIC = /\b(?:plain text|as text|text[- ]only|non[- ]?interactive|no (?:interactivity|forms?|buttons?)|printable|worksheet|answer key|with answers|static list)\b/i;
const OPTION = /^\s*(?:[-*+]\s+)?\*{0,2}\(?([a-h])\*{0,2}[).:]\*{0,2}\s+\S/i;
const NUMBERED = /^[ \t]*(?:#+[ \t]+)?\*{0,2}(?:q(?:uestion)?[ \t]*)?\d+[.):]\*{0,2}[ \t]+/im;
const WRITTEN = /\?|^\s*(?:name|describe|define|explain|identify|list|calculate|solve|give an example of)\s/im;

// Keep the original Markdown (including math and formatting) and add a
// compact answer sheet only when the agent omitted the requested controls.
export function quizFallback(request: string, reply: string): string | null {
  const { display, action } = splitA2uiActionReply(request);
  const continuing = action?.name === 'quiz_answer';
  if (!continuing && !REQUEST.test(display)) return null;
  if (STATIC.test(display) || requestedArtifactKind(display) !== null || hasDeliveredFileLink(reply)
    || /```|~~~|\b(?:answer key|final score)\b/i.test(reply)) return null;

  const parts = reply.split(NUMBERED);
  const numbered = parts.length > 1;
  const questions = (numbered ? parts.slice(1) : parts).flatMap((part) =>
    answerFields(part, numbered || !continuing || /\b(?:question|q)\s*\d+/i.test(part)));
  // Stay within the size budget for an interactive block, even for large lists.
  if (!questions.length) return null;
  const form = quizAnswerForm(questions);
  return form.length <= MAX_A2UI_SOURCE ? form : null;
}

function answerFields(text: string, allowWritten: boolean): string[][] {
  // Collect consecutive A/B/... lists, accepting e.g. "- A)", "(a)", "**B.**".
  const questions: string[][] = [];
  let choices: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const letter = OPTION.exec(line)?.[1]?.toUpperCase();
    if (letter && letter === 'ABCDEFGH'[choices.length]) {
      choices.push(letter);
      continue;
    }
    if (choices.length >= 2) questions.push(choices);
    choices = letter === 'A' ? ['A'] : [];
  }
  if (choices.length >= 2) questions.push(choices);
  if (questions.length) return questions;
  if (/\btrue(?: or |\/)false\b/i.test(text)) return [['True', 'False']];
  return allowWritten && WRITTEN.test(text) ? [[]] : [];
}
