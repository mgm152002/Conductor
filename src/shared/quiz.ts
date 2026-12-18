import { A2UI_BASIC_CATALOG_ID } from './a2ui';

// The prompt example and the Markdown fallback use the same answer form.
// A2uiBlock locks a surface after one action, so submit the whole set together.
export function quizAnswerForm(questions: readonly (readonly string[])[]): string {
  const dataModel: Record<string, string[] | string> = {};
  const context: Record<string, { '@path': string }> = {};
  const fields = questions.map((choices, index) => {
    const id = `q${index + 1}`;
    const label = questions.length === 1 ? 'Your answer' : `Question ${index + 1}`;
    const value = { '@path': '/' + id };
    context[id] = value;
    dataModel[id] = choices.length ? [] : '';
    return choices.length ? {
      id, component: 'ChoicePicker', label, value, variant: 'mutuallyExclusive', displayStyle: 'chips',
      options: choices.map((choice) => ({ label: choice, value: choice })),
    } : { id, component: 'TextField', label, value };
  });
  const checks = fields.map(({ value }, index) => ({
    condition: { '@call': 'required', args: { value } }, message: `Answer question ${index + 1}.`,
  }));
  // ChoicePicker stores even a single selection in an array.
  const summary = fields.map(({ id, component }, index) => {
    const path = component === 'ChoicePicker' ? `/${id}/0` : `/${id}`;
    return `${index + 1}. \${${path}}`;
  }).join(', ');
  const userMessage = { '@call': 'formatString', args: { value: summary } };
  return JSON.stringify([{ version: '1.0', createSurface: {
    surfaceId: 'quiz', catalogId: A2UI_BASIC_CATALOG_ID, dataModel,
    components: [
      { id: 'root', component: 'Column', children: [...Object.keys(context), 'submit'] },
      ...fields,
      { id: 'submit', component: 'Button', child: 'submitLabel', variant: 'primary', '@checks': checks,
        action: { event: { name: 'quiz_answer', userMessage, context } } },
      { id: 'submitLabel', component: 'Text', text: questions.length === 1 ? 'Submit answer' : 'Submit answers' },
    ],
  } }]);
}
