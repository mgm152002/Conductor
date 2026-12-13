import { describe, expect, it } from 'vitest';
import { archivedProjects, normalizeIds, orderProjects, pickerProjects, toggleId } from '../../src/renderer/lib/project-organization';
import {
  durationSnoozeUntil, normalizeSnoozeMinutes, snoozeDurationParts, MAX_SNOOZE_PRESET_MINUTES,
} from '../../src/renderer/lib/thread-tiers';
import { snoozeMinutesLabel } from '../../src/renderer/components/threads/SnoozePickerDialog';
import { translator } from '../../src/renderer/lib/i18n/core';

const projects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];

describe('project favorites and archive', () => {
  it('sorts favorites first in favorite order and keeps the rest in place', () => {
    expect(orderProjects(projects, ['c', 'missing', 'a']).map((p) => p.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(orderProjects(projects, []).map((p) => p.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('drops archived projects from pickers, even favorite ones', () => {
    expect(pickerProjects(projects, ['b', 'c'], ['c', 'd']).map((p) => p.id)).toEqual(['d', 'a']);
    expect(archivedProjects(projects, ['d', 'b']).map((p) => p.id)).toEqual(['b', 'd']);
  });

  it('toggles ids and cleans stored values', () => {
    expect(toggleId(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleId(['a', 'b'], 'a')).toEqual(['b']);
    expect(normalizeIds(['a', 'a', 3, '', null, 'b'])).toEqual(['a', 'b']);
    expect(normalizeIds('a')).toEqual([]);
  });
});

describe('snooze presets', () => {
  it('normalizes the stored minutes', () => {
    expect(normalizeSnoozeMinutes([120, 30, 30, -5, 1.5, 'x', 0, MAX_SNOOZE_PRESET_MINUTES + 1])).toEqual([30, 120]);
  });

  it('expresses a duration in its largest whole unit and resolves its wake time', () => {
    expect(snoozeDurationParts(90)).toEqual({ count: 90, unit: 'minutes' });
    expect(snoozeDurationParts(120)).toEqual({ count: 2, unit: 'hours' });
    expect(snoozeDurationParts(2880)).toEqual({ count: 2, unit: 'days' });
    expect(durationSnoozeUntil(30, new Date('2026-11-28T12:00:00.000Z'))).toBe('2026-11-28T12:30:00.000Z');
  });

  it('labels user-defined presets in the active language', () => {
    expect(snoozeMinutesLabel(translator('en'), 45)).toBe('For 45 min');
    expect(snoozeMinutesLabel(translator('en'), 120)).toBe('For 2 h');
    expect(snoozeMinutesLabel(translator('es'), 2880)).toBe('Durante 2 d');
    expect(snoozeMinutesLabel(translator('ja'), 180)).toBe('3 時間');
  });
});
