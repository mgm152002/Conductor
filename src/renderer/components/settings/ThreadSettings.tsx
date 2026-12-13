import { useState } from 'react';
import { SettingsGroup, SettingsRow, SettingsSection } from './SettingsLayout';
import { usePreferences } from '../../stores/preferences';
import { AUTO_SETTLE_DAY_OPTIONS } from '../../lib/auto-settle';
import { MAX_SNOOZE_PRESET_MINUTES, normalizeSnoozeMinutes } from '../../lib/thread-tiers';
import { useT } from '../../lib/i18n';
import { snoozeMinutesLabel } from '../threads/SnoozePickerDialog';
import { Button, inputClassName } from '../ui/primitives';
import { XIcon } from '../ui/icons';
import { cn } from '../../lib/cn';

// Settings → Appearance → Threads: auto-settle rules and the user-defined
// snooze presets. Per-thread "Never auto-settle" lives in the thread's own
// actions (sidebar row and thread header).

const UNIT_MINUTES = { minutes: 1, hours: 60, days: 1440 } as const;
type Unit = keyof typeof UNIT_MINUTES;

export function ThreadSettings(): React.JSX.Element {
  const t = useT();
  const days = usePreferences((s) => s.autoSettleDays);
  const onPr = usePreferences((s) => s.autoSettlePr);
  const snoozes = normalizeSnoozeMinutes(usePreferences((s) => s.snoozes));
  const set = usePreferences.setState;
  const [amount, setAmount] = useState('2');
  const [unit, setUnit] = useState<Unit>('hours');
  const minutes = Math.round(Number(amount) * UNIT_MINUTES[unit]);
  const canAdd = Number.isFinite(minutes) && minutes > 0 && minutes <= MAX_SNOOZE_PRESET_MINUTES && !snoozes.includes(minutes);
  return (
    <SettingsSection title={t('settings.section.threads')}>
      <SettingsGroup>
        <SettingsRow title={t('settle.after')} description={t('settle.afterHint')}
          control={<select aria-label={t('settle.after')} value={days} onChange={(e) => { set({ autoSettleDays: Number(e.target.value) }); }}>
            {AUTO_SETTLE_DAY_OPTIONS.map((n) => <option key={n} value={n}>{n === 0 ? t('settle.off') : n === 1 ? t('settle.oneDay') : t('settle.days', { count: n })}</option>)}
          </select>} />
        <SettingsRow title={t('settle.pr')}
          control={<input type="checkbox" aria-label={t('settle.pr')} checked={onPr} onChange={() => { set({ autoSettlePr: !onPr }); }} />} />
        <SettingsRow title={t('snooze.presets')} description={t('snooze.presetsHint')}
          control={<form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (canAdd) set({ snoozes: normalizeSnoozeMinutes([...snoozes, minutes]) }); }}>
            <input aria-label={t('snooze.presets')} type="number" min="1" step="1" value={amount} onChange={(e) => { setAmount(e.target.value); }} className={cn(inputClassName, 'w-16')} />
            <select aria-label={t(`snooze.unit.${unit}`)} value={unit} onChange={(e) => { setUnit(e.target.value as Unit); }}>
              {(Object.keys(UNIT_MINUTES) as Unit[]).map((u) => <option key={u} value={u}>{t(`snooze.unit.${u}`)}</option>)}
            </select>
            <Button size="xs" variant="outline" type="submit" disabled={!canAdd}>{t('snooze.add')}</Button>
          </form>} />
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2.5 text-xs sm:px-4">
          {snoozes.length === 0 ? <span className="text-muted-foreground">{t('snooze.none')}</span> : snoozes.map((value) => {
            const label = snoozeMinutesLabel(t, value);
            return (
              <span key={value} className="flex items-center gap-1 rounded-full border border-border py-0.5 ps-2 pe-1">
                {label}
                <button type="button" aria-label={t('snooze.remove', { label })} title={t('snooze.remove', { label })} className="cursor-pointer rounded-full p-0.5 hover:bg-accent" onClick={() => { set({ snoozes: snoozes.filter((m) => m !== value) }); }}><XIcon size={11} /></button>
              </span>
            );
          })}
        </div>
      </SettingsGroup>
    </SettingsSection>
  );
}
