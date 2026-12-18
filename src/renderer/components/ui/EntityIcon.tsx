import { cn } from '../../lib/cn';
import { LayersIcon } from './icons';

// A Space/project's custom icon (data URL: generated SVG or uploaded image),
// falling back to the default mark — space glyph or the project's initials.

// Project initials keep the same color in the thread list and breadcrumb.
const projectColors = [
  'bg-teal-500/15 text-teal-700 dark:text-teal-400',
  'bg-violet-500/15 text-violet-700 dark:text-violet-400',
  'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  'bg-rose-500/15 text-rose-700 dark:text-rose-400',
  'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
];

export function EntityIcon({ icon, name, kind, size = 20, active = false }: {
  icon?: string | null;
  name: string;
  kind: 'space' | 'project';
  size?: number;
  active?: boolean;
}): React.JSX.Element {
  if (icon) {
    return <img src={icon} alt="" aria-hidden="true" width={size} height={size} className="shrink-0 rounded-md object-cover" style={{ width: size, height: size }} />;
  }
  if (kind === 'space') {
    return (
      <span aria-hidden="true" className="flex shrink-0 items-center justify-center text-sidebar-muted-foreground" style={{ width: size, height: size }}>
        <LayersIcon size={Math.max(12, size - 6)} />
      </span>
    );
  }
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span aria-hidden="true" className={cn('flex shrink-0 items-center justify-center rounded-[4px] font-bold', projectColors[hash % projectColors.length], active && 'saturate-125')} style={{ width: size, height: size, fontSize: Math.round(size * 0.48) }}>
      {name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'P'}
    </span>
  );
}
