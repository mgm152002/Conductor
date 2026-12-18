import { useEffect, useState } from 'react';
import type { PermissionProfile } from '@shared/domain';
import { MenuSelect } from '../ui/MenuSelect';
import { usePermissionModeStore } from '../../stores/permission-mode-store';

// Per-thread permission mode for the composer. It offers the same profiles as
// Settings → Execution, only up to the global profile (the ceiling).

export const PROFILE_LABELS: Record<PermissionProfile, string> = {
  read_only: 'Read-only',
  assisted_execution: 'Assisted execution',
  trusted_automation: 'Trusted automation',
};
const ORDER: readonly PermissionProfile[] = ['read_only', 'assisted_execution', 'trusted_automation'];

/** Profiles a thread may choose under the global ceiling, strictest first. */
export function allowedProfiles(ceiling: PermissionProfile): PermissionProfile[] {
  return ORDER.slice(0, ORDER.indexOf(ceiling) + 1);
}

export function usePermissionModePicker(threadKey: string) {
  const [ceiling, setCeiling] = useState<PermissionProfile | null>(null);
  const mode = usePermissionModeStore((s) => s.modes[threadKey]);
  const setMode = usePermissionModeStore((s) => s.set);
  useEffect(() => {
    let alive = true;
    const load = (): void => { void window.conductor.permissions.getProfile().then((p) => { if (alive) setCeiling(p); }).catch(() => undefined); };
    load();
    window.addEventListener('focus', load);
    return () => { alive = false; window.removeEventListener('focus', load); };
  }, []);
  if (ceiling === null) return { picker: null, showInline: false };
  const allowed = allowedProfiles(ceiling);
  // A choice above a lowered ceiling shows (and runs) as the ceiling.
  const value = mode !== undefined && allowed.includes(mode) ? mode : '';
  const effective = value || ceiling;
  const picker = (
    <MenuSelect
      className={effective === 'trusted_automation' ? 'bg-warning/10 text-amber-700 dark:text-amber-300' : undefined}
      label="Permission mode for this thread"
      title="What agents may do in this thread without asking. Settings → Execution sets the most it can be."
      value={value}
      onChange={(next) => { setMode(threadKey, next === '' ? undefined : next as PermissionProfile); }}
      options={[
        { value: '', label: `Default · ${PROFILE_LABELS[ceiling]}` },
        ...allowed.map((profile) => ({ value: profile, label: PROFILE_LABELS[profile] })),
      ]}
    />
  );
  // Elevated access must stay visible, even when inherited from Settings.
  return { picker, showInline: effective !== 'assisted_execution' || value !== '' };
}
