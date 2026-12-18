import { describe, expect, it } from 'vitest';
import { buildVisualOutputInstruction, VISUAL_OUTPUT_INSTRUCTION } from '../../src/shared/visual-output';
import { A2UI_BASIC_CATALOG_ID, formatA2uiActionReply, parseA2uiSource, splitA2uiActionReply } from '../../src/shared/a2ui';
import { promptParts } from '../../src/main/adapters/gated-agent-adapter';

describe('VISUAL_OUTPUT_INSTRUCTION', () => {
  it('stays on one line, because prompts are "header\\nJSON body"', () => {
    expect(VISUAL_OUTPUT_INSTRUCTION).not.toContain('\n');
  });

  it('teaches chart blocks and A2UI with the standard catalog id', () => {
    expect(VISUAL_OUTPUT_INSTRUCTION).toContain('language "chart"');
    expect(VISUAL_OUTPUT_INSTRUCTION).toContain('language "a2ui"');
    expect(VISUAL_OUTPUT_INSTRUCTION).toContain(A2UI_BASIC_CATALOG_ID);
  });

  it('reaches agent prompts', () => {
    const { header } = promptParts({ objective: 'x', acceptanceCriteria: [] } as never);
    expect(header).toContain(VISUAL_OUTPUT_INSTRUCTION);
  });

  it('requires interactive quizzes and grading in chat and both task modes', () => {
    const tasks = (['read_only', 'assisted_execution'] as const).map((mode) =>
      promptParts({ objective: 'Make a quiz and question me', mode, rootPath: '/tmp', acceptanceCriteria: [] }).header);
    for (const prompt of [buildVisualOutputInstruction([]), ...tasks]) {
      expect(prompt).toMatch(/quiz me.{0,250}must.{0,80}a2ui/i);
      expect(prompt).toMatch(/quiz_answer.{0,180}grade/i);
      expect(prompt).not.toContain('and only then');
      expect(prompt).not.toContain('practice questions, and summaries directly in chat as Markdown');
    }
  });
});

describe('A2UI helpers', () => {
  it('parses an array, a single message, or JSON Lines', () => {
    expect(parseA2uiSource('[{"a":1},{"b":2}]')).toEqual({ ok: true, messages: [{ a: 1 }, { b: 2 }] });
    expect(parseA2uiSource('{"a":1}')).toEqual({ ok: true, messages: [{ a: 1 }] });
    expect(parseA2uiSource('{"a":1}\n{"b":2}\n')).toEqual({ ok: true, messages: [{ a: 1 }, { b: 2 }] });
    expect(parseA2uiSource('[1]')).toMatchObject({ ok: false });
    expect(parseA2uiSource('nope')).toMatchObject({ ok: false });
    expect(parseA2uiSource(`[${'{},'.repeat(60)}{}]`)).toMatchObject({ ok: false });
  });

  it('round-trips an action reply', () => {
    const action = { name: 'deploy', surfaceId: 's', sourceComponentId: 'go', timestamp: '2026-11-27T00:00:00Z', context: { env: ['prod'] }, userMessage: 'Deploy now' };
    const text = formatA2uiActionReply(action);
    expect(text.startsWith('Deploy now\n\n```a2ui-action\n')).toBe(true);
    expect(JSON.parse(text.split('\n')[3]!)).toEqual({ version: '1.0', action: { name: 'deploy', surfaceId: 's', sourceComponentId: 'go', timestamp: '2026-11-27T00:00:00Z', context: { env: ['prod'] } } });
    expect(splitA2uiActionReply(text)).toMatchObject({ display: 'Deploy now', action: { name: 'deploy' } });
    expect(splitA2uiActionReply('plain text')).toEqual({ display: 'plain text', action: null });
    expect(formatA2uiActionReply({ ...action, userMessage: undefined } as never).split('\n')[0]).toBe('Chose "deploy"');
  });
});

describe('repairA2uiMessage', () => {
  it('wraps a flattened createSurface and leaves valid messages alone', async () => {
    const { repairA2uiMessage } = await import('../../src/shared/a2ui');
    expect(repairA2uiMessage({ version: '1.0', surfaceId: 's', catalogId: 'c', components: [] }))
      .toEqual({ version: '1.0', createSurface: { surfaceId: 's', catalogId: 'c', components: [] } });
    const valid = { version: '1.0', updateDataModel: { surfaceId: 's', path: '/', value: {} } };
    expect(repairA2uiMessage(valid)).toBe(valid);
    expect(repairA2uiMessage({ hello: 1 })).toEqual({ hello: 1 });
  });

  it('shows agents the nested createSurface shape', () => {
    expect(VISUAL_OUTPUT_INSTRUCTION).toContain('[{"version":"1.0","createSurface":{"surfaceId"');
  });
});

describe('repairComponentIds', () => {
  it('renames invalid ids everywhere they are referenced, keeping valid ones and avoiding clashes', async () => {
    const { repairComponentIds } = await import('../../src/shared/a2ui');
    const [out] = repairComponentIds([{ version: '1.0', createSurface: { surfaceId: 'my-surface', components: [
      { id: 'root', component: 'Column', children: ['top-tabs', 'list', '2fa'] },
      { id: 'top-tabs', component: 'Tabs', tabs: [{ title: 'A', child: 'a-card' }] },
      { id: 'a-card', component: 'Card', child: 'top_tabs' },
      { id: 'top_tabs', component: 'Text', text: 'top-tabs' },
      { id: 'list', component: 'List', children: { path: '/items', componentId: 'row-item' } },
      { id: 'row-item', component: 'Text', text: 'x' },
      { id: '2fa', component: 'Text', text: 'y' },
    ] } }]) as Array<{ createSurface: { surfaceId: string; components: Array<Record<string, unknown>> } }>;
    const comps = out!.createSurface.components;
    expect(out!.createSurface.surfaceId).toBe('my-surface');
    expect(comps.map((c) => c.id)).toEqual(['root', 'top_tabs_2', 'a_card', 'top_tabs', 'list', 'row_item', '_2fa']);
    expect(comps[0]!.children).toEqual(['top_tabs_2', 'list', '_2fa']);
    expect(comps[1]!.tabs).toEqual([{ title: 'A', child: 'a_card' }]);
    expect(comps[2]!.child).toBe('top_tabs');
    expect(comps[3]!.text).toBe('top-tabs');
    expect(comps[4]!.children).toEqual({ path: '/items', componentId: 'row_item' });
  });
});

describe('component repairs', () => {
  it('moves v0.9-style checks to @checks/@call without losing them', async () => {
    const { repairChecks } = await import('../../src/shared/a2ui');
    expect(repairChecks({ id: 'b', checks: [{ condition: { call: 'required', args: { value: { '@path': '/x' } } }, message: 'm' }] }))
      .toEqual({ id: 'b', '@checks': [{ condition: { '@call': 'required', args: { value: { '@path': '/x' } } }, message: 'm' }] });
    const fine = { id: 'b', '@checks': [{ condition: { '@call': 'required', args: {} }, message: 'm' }] };
    expect(repairChecks(fine)).toEqual(fine);
  });

  it('gives an action to a button that has none, named for the modal it opens', async () => {
    const { repairButtonAction } = await import('../../src/shared/a2ui');
    const all = [{ id: 'm', component: 'Modal', trigger: 'open' }];
    expect(repairButtonAction({ id: 'open', component: 'Button', child: 't' }, all)).toMatchObject({ action: { event: { name: 'open_m' } } });
    expect(repairButtonAction({ id: 'lone', component: 'Button', child: 't' }, all)).toMatchObject({ action: { event: { name: 'lone' } } });
    const withAction = { id: 'x', component: 'Button', action: { event: { name: 'go' } } };
    expect(repairButtonAction(withAction, all)).toBe(withAction);
  });

  it('tells agents about @checks, @call, and actions on every button', () => {
    expect(VISUAL_OUTPUT_INSTRUCTION).toContain('Every Button needs an "action"');
    expect(VISUAL_OUTPUT_INSTRUCTION).toContain('"@checks" and "@call"');
  });
});

it('tells agents Text has no heading variants', () => {
  expect(VISUAL_OUTPUT_INSTRUCTION).toContain('"variant":"body"|"caption" only, no h1-h5');
});

it('steers clarifying questions to the question tool, then a form, before plain prose', () => {
  expect(VISUAL_OUTPUT_INSTRUCTION).toContain("do not ask in plain prose: ask with a question tool: Conductor's ask_user tool");
  expect(VISUAL_OUTPUT_INSTRUCTION).not.toContain('\n');
});

it('asks first for personal requests whose answer depends on missing details', () => {
  expect(VISUAL_OUTPUT_INSTRUCTION).toContain("When a request is about the user's own situation");
  expect(VISUAL_OUTPUT_INSTRUCTION).toContain('when missing details would not change the answer much, just answer');
});
