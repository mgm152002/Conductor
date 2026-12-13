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
  const programmaticScroll = useRef(false);
  const smoothScrolling = useRef(false);
  const frame = useRef<number | null>(null);

  const pinNow = useCallback(() => {
    const el = ref.current;
    if (el === null || !stick.current) return;
    if (el.closest('[data-find-active="true"]') !== null) return;
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (Math.abs(el.scrollTop - maxScrollTop) > 0.5) {
      programmaticScroll.current = true;
      el.scrollTop = maxScrollTop;
    }
    lastScrollTop.current = el.scrollTop;
    lastScrollHeight.current = el.scrollHeight;
  }, []);

  const follow = useCallback(() => {
    if (!stick.current) return;
    pinNow();
    if (frame.current !== null) return;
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
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const resolved: ScrollBehavior = behavior ?? (prefersReducedMotion() ? 'auto' : 'smooth');
    programmaticScroll.current = true;
    smoothScrolling.current = resolved === 'smooth' && Math.abs(el.scrollTop - maxScrollTop) > 1;
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: maxScrollTop, behavior: resolved });
    } else {
      el.scrollTop = maxScrollTop;
    }
    lastScrollTop.current = el.scrollTop;
    lastScrollHeight.current = el.scrollHeight;
  }, []);

  // Re-engage auto-scroll when switching threads/chats and disable browser
  // scroll anchoring so DOM reflows during streaming never fight pinning.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el !== null) {
      el.style.overflowAnchor = 'none';
    }
    stick.current = true;
    smoothScrolling.current = false;
    setShowJump(false);
    pinNow();
  }, [resetKey, pinNow]);

  // Follow content growth during smooth token streaming, image loads, and expansions.
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    el.style.overflowAnchor = 'none';

    const handleGrowth = () => {
      if (stick.current) {
        // Pin synchronously inside ResizeObserver / MutationObserver (both run
        // before paint) so streaming text never renders a 1-frame unpinned jump.
        pinNow();
      } else {
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        setShowJump(distance > threshold && el.scrollHeight > el.clientHeight + 40);
      }
    };

    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        smoothScrolling.current = false;
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: true });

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
      el.removeEventListener('wheel', handleWheel);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    };
  }, [resetKey, threshold, pinNow]);

  const onScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const distance = maxScrollTop - el.scrollTop;
    const atBottom = distance <= threshold;
    const scrolledUp = el.scrollTop < lastScrollTop.current - 2;
    const grewWithoutUserScroll = el.scrollHeight > lastScrollHeight.current && !scrolledUp;
    const shrankWhileStuck = stick.current && el.scrollHeight < lastScrollHeight.current && atBottom;

    lastScrollTop.current = el.scrollTop;
    lastScrollHeight.current = el.scrollHeight;

    if (programmaticScroll.current) {
      programmaticScroll.current = false;
      if (atBottom) {
        smoothScrolling.current = false;
        stick.current = true;
        setShowJump(false);
        return;
      }
      if (smoothScrolling.current && !scrolledUp) {
        return;
      }
    }

    if (smoothScrolling.current) {
      if (atBottom) {
        smoothScrolling.current = false;
        stick.current = true;
        setShowJump(false);
        return;
      }
      if (!scrolledUp) {
        return;
      }
      smoothScrolling.current = false;
    }

    if (atBottom || shrankWhileStuck) {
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
