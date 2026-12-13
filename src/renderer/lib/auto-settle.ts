import type { ThreadView } from './threads';
import { classifyThreadTier, NO_THREAD_SIGNALS, type ThreadTierPrefs, type ThreadTierSignals } from './thread-tiers';

// Auto-settle rules, as pure functions. A finished thread that needs nothing
// from the user moves to Settled through the same `markSettled` disposition
// the manual "Mark as settled" uses, so new activity un-settles it exactly as
// it would a manual settle.
//
// Rules: (1) no activity for `inactivityDays` days, (2) the linked PR was
// merged or closed. A thread on the `never` list is left alone.
//
// Manual wake wins: when the user clears a thread's settled/snoozed
// disposition, `detectWakes` records the moment in `wokenAt`. Inactivity is
// then counted from the later of the thread's last activity and the wake, and
// the PR rule no longer applies to it, so a woken thread is only re-settled
// once a fresh inactivity period has passed.

export const AUTO_SETTLE_DAY_OPTIONS = [0, 1, 3, 7, 14, 30] as const;
const DAY_MS = 24 * 60 * 60_000;

export interface AutoSettleRules {
  /** Idle days before a finished thread settles; 0 turns the rule off. */
  inactivityDays: number;
  /** Settle once the thread's linked PR is merged or closed. */
  onPrClosed: boolean;
  /** Thread keys excluded from auto-settle. */
  never: readonly string[];
}

export type AutoSettleReason = 'inactive' | 'pr';

export interface AutoSettleDecision {
  key: string;
  /** `latest.updatedAt` to record with the settle, like a manual settle. */
  seenUpdatedAt: string;
  reason: AutoSettleReason;
}

/** Thread key → ISO time the user woke it (cleared its disposition). */
export type WakeLog = Record<string, string>;

/** Which threads the rules settle now. Threads keep their incoming order. */
export function autoSettleDecisions(
  threads: readonly ThreadView[],
  prefs: ThreadTierPrefs,
  rules: AutoSettleRules,
  wokenAt: WakeLog = {},
  signalsFor: (thread: ThreadView) => ThreadTierSignals = () => NO_THREAD_SIGNALS,
  now: number = Date.now(),
): AutoSettleDecision[] {
  const inactivityMs = rules.inactivityDays > 0 ? rules.inactivityDays * DAY_MS : null;
  if (inactivityMs === null && !rules.onPrClosed) return [];
  const never = new Set(rules.never);
  const decisions: AutoSettleDecision[] = [];
  for (const thread of threads) {
    if (never.has(thread.key)) continue;
    const info = classifyThreadTier(thread, prefs[thread.key], signalsFor(thread), now);
    // Only finished threads that wait on nothing: not working, not snoozed,
    // not already settled, no question / approval, not a fresh snooze wake.
    if (info.tier !== 'needs-attention') continue;
    if (info.attentionReason === 'question' || info.attentionReason === 'approval' || info.attentionReason === 'snooze-woke') continue;
    const lastActivity = Date.parse(thread.latest.updatedAt);
    if (Number.isNaN(lastActivity)) continue;
    const woke = wokenAt[thread.key] !== undefined ? Date.parse(wokenAt[thread.key]!) : Number.NaN;
    const wasWoken = !Number.isNaN(woke);
    const quietSince = wasWoken ? Math.max(lastActivity, woke) : lastActivity;
    const prState = thread.root.prState;
    if (rules.onPrClosed && !wasWoken && (prState === 'merged' || prState === 'closed')) {
      decisions.push({ key: thread.key, seenUpdatedAt: thread.latest.updatedAt, reason: 'pr' });
    } else if (inactivityMs !== null && now - quietSince >= inactivityMs) {
      decisions.push({ key: thread.key, seenUpdatedAt: thread.latest.updatedAt, reason: 'inactive' });
    }
  }
  return decisions;
}

/**
 * Record manual wakes. `previous` is the set of thread keys that had a
 * disposition at the last check; any of them that no longer has one in
 * `prefs` was woken by the user (or the phone) and gets `now` in the log.
 * A thread that has a disposition again leaves the log. Returns the next
 * observation set and log; the inputs are not modified.
 */
export function detectWakes(
  previous: ReadonlySet<string> | null,
  prefs: ThreadTierPrefs,
  wokenAt: WakeLog,
  now: number = Date.now(),
): { observed: Set<string>; wokenAt: WakeLog } {
  const observed = new Set(Object.keys(prefs));
  const next: WakeLog = {};
  for (const [key, at] of Object.entries(wokenAt)) {
    if (!observed.has(key)) next[key] = at;
  }
  if (previous !== null) {
    const stamp = new Date(now).toISOString();
    for (const key of previous) {
      if (!observed.has(key)) next[key] = stamp;
    }
  }
  return { observed, wokenAt: next };
}
