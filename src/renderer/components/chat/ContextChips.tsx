import { Files, Globe, MessagesSquare, SquareTerminal, TextQuote, X, type LucideIcon } from 'lucide-react';
import type { ContextItem, ContextKind } from './drafting';
import { openContextSource } from '../desk/controls';

const ICONS: Record<ContextKind, LucideIcon> = { file: Files, terminal: SquareTerminal, browser: Globe, thread: MessagesSquare, review: TextQuote, selection: TextQuote };
/** Kinds whose source the desk can show again. */
const REOPENS: ReadonlySet<ContextKind> = new Set(['file', 'terminal', 'browser', 'thread']);

/** Context added from the desk tools, above the prompt: click to reopen the source, × to remove. */
export function ContextChips({ items, onRemove, disabled = false }: { items: readonly ContextItem[]; onRemove: (id: string) => void; disabled?: boolean }): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <ul aria-label="Context for this message" className="flex flex-wrap gap-1.5 px-3 pt-3">
      {items.map((item) => {
        const Icon = ICONS[item.kind];
        const reopens = REOPENS.has(item.kind);
        return (
          <li key={item.id} className="flex max-w-64 min-w-0 items-center rounded-full border border-border bg-surface-raised text-xs text-foreground">
            <button type="button" disabled={!reopens} title={item.payload.slice(0, 400)} aria-label={reopens ? `Open ${item.label}` : item.label}
              onClick={() => { openContextSource(item); }}
              className="flex min-w-0 cursor-pointer items-center gap-1.5 py-1 ps-2.5 pe-1 hover:text-primary disabled:cursor-default disabled:hover:text-foreground">
              <Icon size={12} className="shrink-0 text-muted-foreground" />
              <span className="truncate">{item.label}</span>
            </button>
            <button type="button" disabled={disabled} aria-label={`Remove ${item.label}`} title="Remove"
              onClick={() => { onRemove(item.id); }}
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
              <X size={11} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
