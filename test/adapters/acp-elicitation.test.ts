import { describe, expect, it } from 'vitest';
import { elicitationContent, elicitationQuestions } from '@main/adapters/acp-agent-adapter';

// OpenCode 2.4+ asks questions over ACP with `elicitation/create` (form
// mode) once the client advertises `elicitation.form`. Captured from a real
// `opencode acp` session.
const captured = {
  mode: 'form', sessionId: 'ses_1', toolCallId: 'tool_1', message: 'Questions',
  requestedSchema: {
    type: 'object',
    properties: {
      q0: { type: 'string', title: 'Color choice', description: 'Red or Blue?', oneOf: [
        { const: 'Red', title: 'Red', description: 'Choose red.' },
        { const: 'Blue', title: 'Blue', description: 'Choose blue.' },
      ] },
      q0_custom: { type: 'string', title: 'Color choice (other)', description: 'Type your own answer' },
      q1: { type: 'array', title: 'Extras', description: 'Which extras?', items: { anyOf: [
        { const: 'tests', title: 'Tests' }, { const: 'ci', title: 'CI' },
      ] } },
    },
    required: [],
  },
};

describe('ACP elicitation questions', () => {
  it('turns a form elicitation into question-panel questions', () => {
    expect(elicitationQuestions(captured)).toEqual([
      { id: 'q0', header: 'Color choice', question: 'Red or Blue?', options: [
        { id: 'Red', label: 'Red', description: 'Choose red.' }, { id: 'Blue', label: 'Blue', description: 'Choose blue.' },
      ] },
      { id: 'q1', header: 'Extras', question: 'Which extras?', options: [{ id: 'tests', label: 'Tests' }, { id: 'ci', label: 'CI' }], multiSelect: true },
    ]);
  });

  it('answers with option values, free text in the custom field, and arrays for multi-select', () => {
    const questions = elicitationQuestions(captured);
    expect(elicitationContent(captured, questions, { q0: ['Blue'], q1: ['Tests', 'CI'] })).toEqual({ q0: 'Blue', q1: ['tests', 'ci'] });
    expect(elicitationContent(captured, questions, { q0: ['Green please'] })).toEqual({ q0_custom: 'Green please' });
  });

  it('ignores non-form elicitations', () => {
    expect(elicitationQuestions({ mode: 'url', url: 'https://example.com' })).toEqual([]);
  });
});
