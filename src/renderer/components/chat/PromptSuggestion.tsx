import { ArrowUpIcon, SparklesIcon, XIcon } from '../ui/icons';
import { readLocal, saveLocal } from './drafting';

// A suggested next prompt, offered above the composer once a Work turn has
// completed: Accept puts it in the draft (it is not sent), Send sends it as
// the reply, Dismiss hides it for that turn.

const DISMISSED_KEY = 'conductor.suggestions.dismissed';
const MAX_DISMISSED = 200;

/** Whether the suggestion for this task was already used or dismissed. */
export function dismissedSuggestion(taskId: string): boolean {
  return readLocal<string[]>(DISMISSED_KEY, []).includes(taskId);
}

export function dismissSuggestion(taskId: string): void {
  const list = readLocal<string[]>(DISMISSED_KEY, []).filter((id) => id !== taskId);
  saveLocal(DISMISSED_KEY, [taskId, ...list].slice(0, MAX_DISMISSED));
}

export function PromptSuggestion({ text, onAccept, onSend, onDismiss }: {
  text: string; onAccept: () => void; onSend: () => void; onDismiss: () => void;
}): React.JSX.Element {
  const button = 'flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 text-2xs transition-colors focus-visible:outline-2 focus-visible:outline-ring';
  return (
    <div role="group" aria-label="Suggested next prompt" className="composer-glass mb-2 flex min-w-0 items-center gap-2 rounded-xl border border-border px-2.5 py-1.5 text-xs">
      <SparklesIcon size={12} className="shrink-0 text-primary" />
      <button type="button" onClick={onAccept} title="Put this in the message box" className="min-w-0 flex-1 cursor-pointer truncate text-left text-foreground hover:underline">
        {text}
      </button>
      <button type="button" onClick={onAccept} className={`${button} text-muted-foreground hover:bg-accent hover:text-foreground`}>Accept</button>
      <button type="button" onClick={onSend} aria-label="Send suggested prompt" className={`${button} bg-primary/12 text-primary hover:bg-primary/18`}>
        <ArrowUpIcon size={11} /> Send
      </button>
      <button type="button" onClick={onDismiss} aria-label="Dismiss suggestion" title="Dismiss"
        className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <XIcon size={12} />
      </button>
    </div>
  );
}
