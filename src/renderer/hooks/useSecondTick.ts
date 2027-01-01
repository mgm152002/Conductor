import { useEffect, useState } from 'react';

// Shared ref-counted 1-second clock for elapsed-time badges across the app.
// Runs at most one interval regardless of how many components are mounted,
// and pauses automatically while the window is hidden.
const subscribers = new Set<() => void>();
let intervalId: number | undefined;
let currentNow = Date.now();

function tick(): void {
  if (typeof document !== 'undefined' && document.hidden) return;
  currentNow = Date.now();
  for (const listener of subscribers) listener();
}

function ensureRunning(): void {
  if (intervalId !== undefined || typeof window === 'undefined') return;
  currentNow = Date.now();
  intervalId = window.setInterval(tick, 1000);
}

function stopIfUnused(): void {
  if (subscribers.size > 0 || intervalId === undefined) return;
  window.clearInterval(intervalId);
  intervalId = undefined;
}

/** Subscribes to the shared 1-second clock only while `active` is true. */
export function useSecondTick(active: boolean): number {
  const [now, setNow] = useState(() => (active ? Date.now() : currentNow));
  useEffect(() => {
    if (!active) return;
    const listener = (): void => { setNow(currentNow); };
    subscribers.add(listener);
    ensureRunning();
    setNow(Date.now());
    return () => {
      subscribers.delete(listener);
      stopIfUnused();
    };
  }, [active]);
  return now;
}
