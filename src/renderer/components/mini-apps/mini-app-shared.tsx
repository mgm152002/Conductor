import type { MiniAppDetail, MiniAppScreenshotResult, MiniAppTemplate } from '../../stores/mini-apps-store';
import { cn } from '../../lib/cn';
import { ChartIcon, ListChecksIcon, ShapesIcon } from '../ui/icons';

export type WorkspaceTab = 'preview' | 'code' | 'data';
export type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

export interface StarterTemplate {
  readonly id: MiniAppTemplate;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly icon: string;
}

export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
  {
    id: 'job-tracker',
    name: 'Job Tracker',
    description: 'Track roles, stages, compensation, and interviews — synced live with agents.',
    category: 'Pipeline',
    icon: 'briefcase',
  },
  {
    id: 'analytics-dashboard',
    name: 'Analytics Dashboard',
    description: 'KPIs, offline SVG charts, and activity feed that agents can update directly.',
    category: 'Metrics',
    icon: 'chart',
  },
  {
    id: 'blank',
    name: 'Blank Canvas',
    description: 'Minimal HTML, CSS, and JS starter wired to window.conductorApp.',
    category: 'Starter',
    icon: 'canvas',
  },
];

export const BUILDER_PROMPTS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: 'Release checklist',
    prompt: 'Build a release readiness checklist with environment gates, owner sign-offs, and blocker notes',
  },
  {
    label: 'PR review queue',
    prompt: 'Build a PR review queue board grouped by priority with turnaround metrics and quick status toggles',
  },
  {
    label: 'API latency board',
    prompt: 'Build an API latency & error budget dashboard with p50/p95/p99 sparklines and endpoint filters',
  },
  {
    label: 'Sprint tracker',
    prompt: 'Build a weekly sprint tracker with progress bars, scope changes, and team workload breakdown',
  },
];

export const EDIT_SUGGESTIONS: readonly { readonly label: string; readonly instruction: string }[] = [
  { label: 'Add filters', instruction: 'Add search and status filters to the toolbar' },
  { label: 'Add KPI cards', instruction: 'Add top summary metric cards with live counts' },
  { label: 'Seed sample data', instruction: 'Seed more realistic sample rows so the view feels complete' },
  { label: 'Export CSV', instruction: 'Add a one-click CSV export button for the current data' },
];

export const VIEWPORTS: Record<ViewportPreset, { readonly label: string; readonly width: number; readonly height: number }> = {
  desktop: { label: 'Desktop', width: 1280, height: 800 },
  tablet: { label: 'Tablet', width: 768, height: 960 },
  mobile: { label: 'Mobile', width: 390, height: 844 },
};

export function TabletIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="16" height="20" x="4" y="2" rx="2" ry="2" />
      <line x1="12" x2="12.01" y1="18" y2="18" />
    </svg>
  );
}

export function CodeBracketsIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

const APP_TONES = [
  'bg-sky-500/14 text-sky-600 dark:text-sky-400',
  'bg-violet-500/14 text-violet-600 dark:text-violet-400',
  'bg-emerald-500/14 text-emerald-600 dark:text-emerald-400',
  'bg-amber-500/14 text-amber-600 dark:text-amber-400',
  'bg-rose-500/14 text-rose-600 dark:text-rose-400',
  'bg-teal-500/14 text-teal-600 dark:text-teal-400',
] as const;

function appToneClass(icon?: string, template?: string, seed?: string): string {
  const key = `${icon ?? ''} ${template ?? ''}`.toLowerCase();
  if (key.includes('job') || key.includes('briefcase') || key.includes('tracker')) {
    return 'bg-violet-500/14 text-violet-600 dark:text-violet-400';
  }
  if (key.includes('chart') || key.includes('analytics')) {
    return 'bg-sky-500/14 text-sky-600 dark:text-sky-400';
  }
  if (key.includes('blank') || key.includes('canvas')) {
    return 'bg-muted text-muted-foreground';
  }
  const source = seed ?? key;
  let hash = 0;
  for (const ch of source) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return APP_TONES[hash % APP_TONES.length] ?? APP_TONES[0];
}

export function AppGlyph({
  icon,
  template,
  seed,
  size = 14,
  framed = false,
  className,
}: {
  icon?: string | undefined;
  template?: string | undefined;
  seed?: string | undefined;
  size?: number;
  framed?: boolean;
  className?: string;
}): React.JSX.Element {
  const key = `${icon ?? ''} ${template ?? ''}`.toLowerCase();
  let glyph: React.JSX.Element;
  if (key.includes('chart') || key.includes('analytics')) {
    glyph = <ChartIcon size={size} className="shrink-0" />;
  } else if (key.includes('job') || key.includes('briefcase') || key.includes('tracker')) {
    glyph = <ListChecksIcon size={size} className="shrink-0" />;
  } else if (key.includes('blank') || key.includes('canvas')) {
    glyph = <ShapesIcon size={size} className="shrink-0" />;
  } else if (icon && icon.length <= 4 && !/^[a-z0-9_-]+$/i.test(icon)) {
    glyph = (
      <span className="inline-flex shrink-0 items-center justify-center leading-none" style={{ fontSize: size }} aria-hidden="true">
        {icon}
      </span>
    );
  } else {
    glyph = <ShapesIcon size={size} className="shrink-0" />;
  }

  if (!framed) {
    return <span className={cn('inline-flex shrink-0 items-center justify-center', className)}>{glyph}</span>;
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md',
        appToneClass(icon, template, seed),
        className,
      )}
    >
      {glyph}
    </span>
  );
}

export function templateLabel(template?: string): string {
  if (template === 'job-tracker') return 'Job Tracker';
  if (template === 'analytics-dashboard') return 'Analytics';
  if (template === 'blank') return 'Blank';
  return 'Custom';
}

export function templateCategory(template?: string): string {
  if (template === 'job-tracker') return 'Pipeline';
  if (template === 'analytics-dashboard') return 'Metrics';
  if (template === 'blank') return 'Starter';
  return 'Custom';
}

/** Subtitle badge for an app row that avoids repeating the app's own name. */
export function appMetaLabel(name: string, template?: string): string {
  const label = templateLabel(template);
  if (name.trim().toLowerCase() === label.toLowerCase()) {
    return templateCategory(template);
  }
  return label;
}

/** Compact age matching Conductor's thread sidebar: now, 3m, 4h, 2d. */
export function compactAge(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const minutes = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  if (minutes < 60 * 24 * 60) return `${Math.round(minutes / 1440)}d`;
  return `${Math.round(minutes / 43_200)}mo`;
}

export function StarterSchematic({ template }: { template: MiniAppTemplate }): React.JSX.Element {
  if (template === 'job-tracker') {
    return (
      <div
        className="flex h-28 w-full flex-col justify-between overflow-hidden rounded-lg border border-border/70 bg-background p-2.5"
        aria-hidden="true"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-violet-500/80" />
            <span className="h-1.5 w-14 rounded-full bg-foreground/20" />
          </div>
          <span className="h-3.5 w-10 rounded bg-primary/18" />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-card p-1.5">
            <div className="flex items-center justify-between">
              <span className="h-1.5 w-7 rounded-full bg-muted-foreground/40" />
              <span className="size-1.5 rounded-full bg-muted-foreground/30" />
            </div>
            <span className="h-4 w-full rounded-sm border border-border/50 bg-background" />
            <span className="h-4 w-full rounded-sm border border-border/50 bg-background" />
          </div>
          <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-card p-1.5">
            <div className="flex items-center justify-between">
              <span className="h-1.5 w-9 rounded-full bg-primary/60" />
              <span className="size-1.5 rounded-full bg-primary/60" />
            </div>
            <span className="h-4 w-full rounded-sm border border-border/50 bg-background" />
            <span className="h-3 w-4/5 rounded-sm border border-border/40 bg-background/70" />
          </div>
          <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-card p-1.5">
            <div className="flex items-center justify-between">
              <span className="h-1.5 w-6 rounded-full bg-success/65" />
              <span className="size-1.5 rounded-full bg-success/65" />
            </div>
            <span className="h-4 w-full rounded-sm border border-border/50 bg-background" />
          </div>
        </div>
      </div>
    );
  }
  if (template === 'analytics-dashboard') {
    return (
      <div
        className="flex h-28 w-full flex-col justify-between overflow-hidden rounded-lg border border-border/70 bg-background p-2.5"
        aria-hidden="true"
      >
        <div className="grid grid-cols-3 gap-1.5">
          <div className="rounded-md border border-border/60 bg-card p-1.5">
            <span className="block h-1 w-6 rounded-full bg-muted-foreground/35" />
            <span className="mt-1.5 block h-2 w-10 rounded bg-foreground/25" />
          </div>
          <div className="rounded-md border border-border/60 bg-card p-1.5">
            <span className="block h-1 w-7 rounded-full bg-muted-foreground/35" />
            <span className="mt-1.5 block h-2 w-9 rounded bg-sky-500/55" />
          </div>
          <div className="rounded-md border border-border/60 bg-card p-1.5">
            <span className="block h-1 w-6 rounded-full bg-muted-foreground/35" />
            <span className="mt-1.5 block h-2 w-10 rounded bg-emerald-500/55" />
          </div>
        </div>
        <div className="flex h-10 items-end gap-1 rounded-md border border-border/50 bg-card/70 px-2 pt-2 pb-1.5">
          {[32, 48, 40, 68, 56, 82, 74, 94, 86, 100].map((h, i) => (
            <span
              key={i}
              className={cn('flex-1 rounded-t-[2px]', i >= 8 ? 'bg-primary/65' : 'bg-primary/28')}
              style={{ height: `${h}%` }}
            />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div
      className="flex h-28 w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border border-dashed border-border bg-background/80 p-2.5"
      aria-hidden="true"
    >
      <div className="flex items-center gap-1.5 rounded-md border border-border/80 bg-card px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
        <span className="size-1.5 rounded-full bg-success/75" />
        <span>window.conductorApp</span>
      </div>
      <div className="flex items-center gap-1.5">
        <span className="h-1 w-10 rounded-full bg-muted-foreground/25" />
        <span className="h-1 w-6 rounded-full bg-muted-foreground/15" />
      </div>
    </div>
  );
}

export function buildCreateObjective(idea: string): string {
  return [
    `Build a Conductor Mini App for the user: ${idea.trim()}`,
    '',
    'Requirements:',
    '1. Use the `conductor_apps` MCP server (`mini_app_create`) to create the mini app with clean, self-contained HTML, CSS, and JS files wired to `window.conductorApp` for persistent data.',
    '2. Populate realistic starter data so the app is immediately useful and legible.',
    '3. Verify the rendered app by interacting with it (`mini_app_interact` / `mini_app_screenshot`) and ensure there are zero console errors.',
    '4. Return a concise summary of what you built along with the verification screenshot.',
  ].join('\n');
}

export function buildEditObjective(detail: MiniAppDetail, instruction: string): string {
  return [
    `Edit the existing Conductor Mini App "${detail.name}" (id: \`${detail.id}\`, url: ${detail.url}).`,
    '',
    `Requested change: ${instruction.trim()}`,
    '',
    'Instructions:',
    '1. Inspect the current files and data using `conductor_apps` (`mini_app_get`).',
    '2. Apply the requested edits with `mini_app_update_files` and/or `mini_app_update_data`.',
    '3. Verify the updated app with `mini_app_screenshot` (and `mini_app_interact` if interactive) and check for console errors.',
    '4. Report what changed along with the verification screenshot.',
  ].join('\n');
}

export function normalizeFilePath(raw: string): string {
  return raw.trim().replace(/^\/+/, '').replace(/\.\./g, '');
}

export function screenshotSrc(shot: MiniAppScreenshotResult): string {
  if (shot.screenshotDataUrl) return shot.screenshotDataUrl;
  return shot.screenshotPath.startsWith('file://') ? shot.screenshotPath : `file://${shot.screenshotPath}`;
}

export function screenshotFileUrl(shot: MiniAppScreenshotResult): string {
  return shot.screenshotPath.startsWith('file://') ? shot.screenshotPath : `file://${shot.screenshotPath}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}
