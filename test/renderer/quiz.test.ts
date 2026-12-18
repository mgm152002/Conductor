import { describe, expect, it } from 'vitest';
import { formatA2uiActionReply, parseA2uiSource } from '@shared/a2ui';
import { quizFallback } from '../../src/renderer/lib/quiz';

const question = 'Which operation combines city totals by state?\nA. Drill down\nB. Roll up';
const answer = formatA2uiActionReply({
  name: 'quiz_answer', surfaceId: 'quiz', sourceComponentId: 'submit', timestamp: 'now', context: { q1: ['B'] },
});

describe('quiz fallback', () => {
  it('offers both options for a true or false question', () => {
    const source = quizFallback('Quiz me on astronomy', 'True or false: Mars has two moons.');
    expect(source).not.toBeNull();
    expect(parseA2uiSource(source!)).toMatchObject({
      ok: true, messages: [{ createSurface: { components: expect.arrayContaining([
        expect.objectContaining({ component: 'ChoicePicker', options: [{ label: 'True', value: 'True' }, { label: 'False', value: 'False' }] }),
      ]) } }],
    });
  });

  it.each(['quiz me', 'make a 10-question quiz', 'make 10 such mcq for module 11', 'question me on OLAP', 'test me', 'ask me practice questions', answer])(
    'recognizes a quiz request or answer %s', (request) => {
      expect(quizFallback(request, question)).not.toBeNull();
    },
  );

  it.each([
    ['Summarize OLAP', question],
    ['Explain how a quiz works', question],
    ['Ask me about my budget', 'How much can you spend?'],
    ['Make a quiz as a PDF', question],
    ['Give me a plain text quiz', question],
    ['Make a quiz as text', question],
    ['Make a quiz with an answer key', question],
    ['Make a quiz, no interactivity', question],
    ['Quiz me', question + '\n```a2ui\n[]\n```'],
    ['Quiz me', 'Here are your results.'],
    [answer, 'You got 8/10. Would you like another round?'],
  ])('leaves unrelated, static, already interactive or finished replies alone', (request, reply) => {
    expect(quizFallback(request, reply)).toBeNull();
  });
});
