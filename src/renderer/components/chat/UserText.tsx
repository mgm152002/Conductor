import { splitA2uiActionReply } from '@shared/a2ui';
import { SparklesIcon } from '../ui/icons';

// A user's message as shown in their bubble. An answer to interactive agent
// UI carries the A2UI action for the agent in a fenced block; the bubble
// shows only the readable line, marked as a form response.

export function UserText({ text }: { text: string }): React.JSX.Element {
  const { display, action } = splitA2uiActionReply(text);
  return (
    <>
      <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{display}</p>
      {action !== null ? (
        <span className="mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background/60 px-2 py-0.5 text-3xs text-muted-foreground" title={`A2UI action "${action.name}"`}>
          <SparklesIcon size={10} />
          <span className="truncate">Form response</span>
        </span>
      ) : null}
    </>
  );
}
