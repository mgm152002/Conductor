// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { A2uiBlock } from '../../src/renderer/components/chat/a2ui/A2uiBlock';
import { ReplyContext, type ReplySender } from '../../src/renderer/lib/reply-context';
import { splitA2uiActionReply } from '../../src/shared/a2ui';
import { quizFallback } from '../../src/renderer/lib/quiz';
import { VISUAL_OUTPUT_INSTRUCTION } from '../../src/shared/visual-output';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
const form = [{
  version: '1.0',
  createSurface: {
    surfaceId: 'deploy', catalogId: CATALOG,
    components: [
      { id: 'root', component: 'Column', children: ['title', 'env', 'notes', 'actions'] },
      { id: 'title', component: 'Text', text: '**Deploy** to which environment?' },
      { id: 'env', component: 'ChoicePicker', label: 'Environment', options: [{ label: 'Staging', value: 'staging' }, { label: 'Production', value: 'prod' }], value: { '@path': '/env' } },
      { id: 'notes', component: 'TextField', label: 'Notes', value: { '@path': '/notes' } },
      { id: 'actions', component: 'Row', children: ['go'] },
      { id: 'go', component: 'Button', variant: 'primary', child: 'goLabel', action: { event: { name: 'deploy', userMessage: 'Deploy now', context: { env: { '@path': '/env' } } } } },
      { id: 'goLabel', component: 'Text', text: 'Deploy' },
    ],
    dataModel: { env: ['staging'], notes: '' },
  },
}];

let container: HTMLElement | null = null;
afterEach(() => { container?.remove(); container = null; });

async function mount(code: string, reply: ReplySender | null): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(ReplyContext.Provider, { value: reply }, createElement(A2uiBlock, { code, complete: true })));
  });
  return container;
}

const buttonByText = (el: HTMLElement, text: string): HTMLButtonElement =>
  [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

describe('A2uiBlock', () => {
  it('renders the quiz example supplied to agents and sends the selected answer', async () => {
    const reply = vi.fn(async (_text: string) => undefined);
    const source = VISUAL_OUTPUT_INSTRUCTION.slice(VISUAL_OUTPUT_INSTRUCTION.lastIndexOf('[{"version":"1.0","createSurface"'));
    const el = await mount(source, reply);
    const submit = buttonByText(el, 'Submit answer');
    expect(submit.disabled).toBe(true);
    await act(async () => { buttonByText(el, 'Mars').click(); });
    await act(async () => { submit.click(); });
    expect(splitA2uiActionReply(reply.mock.calls[0]![0])).toMatchObject({
      display: '1. Mars', action: { name: 'quiz_answer', context: { q1: ['Mars'] } },
    });
  });

  it('collects a written quiz answer without requiring a choice list', async () => {
    const reply = vi.fn(async (_text: string) => undefined);
    const el = await mount(quizFallback('Question me about planets', 'Name the red planet.')!, reply);
    const submit = buttonByText(el, 'Submit answer');
    expect(submit.disabled).toBe(true);
    const input = el.querySelector('input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, 'Mars'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { submit.click(); });
    expect(splitA2uiActionReply(reply.mock.calls[0]![0]).action).toMatchObject({
      name: 'quiz_answer', context: { q1: 'Mars' },
    });
  });

  it('keeps separate answer fields for a numbered mix of question types', async () => {
    const source = quizFallback('Make a quiz', [
      '1. Which number is even?', 'A. Three', 'B. Four',
      '2. Name another even number.',
      '3. True or false: zero is even.',
    ].join('\n'));
    const el = await mount(source!, vi.fn(async () => undefined));
    expect(el.querySelectorAll('[role="radiogroup"]')).toHaveLength(2);
    expect(el.querySelectorAll('input')).toHaveLength(1);
    expect(buttonByText(el, 'True')).toBeDefined();
  });

  it('renders the standard basic catalog with Conductor controls', async () => {
    const el = await mount(JSON.stringify(form), vi.fn(async () => undefined));
    expect(el.textContent).toContain('Deploy to which environment?');
    expect(el.querySelector('strong')?.textContent).toBe('Deploy');
    expect(el.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(buttonByText(el, 'Staging').getAttribute('aria-checked')).toBe('true');
    expect(el.querySelector('input')?.className).toContain('inset-field');
    expect(buttonByText(el, 'Deploy').getAttribute('data-slot')).toBe('button');
  });

  it('sends a button action back as the next message, with bound context', async () => {
    const reply = vi.fn(async (_text: string) => undefined);
    const el = await mount(JSON.stringify(form), reply);
    await act(async () => { buttonByText(el, 'Production').click(); });
    await act(async () => { buttonByText(el, 'Deploy').click(); });
    await act(async () => { await Promise.resolve(); });
    expect(reply).toHaveBeenCalledTimes(1);
    const { display, action } = splitA2uiActionReply(reply.mock.calls[0]![0]);
    expect(display).toBe('Deploy now');
    expect(action).toMatchObject({ name: 'deploy', surfaceId: 'deploy', sourceComponentId: 'go', context: { env: ['prod'] } });
    expect(el.textContent).toContain('Sent: Deploy now');
    expect(el.querySelector('[inert]')).not.toBeNull();
  });

  it('is read-only where no conversation can receive the action', async () => {
    const el = await mount(JSON.stringify(form), null);
    expect(el.textContent).toContain('open the chat to respond');
    expect(el.querySelector('[inert]')).not.toBeNull();
  });

  it('shows the source and a readable error for an invalid block', async () => {
    const el = await mount('{"version":"1.0","createSurface":{"surfaceId":"x","catalogId":"nope"}}', null);
    expect(el.querySelector('pre')?.textContent).toContain('createSurface');
    const bad = await mount('not json', null);
    expect(bad.textContent).toContain('not valid JSON');
  });
});

describe('A2uiBlock with a flattened createSurface', () => {
  it('repairs a real agent reply that left out the createSurface wrapper', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('test/fixtures/a2ui-flattened-offsite.json', 'utf8');
    const reply = vi.fn(async (_text: string) => undefined);
    const el = await mount(source, reply);
    expect(el.querySelector('pre')).toBeNull();
    expect(el.textContent).toContain('Team Offsite Planner');
    expect(el.querySelector('input[type="date"]')).not.toBeNull();
    expect(el.querySelector('input[type="range"]')).not.toBeNull();
    await act(async () => { buttonByText(el, 'Karaoke').click(); });
    await act(async () => { buttonByText(el, 'Plan it').click(); });
    await act(async () => { await Promise.resolve(); });
    const { action } = splitA2uiActionReply(reply.mock.calls[0]![0]);
    expect(action?.context).toMatchObject({ activities: ['karaoke'], headcount: 15 });
  });
});

describe('A2uiBlock with hyphenated component ids', () => {
  it('renames invalid ids and their references in a real agent reply', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('test/fixtures/a2ui-hyphen-ids-release.json', 'utf8');
    const reply = vi.fn(async (_text: string) => undefined);
    const el = await mount(source, reply);
    expect(el.querySelector('pre')).toBeNull();
    expect(el.querySelector('[role="tablist"]')?.textContent).toContain('Notes');
    expect(el.querySelector('input[type="number"]')).not.toBeNull();
    await act(async () => { buttonByText(el, 'Notes').click(); });
    expect(el.querySelector('textarea')).not.toBeNull();
    await act(async () => { buttonByText(el, 'Hold').click(); });
    await act(async () => { await Promise.resolve(); });
    const { display, action } = splitA2uiActionReply(reply.mock.calls[0]![0]);
    expect(display).toBe('Hold v2.0 release for now');
    expect(action).toMatchObject({ name: 'hold_release', sourceComponentId: 'hold_btn', context: { releaseType: ['major'] } });
  });
});

describe('A2uiBlock leniency', () => {
  it('turns "required": true into a required check and ignores invented properties', async () => {
    const source = JSON.stringify([{ version: '1.0', createSurface: { surfaceId: 's', catalogId: CATALOG, components: [
      { id: 'root', component: 'Column', children: ['name', 'go'] },
      { id: 'name', component: 'TextField', label: 'Name', value: { '@path': '/name' }, required: true, tooltip: 'x' },
      { id: 'go', component: 'Button', child: 'goText', action: { event: { name: 'go' } } },
      { id: 'goText', component: 'Text', text: 'Go' },
    ], dataModel: { name: '' } } }]);
    const el = await mount(source, vi.fn(async () => undefined));
    expect(el.querySelector('pre')).toBeNull();
    // A fresh form shows no errors; leaving the empty field does.
    expect(el.textContent).not.toContain('Name is required.');
    expect(buttonByText(el, 'Go').disabled).toBe(false);
    const input = el.querySelector('input')!;
    await act(async () => { input.focus(); input.blur(); });
    expect(el.textContent).toContain('Name is required.');
    expect(el.textContent).toContain('Ignored unsupported properties: tooltip (name).');
  });
});

describe('A2uiBlock with a complex real reply', () => {
  const source = (): Promise<string> => import('node:fs').then((fs) => fs.readFileSync('test/fixtures/a2ui-launch-event.json', 'utf8'));
  const tab = (el: HTMLElement, name: string): HTMLButtonElement => [...el.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name) as HTMLButtonElement;

  it('renders tabs, a data-bound speaker list, and a modal whose trigger has no action', async () => {
    const reply = vi.fn(async (_text: string) => undefined);
    const el = await mount(await source(), reply);
    expect(el.querySelector('pre')).toBeNull();
    expect(el.textContent).not.toContain('Ignored');
    await act(async () => { tab(el, 'Speakers').click(); });
    expect(el.textContent).toContain('Maya Lin');
    expect(el.textContent).toContain('Devon Brooks');
    expect(el.textContent).toContain('Priya Nair');
    await act(async () => { tab(el, 'Extras').click(); });
    await act(async () => { buttonByText(el, 'accessibility notes').click(); });
    expect(document.body.textContent).toContain('Venue Accessibility Notes');
    expect(reply).not.toHaveBeenCalled();
  });

  it('keeps the v0.9-style required check on Confirm and sends all values', async () => {
    const reply = vi.fn(async (_text: string) => undefined);
    const el = await mount(await source(), reply);
    const name = el.querySelector('input[type="text"]') as HTMLInputElement;
    expect(buttonByText(el, 'Confirm launch plan').disabled).toBe(false);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(name, ''); name.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(buttonByText(el, 'Confirm launch plan').disabled).toBe(true);
    await act(async () => { setter.call(name, 'Launch'); name.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { buttonByText(el, 'Confirm launch plan').click(); });
    await act(async () => { await Promise.resolve(); });
    const { action } = splitA2uiActionReply(reply.mock.calls[0]![0]);
    expect(action).toMatchObject({ name: 'confirm_launch_plan', context: { basics: { eventName: 'Launch', headcount: 250 } } });
    expect((action!.context as { speakers: unknown[] }).speakers).toHaveLength(3);
  });
});

describe('A2uiBlock with a layout-heavy real reply', () => {
  const source = (): Promise<string> => import('node:fs').then((fs) => fs.readFileSync('test/fixtures/a2ui-smart-home.json', 'utf8'));
  const type = async (input: HTMLInputElement, value: string): Promise<void> => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
  };

  it('renders a v0.8 heading variant as bold text and the rest of the layout', async () => {
    const el = await mount(await source(), vi.fn(async () => undefined));
    expect(el.querySelector('pre')).toBeNull();
    expect(el.textContent).not.toContain('Ignored');
    expect(el.querySelector('strong')?.textContent).toBe('Smart home control panel');
    expect(el.querySelector('input[type="password"]')).not.toBeNull();
    expect(el.querySelectorAll('input[type="time"]')).toHaveLength(2);
    expect(el.querySelectorAll('input[type="range"]')).toHaveLength(2);
    expect(el.querySelector('[role="separator"][aria-orientation="vertical"]')).not.toBeNull();
    expect(el.textContent).toContain('Front door locked');
  });

  it('updates formatString text live, guards Save, and opens help without messaging the agent', async () => {
    const reply = vi.fn(async (_text: string) => undefined);
    const el = await mount(await source(), reply);
    expect(el.textContent).toContain('Automation for Living room');
    const room = el.querySelector('input[type="text"]') as HTMLInputElement;
    await type(room, 'Kitchen');
    expect(el.textContent).toContain('Automation for Kitchen');
    await type(room, '');
    expect(buttonByText(el, 'Save automation').disabled).toBe(true);
    await act(async () => { buttonByText(el, 'What do these do?').click(); });
    expect(document.body.textContent).toContain('identifies the room');
    expect(reply).not.toHaveBeenCalled();
    await type(room, 'Den');
    await act(async () => { buttonByText(el, 'Save automation').click(); });
    await act(async () => { await Promise.resolve(); });
    const { action } = splitA2uiActionReply(reply.mock.calls[0]![0]);
    expect(action?.context).toMatchObject({ room: 'Den' });
  });
});

describe('A2uiBlock with v0.9-style function calls (blank-window regression)', () => {
  it('evaluates "call" functions instead of crashing the app', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('test/fixtures/a2ui-onboarding-v09-calls.json', 'utf8');
    const el = await mount(source, vi.fn(async () => undefined));
    expect(el.querySelector('pre')).toBeNull();
    expect(el.querySelector('strong')?.textContent).toBe('Priya Raman');
    expect(el.textContent).toContain('Senior Frontend Engineer · Platform');
    expect(el.textContent).toContain('$142,000.00');
    expect(el.textContent).toContain('items still pending');
    expect(el.textContent).not.toContain('[object Object]');
  });
});

describe('containment', () => {
  it('shows a Text bound to an object as text instead of throwing', async () => {
    const source = JSON.stringify([{ version: '1.0', createSurface: { surfaceId: 's', catalogId: CATALOG, components: [
      { id: 'root', component: 'Text', text: { '@path': '/obj' } },
    ], dataModel: { obj: { a: 1 } } } }]);
    const el = await mount(source, null);
    expect(el.textContent).toContain('{"a":1}');
  });

  it('keeps the rest of the reply when one visual throws', async () => {
    const { VisualErrorBoundary } = await import('../../src/renderer/components/chat/VisualErrorBoundary');
    const Boom = (): never => { throw new Error('bad block'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement('div', null,
        createElement('p', null, 'before'),
        createElement(VisualErrorBoundary, { label: 'chart', source: '{"type":"bar"}' }, createElement(Boom)),
        createElement('p', null, 'after')));
    });
    expect(container.textContent).toContain('before');
    expect(container.textContent).toContain('after');
    expect(container.textContent).toContain('This chart could not be shown: bad block');
    expect(container.querySelector('pre')?.textContent).toBe('{"type":"bar"}');
    warn.mockRestore(); error.mockRestore();
  });
});
