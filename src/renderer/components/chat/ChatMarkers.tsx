import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePreferences } from '../../stores/preferences';
import { cn } from '../../lib/cn';
import { relativeTime } from '../../lib/time';

export interface ChatMarkerItem {
  /** Unique id matching `data-chat-marker` or `data-turn` inside the scroller. */
  id: string;
  /** Preview label shown when hovering or focusing this marker. */
  label: string;
  /** Optional ISO timestamp shown in the hover preview. */
  at?: string | undefined;
  /** True when this message/turn is currently streaming or running. */
  live?: boolean | undefined;
}

export interface ChatMarkersProps {
  /** Scroll container holding the conversation messages. */
  scrollerRef: React.RefObject<HTMLElement | null>;
  /** Ordered list of jumpable markers (one per turn / prompt). */
  items: readonly ChatMarkerItem[];
  /** Bottom clearance (e.g. floating composer height in px) so the rail centers in the visible area. */
  bottomOffset?: number | undefined;
  /** Compact spacing and narrower preview for side panels. */
  compact?: boolean | undefined;
  /** Optional class override for positioning (e.g. clearing a floating details card). */
  className?: string | undefined;
}

function escapeAttr(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function findMarkerTarget(container: HTMLElement, id: string): HTMLElement | null {
  const escaped = escapeAttr(id);
  return (
    container.querySelector<HTMLElement>(`[data-chat-marker="${escaped}"]`)
    ?? container.querySelector<HTMLElement>(`[data-turn="${escaped}"]`)
    ?? document.getElementById(`turn-${id}`)
  );
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function previewText(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  return cleaned === '' ? 'Message' : cleaned;
}

/**
 * Vertical chat navigation rail: crisp horizontal tick markers that illuminate
 * for every message currently visible in the viewport, ripple smoothly on hover
 * with a floating preview card, and support click or drag-scrubbing to jump.
 */
export const ChatMarkers = memo(function ChatMarkers({
  scrollerRef,
  items,
  bottomOffset = 0,
  compact = false,
  className,
}: ChatMarkersProps): React.JSX.Element | null {
  const enabled = usePreferences((s) => s.minimap);
  const reduceMotion = usePreferences((s) => s.reduceMotion);
  const [visibleIds, setVisibleIds] = useState<ReadonlySet<string>>(() => new Set());
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [hoverY, setHoverY] = useState<number>(0);

  const navRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const scrubbingRef = useRef(false);
  const flashTimerRef = useRef<number | null>(null);
  const flashedElRef = useRef<HTMLElement | null>(null);

  const itemIdsKey = useMemo(() => items.map((item) => item.id).join('\0'), [items]);

  const measureVisible = useCallback(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || items.length === 0) return;

    const scrollerRect = scroller.getBoundingClientRect();
    if (scrollerRect.height <= 0) {
      // Fallback for non-layout test environments: highlight the latest item.
      const last = items[items.length - 1];
      if (last !== undefined) {
        const next = new Set<string>([last.id]);
        setVisibleIds((prev) => (sameSet(prev, next) ? prev : next));
      }
      return;
    }

    const effectiveBottom = Math.min(bottomOffset, scrollerRect.height * 0.45);
    const viewTop = scrollerRect.top + 8;
    const viewBottom = scrollerRect.bottom - effectiveBottom - 8;
    const viewCenter = (viewTop + viewBottom) / 2;

    const next = new Set<string>();
    let closestId: string | null = null;
    let closestDist = Number.POSITIVE_INFINITY;

    for (const item of items) {
      const el = findMarkerTarget(scroller, item.id);
      if (el === null) continue;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0 && rect.width <= 0) continue;

      const overlaps = rect.bottom > viewTop + 10 && rect.top < viewBottom - 10;
      if (overlaps) {
        next.add(item.id);
      }

      const center = (rect.top + rect.bottom) / 2;
      const dist = Math.abs(center - viewCenter);
      if (dist < closestDist) {
        closestDist = dist;
        closestId = item.id;
      }
    }

    if (next.size === 0) {
      if (closestId !== null) {
        next.add(closestId);
      } else {
        const fallback = items[items.length - 1];
        if (fallback !== undefined) next.add(fallback.id);
      }
    }

    setVisibleIds((prev) => (sameSet(prev, next) ? prev : next));
  }, [scrollerRef, items, bottomOffset]);

  // Track scroll, resize, and content height changes with rAF coalescing.
  useEffect(() => {
    if (!enabled || items.length < 2) return;
    const scroller = scrollerRef.current;
    if (scroller === null) return;

    let frame: number | null = null;
    const schedule = (): void => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        measureVisible();
      });
    };

    schedule();
    scroller.addEventListener('scroll', schedule, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(scroller);
      if (scroller.firstElementChild instanceof HTMLElement) {
        resizeObserver.observe(scroller.firstElementChild);
      }
    }

    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', schedule);
      resizeObserver?.disconnect();
    };
  }, [enabled, items.length, itemIdsKey, scrollerRef, measureVisible]);

  // Keep the active tick scrolled into view inside the rail for very long chats.
  useEffect(() => {
    if (!enabled || visibleIds.size === 0 || hoveredIndex !== null) return;
    const list = listRef.current;
    if (list === null || list.scrollHeight <= list.clientHeight) return;

    let lastVisibleId: string | null = null;
    for (let i = items.length - 1; i >= 0; i--) {
      if (visibleIds.has(items[i]!.id)) {
        lastVisibleId = items[i]!.id;
        break;
      }
    }
    if (lastVisibleId === null) return;
    const btn = buttonRefs.current.get(lastVisibleId);
    if (btn === undefined) return;

    const btnTop = btn.offsetTop;
    const btnBottom = btnTop + btn.offsetHeight;
    if (btnTop < list.scrollTop + 12) {
      list.scrollTop = Math.max(0, btnTop - 12);
    } else if (btnBottom > list.scrollTop + list.clientHeight - 12) {
      list.scrollTop = btnBottom - list.clientHeight + 12;
    }
  }, [enabled, visibleIds, items, hoveredIndex]);

  // End pointer scrubbing anywhere in the window.
  useEffect(() => {
    const endScrub = (): void => { scrubbingRef.current = false; };
    window.addEventListener('pointerup', endScrub);
    window.addEventListener('pointercancel', endScrub);
    return () => {
      window.removeEventListener('pointerup', endScrub);
      window.removeEventListener('pointercancel', endScrub);
    };
  }, []);

  // Clean up any active target highlight timer on unmount.
  useEffect(() => () => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashedElRef.current?.classList.remove('chat-marker-target-flash');
  }, []);

  const flashTarget = useCallback((el: HTMLElement) => {
    if (reduceMotion) return;
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashedElRef.current?.classList.remove('chat-marker-target-flash');
    // Force reflow so re-jumping to the same element replays the pulse.
    void el.offsetWidth;
    el.classList.add('chat-marker-target-flash');
    flashedElRef.current = el;
    flashTimerRef.current = window.setTimeout(() => {
      el.classList.remove('chat-marker-target-flash');
      if (flashedElRef.current === el) flashedElRef.current = null;
      flashTimerRef.current = null;
    }, 900);
  }, [reduceMotion]);

  const jumpTo = useCallback((id: string, instant = false) => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const target = findMarkerTarget(scroller, id);
    if (target === null) return;

    const prefersReduced = reduceMotion || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const behavior: ScrollBehavior = instant || prefersReduced ? 'auto' : 'smooth';

    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (scrollerRect.height > 0 && typeof scroller.scrollTo === 'function') {
      const top = Math.max(0, scroller.scrollTop + (targetRect.top - scrollerRect.top) - 20);
      scroller.scrollTo({ top, behavior });
    } else if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'start', behavior });
    }

    if (!instant) {
      flashTarget(target);
    }
  }, [scrollerRef, reduceMotion, flashTarget]);

  const updateHoverAnchor = useCallback((index: number, button: HTMLButtonElement) => {
    setHoveredIndex(index);
    const nav = navRef.current;
    if (nav === null) return;
    const navRect = nav.getBoundingClientRect();
    const btnRect = button.getBoundingClientRect();
    const center = btnRect.top - navRect.top + btnRect.height / 2;
    const clamped = Math.max(24, Math.min(Math.max(24, navRect.height - 24), center));
    setHoverY(clamped);
  }, []);

  if (!enabled || items.length < 2) return null;

  const dense = items.length > 28;
  const hoveredItem = hoveredIndex !== null ? items[hoveredIndex] : undefined;

  return (
    <div
      className={cn(
        'pointer-events-none absolute top-0 z-20 flex items-center justify-end select-none',
        compact ? 'right-1.5' : 'right-2.5',
        className,
      )}
      style={{ bottom: bottomOffset }}
    >
      <nav
        ref={navRef}
        aria-label="Conversation markers"
        className="pointer-events-auto relative flex max-h-[min(68%,calc(100%-28px))] flex-col items-end py-1.5"
        onPointerLeave={() => { setHoveredIndex(null); }}
      >
        <div
          ref={listRef}
          className="chat-markers-list flex flex-col items-end overflow-y-auto py-1"
        >
          {items.map((item, index) => {
            const isVisible = visibleIds.has(item.id);
            const dist = hoveredIndex === null ? Number.POSITIVE_INFINITY : Math.abs(index - hoveredIndex);
            const isHovered = dist === 0;
            const isNear1 = dist === 1;
            const isNear2 = dist === 2;

            // Dynamic wave width & height (spring-interpolated via .chat-marker-bar).
            const baseWidth = compact ? 10 : 12;
            const activeWidth = compact ? 13 : 15;
            let width = isVisible ? activeWidth : baseWidth;
            if (isHovered) width = compact ? 18 : 22;
            else if (isNear1) width = Math.max(width, compact ? 15 : 17);
            else if (isNear2) width = Math.max(width, compact ? 12 : 14);

            const height = isHovered ? 2.5 : 2;
            const label = previewText(item.label);

            return (
              <button
                key={item.id}
                ref={(el) => {
                  if (el !== null) buttonRefs.current.set(item.id, el);
                  else buttonRefs.current.delete(item.id);
                }}
                type="button"
                data-marker-id={item.id}
                data-active={isVisible ? 'true' : 'false'}
                aria-label={`Jump to message ${index + 1}: ${label.slice(0, 80)}`}
                aria-current={isVisible ? 'true' : undefined}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  scrubbingRef.current = true;
                  updateHoverAnchor(index, event.currentTarget);
                  jumpTo(item.id, false);
                }}
                onPointerEnter={(event) => {
                  updateHoverAnchor(index, event.currentTarget);
                  if (scrubbingRef.current) {
                    jumpTo(item.id, true);
                  }
                }}
                onFocus={(event) => {
                  updateHoverAnchor(index, event.currentTarget);
                }}
                onBlur={() => {
                  setHoveredIndex((current) => (current === index ? null : current));
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    jumpTo(item.id, false);
                  }
                }}
                className={cn(
                  'chat-marker-enter group/marker flex shrink-0 cursor-pointer items-center justify-end outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-sm',
                  compact ? 'w-6 pr-0.5' : 'w-7 pr-1',
                  dense ? 'py-[2.5px]' : 'py-[3.5px]',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'chat-marker-bar block rounded-full',
                    isHovered
                      ? 'bg-foreground opacity-100'
                      : isVisible
                        ? 'bg-foreground/95 opacity-100'
                        : isNear1
                          ? 'bg-muted-foreground/65 opacity-100'
                          : isNear2
                            ? 'bg-muted-foreground/48 opacity-100'
                            : 'bg-muted-foreground/32 opacity-90',
                    item.live === true && 'chat-marker-live bg-foreground',
                  )}
                  style={{ width, height }}
                />
              </button>
            );
          })}
        </div>

        {hoveredItem !== undefined && hoveredIndex !== null ? (
          <div
            role="tooltip"
            className="pointer-events-none absolute right-full mr-2 transition-[transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              top: 0,
              transform: `translateY(calc(${Math.round(hoverY)}px - 50%))`,
            }}
          >
            <div
              className={cn(
                'chat-marker-popover dropdown-glass rounded-xl border border-border px-2.5 py-2 text-left shadow-pop',
                compact ? 'w-44' : 'w-56',
              )}
            >
              <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-medium text-muted-foreground tabular-nums">
                <span className="text-foreground/85">{hoveredIndex + 1} / {items.length}</span>
                {hoveredItem.live === true ? (
                  <span className="inline-flex items-center gap-1 text-primary">
                    <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                    Live
                  </span>
                ) : null}
                {hoveredItem.at !== undefined ? (
                  <span className="ms-auto">{relativeTime(hoveredItem.at)}</span>
                ) : null}
              </div>
              <p className="line-clamp-2 text-xs leading-snug text-foreground/90 [overflow-wrap:anywhere]">
                {previewText(hoveredItem.label)}
              </p>
            </div>
          </div>
        ) : null}
      </nav>
    </div>
  );
});
