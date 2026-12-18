import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/cn';
import { CheckIcon, ChevronDownIcon, SearchIcon } from './icons';

// A select that renders its options as a real menu (logos, subtitles,
// disabled rows) instead of the OS-native dropdown. The menu is portalled
// to <body> with fixed positioning so it is never clipped by the
// composer's scroll area; it flips above the trigger when space runs out.

export interface MenuOption {
  value: string;
  label: string;
  /** Small line under the label, e.g. a tier note. */
  hint?: string;
  /** Leading visual, usually a <BrandMark>. */
  mark?: React.ReactNode;
  disabled?: boolean;
}

export function MenuSelect({ value, options, onChange, label, disabled, variant = 'pill', className, title, searchable = false, icon }: {
  value: string;
  options: MenuOption[];
  onChange: (value: string) => void;
  /** Accessible name for the trigger and menu. */
  label: string;
  disabled?: boolean | undefined;
  variant?: 'pill' | 'box';
  className?: string | undefined;
  title?: string | undefined;
  /** Show a filter input at the top of the menu (long model lists). */
  searchable?: boolean;
  /** Render the trigger as this icon alone (a toolbar icon button). */
  icon?: React.ReactNode;
}): React.JSX.Element {
  const id = useId();
  const [query, setQuery] = useState('');
  const visible = query === '' ? options : options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase()));
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number; above: boolean } | null>(null);
  const open = pos !== null;
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value) ?? options[0];

  const iconOnly = icon !== undefined;
  const place = useCallback((): void => {
    const el = trigger.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const height = Math.min(320, options.length * 36 + 10 + (searchable ? 37 : 0));
    const flip = below < height && above > below;
    const width = Math.min(Math.max(rect.width, iconOnly ? 280 : 200), window.innerWidth - 16);
    const preferred = iconOnly ? rect.right - width : rect.left;
    setPos({
      left: Math.max(8, Math.min(preferred, window.innerWidth - width - 8)),
      top: flip ? window.innerHeight - rect.top + 4 : rect.bottom + 4,
      maxHeight: Math.min(320, flip ? above : below),
      width,
      above: flip,
    });
  }, [iconOnly, options.length, searchable]);

  useLayoutEffect(() => {
    if (!open) return;
    const reposition = (event: Event): void => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return;
      place();
    };
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event): void => {
      if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setPos(null);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    const panel = menu.current;
    const selectedItem = panel?.querySelector<HTMLElement>('[aria-checked="true"]:enabled');
    const target = panel?.querySelector('input') ?? selectedItem ?? panel?.querySelector<HTMLElement>('button:enabled') ?? panel;
    target?.focus({ preventScroll: true });
    selectedItem?.scrollIntoView?.({ block: 'nearest' });
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  const toggle = (): void => {
    setQuery('');
    if (open) setPos(null);
    else place();
  };

  const pick = (option: MenuOption): void => {
    if (option.disabled) return;
    onChange(option.value);
    setPos(null);
    trigger.current?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={title}
        aria-controls={open ? id : undefined}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            if (!open) toggle();
          }
        }}
        className={cn(
          'flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-1.5 text-xs whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:cursor-default disabled:opacity-60',
          icon !== undefined
            ? 'size-7 justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground'
            : variant === 'pill'
            ? 'rounded-full pr-2 pl-2.5 text-muted-foreground hover:bg-accent hover:text-foreground'
            : 'h-8 w-full rounded-lg border border-input bg-card px-2.5 text-foreground hover:border-border-strong',
          className,
        )}
      >
        {icon !== undefined ? icon : (
          <>
            {selected?.mark !== undefined ? <span className="flex shrink-0 items-center text-foreground/80">{selected.mark}</span> : null}
            <span className="min-w-0 truncate">{selected?.label ?? value}</span>
            <ChevronDownIcon size={11} className={cn('shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-180')} />
          </>
        )}
      </button>
      {pos !== null && typeof document !== 'undefined' ? createPortal(
        <div
          ref={menu}
          id={id}
          tabIndex={-1}
          role="menu"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape' || event.key === 'Tab') {
              if (event.key === 'Escape') event.preventDefault();
              event.stopPropagation();
              setPos(null);
              trigger.current?.focus({ preventScroll: true });
              return;
            }
            const typing = event.target instanceof HTMLInputElement;
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) ||
                (typing && (event.key === 'Home' || event.key === 'End'))) return;
            event.preventDefault();
            event.stopPropagation();
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:enabled'));
            const index = items.findIndex((item) => item === document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
              event.key === 'ArrowDown' ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
            if (searchable && index === 0 && event.key === 'ArrowUp') event.currentTarget.querySelector('input')?.focus();
            else items[next]?.focus();
          }}
          aria-label={label}
          style={{ left: pos.left, width: pos.width, maxHeight: pos.maxHeight, ...(pos.above ? { bottom: pos.top } : { top: pos.top }) }}
          className="animate-pop-in fixed z-50 flex max-h-80 flex-col overflow-hidden rounded-xl border border-border bg-surface-raised shadow-pop"
        >
          {searchable ? (
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-2.5 py-2">
              <SearchIcon size={13} className="shrink-0 text-muted-foreground" />
              <input
                value={query}
                onChange={(event) => { setQuery(event.target.value); }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); const first = visible.find((o) => !o.disabled); if (first !== undefined) pick(first); }
                }}
                placeholder={`Search ${label.toLowerCase()}…`}
                aria-label={`Search ${label.toLowerCase()}`}
                className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
              />
              {query !== '' ? <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); menu.current?.querySelector('input')?.focus(); }} className="shrink-0 cursor-pointer text-xs text-muted-foreground hover:text-foreground">✕</button> : null}
            </div>
          ) : null}
          <div className="min-h-0 overflow-y-auto overscroll-contain p-1">
          {visible.length === 0 ? <p className="px-2 py-3 text-xs text-muted-foreground">No matches</p> : null}
          {visible.map((option) => (
            <button
              key={option.value || '__auto__'}
              type="button"
              role="menuitemradio"
              title={option.label}
              aria-checked={option.value === value}
              disabled={option.disabled}
              onClick={() => { pick(option); }}
              className={cn(
                'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-45',
                option.value === value ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {option.mark !== undefined ? <span className="flex w-4 shrink-0 items-center justify-center text-foreground/85">{option.mark}</span> : <span className="w-4 shrink-0" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{option.label}</span>
                {option.hint !== undefined ? <span className="block truncate text-3xs text-muted-foreground">{option.hint}</span> : null}
              </span>
              {option.value === value ? <CheckIcon size={12} className="shrink-0 text-primary" /> : null}
            </button>
          ))}
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
