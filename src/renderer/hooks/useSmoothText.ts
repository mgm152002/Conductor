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
  const targetRef = useRef(text);
  const prevText = useRef(text);
  const frameRef = useRef(0);
  const lastTimeRef = useRef(0);

  useEffect(() => {
    const previous = prevText.current;
    prevText.current = text;
    targetRef.current = text;

    const stopLoop = (): void => {
      if (frameRef.current !== 0) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = 0;
      }
    };
    const jump = (): void => {
      stopLoop();
      if (shownRef.current !== text.length) {
        shownRef.current = text.length;
        setShown(text.length);
      }
    };

    const reducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!live || reducedMotion) {
      jump();
      return;
    }
    // A replacement rather than an extension: show it as is.
    if (!text.startsWith(previous.slice(0, shownRef.current))) {
      jump();
      return;
    }
    if (shownRef.current >= text.length) {
      stopLoop();
      return;
    }
    // Keep one continuous rAF loop running across incoming chunks instead of
    // cancelling and restarting on every snapshot.
    if (frameRef.current !== 0) return;

    // Commit at ~30 Hz (33 ms) instead of every 16 ms frame so Markdown
    // re-parsing uses half the CPU while text still glides smoothly.
    const MIN_COMMIT_MS = 33;
    lastTimeRef.current = performance.now();
    const tick = (now: number): void => {
      frameRef.current = 0;
      const targetLen = targetRef.current.length;
      const rawElapsed = Math.max(now - lastTimeRef.current, 0);
      if (rawElapsed < MIN_COMMIT_MS && shownRef.current < targetLen) {
        frameRef.current = requestAnimationFrame(tick);
        return;
      }
      const elapsed = Math.min(rawElapsed, 100);
      lastTimeRef.current = now;
      const next = nextRevealLength(shownRef.current, targetLen, elapsed);
      if (next !== shownRef.current) {
        shownRef.current = next;
        setShown(next);
      }
      if (next < targetLen) {
        frameRef.current = requestAnimationFrame(tick);
      }
    };
    frameRef.current = requestAnimationFrame(tick);
  }, [text, live]);

  useEffect(() => () => {
    if (frameRef.current !== 0) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    }
  }, []);

  if (!live) return text;
  return text.slice(0, Math.min(shown, text.length));
}
