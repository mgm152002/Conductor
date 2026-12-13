import { describe, expect, it } from 'vitest';
import type { Task, TaskState } from '../../src/shared/domain';
import { autoSettleDecisions, detectWakes, type AutoSettleRules } from '../../src/renderer/lib/auto-settle';
import type { ThreadView } from '../../src/renderer/lib/threads';
import type { ThreadTierPrefs } from '../../src/renderer/lib/thread-tiers';

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const ago = (days: number): string => new Date(NOW - days * DAY).toISOString();

function thread(key: string, state: TaskState, updatedAt: string, prState?: Task['prState']): ThreadView {
  const task: Task = {
    id: key, workspaceId: 'p', objective: 'x', acceptanceCriteria: [], state, contextRefs: [],
    createdAt: updatedAt, updatedAt, ...(prState !== undefined ? { prState } : {}),
  };
  return { key, root: task, latest: task, tasks: [task] };
}

const rules = (patch: Partial<AutoSettleRules> = {}): AutoSettleRules => ({ inactivityDays: 7, onPrClosed: false, never: [], ...patch });

describe('autoSettleDecisions', () => {
  it('does nothing while every rule is off', () => {
    expect(autoSettleDecisions([thread('a', 'COMPLETED', ago(90), 'merged')], {}, rules({ inactivityDays: 0 }), {}, undefined, NOW)).toEqual([]);
  });

  it('settles finished threads idle for at least N days, recording their last update', () => {
    const threads = [thread('old', 'COMPLETED', ago(8)), thread('edge', 'FAILED', ago(7)), thread('fresh', 'COMPLETED', ago(6))];
    expect(autoSettleDecisions(threads, {}, rules(), {}, undefined, NOW)).toEqual([
      { key: 'old', seenUpdatedAt: ago(8), reason: 'inactive' },
      { key: 'edge', seenUpdatedAt: ago(7), reason: 'inactive' },
    ]);
  });

  it('never settles working, snoozed, already settled, waiting or excluded threads', () => {
    const threads = [
      thread('running', 'RUNNING', ago(30)),
      thread('snoozed', 'COMPLETED', ago(30)),
      thread('settled', 'COMPLETED', ago(30)),
      thread('asked', 'COMPLETED', ago(30)),
      thread('approval', 'WAITING_FOR_APPROVAL', ago(30)),
      thread('never', 'COMPLETED', ago(30)),
      thread('cancelled', 'CANCELLED', ago(30)),
    ];
    const prefs: ThreadTierPrefs = {
      snoozed: { mode: 'snoozed', seenUpdatedAt: ago(30) },
      settled: { mode: 'settled', seenUpdatedAt: ago(30) },
    };
    const signals = (t: ThreadView): { hasPendingApproval: boolean; hasPendingQuestion: boolean } => ({ hasPendingApproval: false, hasPendingQuestion: t.key === 'asked' });
    expect(autoSettleDecisions(threads, prefs, rules({ never: ['never'] }), {}, signals, NOW)).toEqual([]);
  });

  it('does not settle a thread whose snooze just ended', () => {
    const prefs: ThreadTierPrefs = { woke: { mode: 'snoozed', seenUpdatedAt: ago(30), snoozedUntil: ago(1) } };
    expect(autoSettleDecisions([thread('woke', 'COMPLETED', ago(30))], prefs, rules(), {}, undefined, NOW)).toEqual([]);
  });

  it('re-settles a stale settle once new activity has itself gone idle', () => {
    const prefs: ThreadTierPrefs = { t: { mode: 'settled', seenUpdatedAt: ago(40) } };
    expect(autoSettleDecisions([thread('t', 'COMPLETED', ago(10))], prefs, rules(), {}, undefined, NOW))
      .toEqual([{ key: 't', seenUpdatedAt: ago(10), reason: 'inactive' }]);
  });

  it('settles on a merged or closed PR, right away', () => {
    const threads = [thread('merged', 'COMPLETED', ago(0), 'merged'), thread('closed', 'FAILED', ago(0), 'closed'), thread('open', 'COMPLETED', ago(0), 'open')];
    expect(autoSettleDecisions(threads, {}, rules({ inactivityDays: 0, onPrClosed: true }), {}, undefined, NOW).map((d) => [d.key, d.reason]))
      .toEqual([['merged', 'pr'], ['closed', 'pr']]);
  });

  it('lets a manual wake win until a fresh idle period passes', () => {
    const t = thread('t', 'COMPLETED', ago(20), 'merged');
    const both = rules({ onPrClosed: true });
    // Woken 2 days ago: the PR rule no longer applies, idle time counts from the wake.
    expect(autoSettleDecisions([t], {}, both, { t: ago(2) }, undefined, NOW)).toEqual([]);
    // Seven days after the wake it settles again for inactivity.
    expect(autoSettleDecisions([t], {}, both, { t: ago(7) }, undefined, NOW)).toEqual([{ key: 't', seenUpdatedAt: ago(20), reason: 'inactive' }]);
    // Without the inactivity rule a woken thread stays awake.
    expect(autoSettleDecisions([t], {}, rules({ inactivityDays: 0, onPrClosed: true }), { t: ago(60) }, undefined, NOW)).toEqual([]);
  });
});

describe('detectWakes', () => {
  const settled = { mode: 'settled' as const, seenUpdatedAt: ago(9) };

  it('only records a baseline on the first check', () => {
    const result = detectWakes(null, { a: settled }, {}, NOW);
    expect([...result.observed]).toEqual(['a']);
    expect(result.wokenAt).toEqual({});
  });

  it('logs a thread whose disposition was cleared, and forgets it once it has one again', () => {
    const woke = detectWakes(new Set(['a', 'b']), { b: settled }, {}, NOW);
    expect(woke.wokenAt).toEqual({ a: new Date(NOW).toISOString() });
    expect([...woke.observed]).toEqual(['b']);
    const later = detectWakes(woke.observed, { a: settled, b: settled }, woke.wokenAt, NOW + DAY);
    expect(later.wokenAt).toEqual({});
  });

  it('keeps earlier wakes and does not modify its inputs', () => {
    const log = { z: ago(3) };
    const previous = new Set(['a']);
    const result = detectWakes(previous, {}, log, NOW);
    expect(result.wokenAt).toEqual({ z: ago(3), a: new Date(NOW).toISOString() });
    expect(log).toEqual({ z: ago(3) });
    expect([...previous]).toEqual(['a']);
  });
});
