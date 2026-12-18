import { HostBadge } from '../components/ui/HostBadge';

// Page shell for the non-thread screens: a thin header with the title and the
// screen's controls, and a scrolling content column below it.
interface ScreenScaffoldProps {
  title: string;
  /** Kept for call sites; not shown. Screens say what they are through their content. */
  description?: string;
  /** Optional controls at the right of the header. */
  actions?: React.ReactNode;
  /** Kept for call sites; not shown. */
  icon?: React.ReactNode;
  /** Content width: narrative screens stay narrow, boards and desks open up. */
  layout?: 'ledger' | 'wide' | 'dashboard' | 'workbench';
  /** Stable screen id, exposed as data-screen for per-screen styling. */
  screen?: string;
  children?: React.ReactNode;
}

const LAYOUTS = {
  // WorkspacePageContainer widths: readable, wide, expanded.
  ledger: 'max-w-4xl',
  wide: 'max-w-4xl',
  dashboard: 'max-w-5xl',
  workbench: 'max-w-[84rem]',
} as const;

export function ScreenScaffold({ title, actions, layout = 'ledger', screen, children }: ScreenScaffoldProps): React.JSX.Element {
  return (
    <section data-screen={screen} className="flex h-full min-h-0 flex-col bg-background" aria-labelledby="screen-title">
      <header className="window-header flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-[var(--chrome)] px-5 py-2">
        <div className="flex min-w-fit flex-1 items-center gap-2.5">
          <h1 id="screen-title" className="min-w-0 truncate text-sm font-semibold tracking-[-0.015em] text-foreground">{title}</h1>
          <HostBadge />
        </div>
        {actions !== undefined ? <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]">
        <div className={`mx-auto flex w-full ${LAYOUTS[layout]} flex-col gap-7 px-4 pt-6 pb-12 sm:px-6 lg:px-8`}>
          {children !== undefined ? children : <p className="py-10 text-center text-sm text-muted-foreground">Not built yet.</p>}
        </div>
      </div>
    </section>
  );
}

/** Two-section switch shared by the workspace screens. */
export function ScreenTabs<T extends string>({ screen, label, options, value, onChange, disabled }: {
  screen: string;
  label: string;
  options: readonly [readonly [T, string], readonly [T, string]];
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <div role="tablist" aria-label={label} className="seg-control">
      {options.map(([id, title], index) => (
        <button key={id} type="button" role="tab" id={`${screen}-tab-${id}`}
          aria-controls={`${screen}-section-${id}`} aria-selected={value === id}
          tabIndex={value === id ? 0 : -1} data-active={value === id} disabled={disabled}
          className="seg-item text-[13px] focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
          onClick={() => { if (value !== id) onChange(id); }}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
            const tab = event.currentTarget.parentElement?.querySelectorAll('button')[next];
            tab?.focus();
            tab?.click();
          }}>{title}</button>
      ))}
    </div>
  );
}
