import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** Native dismissal and focus return, anchored to the invoking toolbar button. */
export function ActionPopover({ label, trigger, children, active }: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  active?: boolean;
}): React.JSX.Element {
  const id = useId();
  const anchor = `--actions-${id}`;
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        style={{ anchorName: anchor }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          event.stopPropagation();
          const panel = event.currentTarget.popoverTargetElement;
          if (!(panel instanceof HTMLElement)) return;
          if (!panel.matches(':popover-open')) event.currentTarget.click();
          const items = panel.querySelectorAll<HTMLElement>('button:enabled, a[href]');
          items[event.key === 'ArrowDown' ? 0 : items.length - 1]?.focus();
        }}
        title={label}
        aria-label={label}
        className={cn(
          'inline-flex h-7 min-w-7 shrink-0 px-1.5 cursor-pointer items-center justify-center gap-1 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring has-[+:popover-open]:bg-accent',
          active && 'bg-accent text-foreground',
        )}
      >
        {trigger}
      </button>
      <div
        id={id}
        role="group"
        aria-label={label}
        popover="auto"
        style={{
          positionAnchor: anchor,
          top: 'calc(anchor(bottom) + 6px)',
          right: 'max(8px, min(anchor(right), 100vw - 14.5rem))',
          positionTryFallbacks: 'flip-block',
        }}
        className="action-popover fixed inset-auto m-0 max-h-[70vh] w-56 max-w-[90vw] overflow-y-auto rounded-xl border border-border bg-popover p-1 text-foreground shadow-lg [-webkit-app-region:no-drag] [&>button]:h-auto [&>button]:min-h-8 [&>button]:w-full [&>button]:justify-start [&>button]:gap-2 [&>button]:rounded-lg [&>button]:px-2.5 [&>button]:py-1.5 [&>button]:text-left [&>button]:text-[13px] [&>button]:font-normal [&>button]:whitespace-normal [&>button]:text-foreground [&>button>svg]:text-muted-foreground"
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('button, a')) event.currentTarget.hidePopover();
        }}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, a[href]'));
          const index = items.findIndex((item) => item === document.activeElement);
          const next = event.key === 'Home' || (index < 0 && event.key === 'ArrowDown') ? 0 : event.key === 'End' || index < 0 ? items.length - 1 :
            (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}
      >
        {children}
      </div>
    </>
  );
}
