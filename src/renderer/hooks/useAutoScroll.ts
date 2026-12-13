import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface AutoScrollOptions {
  /** Changing this key (e.g. thread ID) re-engages sticky bottom scrolling. */
  resetKey: string | number | null | undefined;
  /** Distance from bottom (px) within which auto-scroll stays locked. */
  threshold?: number;
}

export interface AutoScrollHandle {
  ref: React.RefObject<HTMLDivElement | null>;
  onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
  /** True when the user has scrolled up away from the bottom. */
  showJump: boolean;
  /** Pin back to the bottom and scroll there. */
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  /** Schedule a bottom-pin if sticky mode is currently active. */
  follow: () => void;
}

function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-reduce-motion')) return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}

/**
 * Keeps a chat scroller pinned to the bottom while text streams in (via
 * ResizeObserver + MutationObserver on the content), immediately pauses
 * when the user scrolls up, and exposes `showJump` + `scrollToBottom` for
 * a floating "Scroll to bottom" button.
 */
export function useAutoScroll({ resetKey, threshold = 80 }: AutoScrollOptions): AutoScrollHandle {
  const ref = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const lastScrollTop = useRef(0);
  const lastScrollHeight = useRef(0);
  const frame = useRef<number | null>(null);

  const pinNow = useCallback(() => {
    const el = ref.current;
    if (el === null || !stick.current) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTop.current = el.scrollTop;
    lastScrollHeight.current = el.scrollHeight;
  }, []);

  const follow = useCallback(() => {
    if (!stick.current || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      pinNow();
    });
  }, [pinNow]);

  const scrollToBottom = useCallback((behavior?: ScrollBehavior) => {
    const el = ref.current;
    stick.current = true;
    setShowJump(false);
    if (el === null) return;
    const resolved: ScrollBehavior = behavior ?? (prefersReducedMotion() ? 'auto' : 'smooth');
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: resolved });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    lastScrollTop.current = el.scrollHeight;
    lastScrollHeight.current = el.scrollHeight;
  }, []);

  // Re-engage auto-scroll when switching threads/chats.
  useLayoutEffect(() => {
    stick.current = true;
    setShowJump(false);
    pinNow();
  }, [resetKey, pinNow]);

  // Follow content growth during smooth token streaming, image loads, and expansions.
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;

    const handleGrowth = () => {
      if (stick.current) {
        follow();
      } else {
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        setShowJump(distance > threshold && el.scrollHeight > el.clientHeight + 40);
      }
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleGrowth);
      resizeObserver.observe(el);
      if (el.firstElementChild !== null) {
        resizeObserver.observe(el.firstElementChild);
      }
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        if (resizeObserver !== null && el.firstElementChild !== null) {
          resizeObserver.observe(el.firstElementChild);
        }
        handleGrowth();
      });
      mutationObserver.observe(el, { childList: true, subtree: true, characterData: true });
    }

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    };
  }, [resetKey, threshold, follow]);

  const onScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distance <= threshold;
    const scrolledUp = el.scrollTop < lastScrollTop.current - 2;
    const grewWithoutUserScroll = el.scrollHeight > lastScrollHeight.current && !scrolledUp;

    lastScrollTop.current = el.scrollTop;
    lastScrollHeight.current = el.scrollHeight;

    if (atBottom) {
      stick.current = true;
      setShowJump(false);
    } else if (!grewWithoutUserScroll) {
      // User intentionally scrolled away from the bottom.
      stick.current = false;
      setShowJump(el.scrollHeight > el.clientHeight + 40);
    }
  }, [threshold]);

  return { ref, onScroll, showJump, scrollToBottom, follow };
}
