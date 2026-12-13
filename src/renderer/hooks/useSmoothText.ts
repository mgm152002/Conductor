import { useEffect, useRef, useState } from 'react';

/**
 * Next revealed length for a streamed reply. Snapshots arrive in bursts
 * (every ~50 ms, sometimes a whole paragraph at once); revealing a share of
 * the backlog per frame keeps the text flowing like tokens instead of
 * jumping, and never falls more than a few frames behind a fast stream.
 */
export function nextRevealLength(shown: number, target: number, elapsedMs: number): number {
  if (shown >= target) return target;
  const backlog = target - shown;
  // ~90 chars/s baseline, faster as the backlog grows (clears it in ~250 ms).
  const step = Math.max(1, Math.round((elapsedMs / 1000) * Math.max(90, backlog * 4)));
  return Math.min(target, shown + step);
}

/**
 * Text revealed progressively while `live`; the full text otherwise. If the
 * new text doesn't extend what's shown (an edit or replacement), it jumps.
 */
export function useSmoothText(text: string, live: boolean): string {
  const [shown, setShown] = useState(() => (live ? 0 : text.length));
  const shownRef = useRef(shown);
  const prevText = useRef(text);

  useEffect(() => {
    const previous = prevText.current;
    prevText.current = text;
    const jump = (): void => { shownRef.current = text.length; setShown(text.length); };
    if (!live || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { jump(); return; }
    // A replacement rather than an extension: show it as is.
    if (!text.startsWith(previous.slice(0, shownRef.current))) { jump(); return; }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number): void => {
      const next = nextRevealLength(shownRef.current, text.length, now - last);
      last = now;
      if (next !== shownRef.current) { shownRef.current = next; setShown(next); }
      if (next < text.length) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); };
  }, [text, live]);

  if (!live) return text;
  return text.slice(0, Math.min(shown, text.length));
}
