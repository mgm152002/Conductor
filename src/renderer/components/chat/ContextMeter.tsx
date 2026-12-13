import type { Task } from '@shared/domain';
import type { ContextUsage, TaskDetails } from '@shared/task-view';
import { useTaskDetails } from '../../hooks/useTaskDetails';
import { contextPercent, latestContextUsage } from '@shared/context-usage';
import { compactNumber } from '../../lib/usage-format';
import { cn } from '../../lib/cn';

// How full the agent's context window is, from the latest usage report.
// `row` is the thread-insights line with a bar; `compact` is the small ring
// beside the composer. Nothing renders until an agent reports usage.

export function ContextMeter({ details, usage: directUsage, variant }: { details?: TaskDetails | null; usage?: ContextUsage | undefined; variant: 'row' | 'compact' }): React.JSX.Element | null {
  const usage = directUsage ?? (details !== null && details !== undefined ? latestContextUsage(details) : undefined);
  if (usage === undefined) return null;
  const percent = contextPercent(usage);
  const used = compactNumber(usage.usedTokens);
  const title = percent !== undefined
    ? `Context: ${used} of ${compactNumber(usage.windowTokens!)} tokens (${Math.round(percent)}%)`
    : `Context: ${used} tokens (window size not reported)`;
  const tone = percent === undefined ? 'text-muted-foreground' : percent >= 90 ? 'text-destructive' : percent >= 75 ? 'text-warning' : 'text-muted-foreground';
  if (variant === 'compact') {
    const r = 6;
    const length = 2 * Math.PI * r;
    return (
      <span className={cn('flex shrink-0 items-center gap-1 text-3xs tabular-nums', tone)} title={title} aria-label={title} role="img">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
          {percent !== undefined ? (
            <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
              strokeDasharray={`${(percent / 100) * length} ${length}`} transform="rotate(-90 8 8)" />
          ) : null}
        </svg>
        {percent !== undefined ? `${Math.round(percent)}%` : used}
      </span>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1 px-2.5 py-1 text-xs text-muted-foreground tabular-nums" title={title}>
      <div className="flex items-center justify-between gap-1">
        <span>Context</span>
        <span className={tone}>{percent !== undefined ? `${Math.round(percent)}% · ${used} / ${compactNumber(usage.windowTokens!)}` : `${used} tokens`}</span>
      </div>
      {percent !== undefined ? (
        <div className="h-1 overflow-hidden rounded-full bg-current/10" role="meter" aria-label="Context window used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
          <div className={cn('h-full rounded-full bg-current', tone)} style={{ width: `${percent}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/** The composer's small indicator for the thread's latest turn. */
export function ComposerContextMeter({ task }: { task: Task }): React.JSX.Element | null {
  const { details } = useTaskDetails(task);
  return <ContextMeter details={details} variant="compact" />;
}
