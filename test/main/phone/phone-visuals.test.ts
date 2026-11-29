import { describe, expect, it } from 'vitest';
import { PHONE_A2UI_NOTE, phoneChatVisuals, phoneUserText, phoneVisuals, visualDocument, type VisualKind } from '../../../src/main/phone/phone-visuals';
import { formatA2uiActionReply } from '../../../src/shared/a2ui';

const chart = '```chart\n{"type":"bar","x":"m","series":["v"],"data":[{"m":"Jan","v":3}]}\n```';

describe('phone visuals', () => {
  it('turns a chart block into a drawn SVG image fence', () => {
    const out = phoneVisuals(`Here:\n\n${chart}\n\nDone`);
    const match = /```conductor-image\n(data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+)\n```/.exec(out);
    expect(match).not.toBeNull();
    expect(Buffer.from(match![1]!.split(',')[1]!, 'base64').toString()).toContain('<svg');
    expect(out.startsWith('Here:')).toBe(true);
  });

  it('leaves an invalid chart as code, and replaces interactive UI with a note', () => {
    expect(phoneVisuals('```chart\n{bad\n```')).toBe('```chart\n{bad\n```');
    expect(phoneVisuals('Pick one:\n```a2ui\n[{}]\n```')).toBe(`Pick one:\n\`\`\`conductor-note\n${PHONE_A2UI_NOTE}\n\`\`\``);
  });

  it('shows form answers readably and maps chat.get messages by role', () => {
    const answer = formatA2uiActionReply({ name: 'go', surfaceId: 's', sourceComponentId: 'b', timestamp: 't', context: {}, userMessage: 'Go' });
    expect(phoneUserText(answer)).toBe('Go (form response)');
    const value = phoneChatVisuals({ thread: {}, messages: [{ role: 'user', content: answer }, { role: 'assistant', content: chart }] }) as { messages: Array<{ content: string }> };
    expect(value.messages[0]!.content).toBe('Go (form response)');
    expect(value.messages[1]!.content).toContain('conductor-image');
  });

  it('registers charts, diagrams and mermaid as framed visuals, and shows unfinished ones as drawing', () => {
    const seen: Array<{ kind: VisualKind; code: string }> = [];
    const register = (kind: VisualKind, code: string): string => { seen.push({ kind, code }); return String(seen.length).padStart(40, 'a'); };
    const out = phoneVisuals(`A\n${chart}\nB\n\`\`\`html\n<svg viewBox="0 0 10 10"></svg>\n\`\`\`\n\`\`\`mermaid\ngraph TD; A-->B\n\`\`\``, register);
    expect(seen.map((v) => v.kind)).toEqual(['chart', 'html', 'mermaid']);
    expect(out).toContain(`\`\`\`conductor-visual\n${'1'.padStart(40, 'a')} chart\n\`\`\``);
    expect(out).toContain(`\`\`\`conductor-visual\n${'3'.padStart(40, 'a')} mermaid\n\`\`\``);
    const table = /```conductor-table\n([A-Za-z0-9+/=]+)\n```/.exec(out);
    expect(JSON.parse(Buffer.from(table![1]!, 'base64').toString())).toEqual({ title: '', header: ['', 'v'], rows: [['Jan', '3']] });
    expect(phoneVisuals('Here\n```html\n<svg', register)).toBe('Here\n```conductor-drawing\nvisual\n```');
    expect(phoneVisuals('```chart\n{"type":', register)).toBe('```conductor-drawing\nchart\n```');
  });

  it('builds a frame page whose scripts all carry the nonce, with agent scripts removed', () => {
    const html = visualDocument('a'.repeat(40), { kind: 'html', code: '<svg onload="x()"><script>evil()</script><rect/></svg>' }, true, 'N0NCE');
    expect(html).not.toContain('evil()');
    expect(html).not.toContain('onload');
    expect([...html.matchAll(/<script(?![^>]*nonce="N0NCE")/g)]).toHaveLength(0);
    expect(html).toContain('cv-root');
    const mermaid = visualDocument('b'.repeat(40), { kind: 'mermaid', code: 'graph TD; A--></pre><script>x</script>' }, false, 'N0NCE');
    expect(mermaid).toContain('src="/v/mermaid.js"');
    expect(mermaid).toContain('&lt;/pre&gt;&lt;script&gt;');
    const drawn = visualDocument('c'.repeat(40), { kind: 'chart', code: chart.slice(9, -4) }, false, 'N0NCE');
    expect(drawn).toContain('<svg');
  });
});
