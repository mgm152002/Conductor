import { splitA2uiActionReply } from '@shared/a2ui';
import { chartSourceToSvg } from '@shared/chart/draw';

// The phone web app is a tiny vanilla page with no chart or A2UI renderer,
// so the Mac prepares those blocks before replies leave it: a ```chart block
// becomes a ready-drawn SVG image, and an ```a2ui block (interactive UI that
// answers back to the agent) becomes a short note, because the phone cannot
// send its actions. The phone shows both as dedicated fences.

const CHART = /```chart[^\S\r\n]*\r?\n([\s\S]*?)```/g;
const A2UI = /```a2ui[^\S\r\n]*\r?\n[\s\S]*?(?:```|$)/g;

export const PHONE_A2UI_NOTE = 'This reply has an interactive form. Open the chat in Conductor on your Mac to respond to it.';

export function phoneVisuals(text: string): string {
  if (!text.includes('```')) return text;
  return text
    .replace(CHART, (whole, source: string) => {
      const svg = chartSourceToSvg(source);
      return svg === null ? whole : `\`\`\`conductor-image\ndata:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}\n\`\`\``;
    })
    .replace(A2UI, `\`\`\`conductor-note\n${PHONE_A2UI_NOTE}\n\`\`\``);
}

/** A user's answer to interactive UI shows as its readable line, not the action JSON. */
export function phoneUserText(text: string): string {
  const { display, action } = splitA2uiActionReply(text);
  return action === null ? text : `${display} (form response)`;
}

/** Prepare a chat.get result's messages for the phone. */
export function phoneChatVisuals(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const conversation = value as { messages?: unknown };
  if (!Array.isArray(conversation.messages)) return value;
  return {
    ...conversation,
    messages: conversation.messages.map((message: unknown) => {
      const m = message as { role?: unknown; content?: unknown };
      if (m === null || typeof m !== 'object' || typeof m.content !== 'string') return message;
      return { ...m, content: m.role === 'assistant' ? phoneVisuals(m.content) : phoneUserText(m.content) };
    }),
  };
}
