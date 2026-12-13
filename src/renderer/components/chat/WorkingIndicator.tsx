import { useEffect, useState } from 'react';
import { Brain } from 'lucide-react';
import { cn } from '../../lib/cn';
import { formatDuration } from '../../lib/time';

// The status row shown while an agent thinks or works, modelled on T3 Code's
// timeline: a quiet muted line ("Thinking", "Working for 12s") with a soft
// highlight sweeping across the text. Details of what the agent is doing are
// already listed in the work rows above it.

/** Elapsed time since `since`, re-rendered once a second. */
function useElapsed(since: string | undefined): string | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === undefined) return;
    const timer = window.setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { window.clearInterval(timer); };
  }, [since]);
  if (since === undefined) return undefined;
  const start = Date.parse(since);
  return Number.isFinite(start) ? formatDuration(Math.max(0, now - start)) : undefined;
}

export function WorkingIndicator({ label, elapsed, since, detail, className }: {
  label: string;
  /** Formatted elapsed time, e.g. "12s". */
  elapsed?: string | undefined;
  /** ISO start time; the row counts up from it when `elapsed` isn't given. */
  since?: string | undefined;
  /** Quiet trailing text, e.g. "3 agents". */
  detail?: string | undefined;
  className?: string | undefined;
}): React.JSX.Element {
  const ticking = useElapsed(elapsed === undefined ? since : undefined);
  const time = elapsed ?? ticking;
  const thinking = label === 'Thinking';
  // "Thinking" reads on its own; other states carry the elapsed time.
  const text = time !== undefined && !thinking ? `${label} for ${time}` : `${label}…`;
  return (
    <div role="status" className={cn('cc-working flex h-6 min-w-0 items-center gap-1.5 px-1 text-[13px] text-muted-foreground tabular-nums', className)}>
      <span className="sr-only">{text}</span>
      {thinking ? <Brain aria-hidden="true" className="size-3.5 shrink-0 opacity-70" /> : null}
      <span aria-hidden="true" className="cc-shimmer whitespace-nowrap">{text}</span>
      {detail !== undefined && detail !== '' ? (
        <span aria-hidden="true" className="cc-meta truncate">· {detail}</span>
      ) : null}
    </div>
  );
}
