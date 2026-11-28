import { describe, expect, it } from 'vitest';
import { PHONE_A2UI_NOTE, phoneChatVisuals, phoneUserText, phoneVisuals } from '../../../src/main/phone/phone-visuals';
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
});
