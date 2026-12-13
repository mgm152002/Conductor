import { ArrowDown } from 'lucide-react';
import { cn } from '../../lib/cn';

/**
 * Floating T3-style "Scroll to bottom" button that appears above the composer
 * whenever the user scrolls up in a conversation.
 */
export function ScrollToBottomButton({
  visible,
  onClick,
  bottomOffset = 0,
  streaming = false,
  compact = false,
  className,
}: {
  visible: boolean;
  onClick: () => void;
  /** Height (px) of the docked composer beneath the button. */
  bottomOffset?: number;
  /** Shows a subtle pulse dot when new content is actively streaming below. */
  streaming?: boolean;
  /** Icon-only circle for narrow side panels. */
  compact?: boolean;
  className?: string;
}): React.JSX.Element | null {
  if (!visible) return null;

  return (
    <div
      className={cn('pointer-events-none absolute inset-x-0 z-20 flex justify-center', className)}
      style={{ bottom: bottomOffset + 12 }}
    >
      <button
        type="button"
        onClick={onClick}
        aria-label="Scroll to bottom"
        title="Scroll to bottom"
        className={cn(
          'animate-pop-in pointer-events-auto inline-flex cursor-pointer items-center justify-center rounded-full border border-border/90 bg-surface-raised/95 text-xs font-medium text-foreground shadow-pop backdrop-blur-md transition-all hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring active:scale-[0.97]',
          compact ? 'size-8' : 'h-8 gap-1.5 px-3',
        )}
      >
        {streaming ? (
          <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden="true" />
        ) : null}
        {!compact ? <span>Scroll to bottom</span> : null}
        <ArrowDown size={13.5} className="shrink-0" />
      </button>
    </div>
  );
}
