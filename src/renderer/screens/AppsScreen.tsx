import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import {
  getMiniAppsBridge,
  subscribeMiniAppsChanged,
  useMiniAppsStore,
  type MiniAppDetail,
  type MiniAppFile,
  type MiniAppScreenshotResult,
  type MiniAppSummary,
  type MiniAppTemplate,
} from '../stores/mini-apps-store';
import { useThemeStore, useUiStore, useWorkspaceStore } from '../stores';
import { useThreadNavigation } from '../hooks/useThreadNavigation';
import { relativeTime } from '../lib/time';
import { cn } from '../lib/cn';
import { Alert, Badge, Button, Dialog, Kbd, inputClassName } from '../components/ui/primitives';
import {
  AlertCircleIcon,
  ArrowUpIcon,
  ChartIcon,
  CheckIcon,
  CopyIcon,
  DatabaseIcon,
  DocumentIcon,
  EyeIcon,
  FileTextIcon,
  ImageIcon,
  ListChecksIcon,
  MonitorIcon,
  PhoneIcon,
  PlusIcon,
  RotateIcon,
  SearchIcon,
  ShapesIcon,
  SparklesIcon,
  Spinner,
  TrashIcon,
  XIcon,
} from '../components/ui/icons';

type WorkspaceTab = 'preview' | 'code' | 'data';
type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

interface StarterTemplate {
  id: MiniAppTemplate;
  name: string;
  description: string;
  badge: string;
  icon: string;
}

const STARTER_TEMPLATES: readonly StarterTemplate[] = [
  {
    id: 'job-tracker',
    name: 'Job Tracker',
    description: 'Track roles, stages, salaries & interviews — synced live with agents.',
    badge: 'Pipeline',
    icon: 'briefcase',
  },
  {
    id: 'analytics-dashboard',
    name: 'Analytics Dashboard',
    description: 'KPIs, offline SVG charts & activity feed — agent-updatable.',
    badge: 'Metrics',
    icon: 'chart',
  },
  {
    id: 'blank',
    name: 'Blank Canvas',
    description: 'Minimal HTML/CSS/JS app wired to window.conductorApp.',
    badge: 'Starter',
    icon: 'canvas',
  },
];

const VIEWPORTS: Record<ViewportPreset, { label: string; width: number; height: number }> = {
  desktop: { label: 'Desktop', width: 1280, height: 800 },
  tablet: { label: 'Tablet', width: 768, height: 960 },
  mobile: { label: 'Mobile', width: 390, height: 844 },
};

function TabletIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="16" height="20" x="4" y="2" rx="2" ry="2" />
      <line x1="12" x2="12.01" y1="18" y2="18" />
    </svg>
  );
}

function CodeBracketsIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

function AppGlyph({ icon, template, size = 15 }: { icon?: string | undefined; template?: string | undefined; size?: number }): React.JSX.Element {
  const key = (icon ?? template ?? '').toLowerCase();
  if (key.includes('chart') || key.includes('analytics')) {
    return <ChartIcon size={size} className="shrink-0 text-primary" />;
  }
  if (key.includes('job') || key.includes('briefcase') || key.includes('tracker')) {
    return <ListChecksIcon size={size} className="shrink-0 text-primary" />;
  }
  if (key.includes('blank') || key.includes('canvas')) {
    return <ShapesIcon size={size} className="shrink-0 text-muted-foreground" />;
  }
  // If an emoji or short glyph was supplied by the user/agent, render it cleanly.
  if (icon && icon.length <= 4 && !/^[a-z0-9_-]+$/i.test(icon)) {
    return <span className="inline-flex shrink-0 items-center justify-center text-sm leading-none" aria-hidden="true">{icon}</span>;
  }
  return <ShapesIcon size={size} className="shrink-0 text-primary" />;
}

function templateLabel(template?: string): string {
  if (template === 'job-tracker') return 'Job Tracker';
  if (template === 'analytics-dashboard') return 'Analytics';
  if (template === 'blank') return 'Blank';
  return 'Custom';
}

function StarterSchematic({ template }: { template: MiniAppTemplate }): React.JSX.Element {
  if (template === 'job-tracker') {
    return (
      <div className="flex h-24 w-full flex-col justify-between rounded-lg border border-border/70 bg-background p-2.5" aria-hidden="true">
        <div className="flex items-center justify-between">
          <span className="h-2 w-16 rounded-full bg-foreground/20" />
          <span className="h-2 w-8 rounded-full bg-primary/40" />
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <div className="flex flex-col gap-1 rounded border border-border/60 bg-muted/40 p-1.5">
            <span className="h-1.5 w-8 rounded-full bg-foreground/30" />
            <span className="h-2.5 w-full rounded bg-surface-raised shadow-xs" />
            <span className="h-2.5 w-full rounded bg-surface-raised shadow-xs" />
          </div>
          <div className="flex flex-col gap-1 rounded border border-border/60 bg-muted/40 p-1.5">
            <span className="h-1.5 w-10 rounded-full bg-primary/50" />
            <span className="h-2.5 w-full rounded bg-surface-raised shadow-xs" />
          </div>
          <div className="flex flex-col gap-1 rounded border border-border/60 bg-muted/40 p-1.5">
            <span className="h-1.5 w-7 rounded-full bg-success/50" />
            <span className="h-2.5 w-full rounded bg-surface-raised shadow-xs" />
          </div>
        </div>
      </div>
    );
  }
  if (template === 'analytics-dashboard') {
    return (
      <div className="flex h-24 w-full flex-col justify-between rounded-lg border border-border/70 bg-background p-2.5" aria-hidden="true">
        <div className="grid grid-cols-3 gap-1.5">
          <div className="rounded border border-border/60 bg-muted/30 p-1">
            <span className="block h-1.5 w-6 rounded-full bg-muted-foreground/30" />
            <span className="mt-1 block h-2.5 w-9 rounded bg-foreground/25" />
          </div>
          <div className="rounded border border-border/60 bg-muted/30 p-1">
            <span className="block h-1.5 w-7 rounded-full bg-muted-foreground/30" />
            <span className="mt-1 block h-2.5 w-8 rounded bg-primary/45" />
          </div>
          <div className="rounded border border-border/60 bg-muted/30 p-1">
            <span className="block h-1.5 w-6 rounded-full bg-muted-foreground/30" />
            <span className="mt-1 block h-2.5 w-10 rounded bg-success/45" />
          </div>
        </div>
        <div className="flex h-8 items-end gap-1.5 px-1">
          {[35, 55, 42, 72, 60, 88, 78, 96].map((h, i) => (
            <span key={i} className="flex-1 rounded-t bg-primary/35" style={{ height: `${h}%` }} />
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-24 w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border bg-background/60 p-2.5" aria-hidden="true">
      <div className="flex items-center gap-1.5 rounded-md border border-border/70 bg-surface-raised px-2 py-1 font-mono text-[10px] text-muted-foreground">
        <span>window.conductorApp</span>
      </div>
      <span className="h-1.5 w-20 rounded-full bg-muted-foreground/25" />
    </div>
  );
}

function buildCreateObjective(idea: string): string {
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

function buildEditObjective(detail: MiniAppDetail, instruction: string): string {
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

function normalizeFilePath(raw: string): string {
  return raw.trim().replace(/^\/+/, '').replace(/\.\./g, '');
}

function screenshotSrc(shot: MiniAppScreenshotResult): string {
  if (shot.screenshotDataUrl) return shot.screenshotDataUrl;
  return shot.screenshotPath.startsWith('file://') ? shot.screenshotPath : `file://${shot.screenshotPath}`;
}

function screenshotFileUrl(shot: MiniAppScreenshotResult): string {
  return shot.screenshotPath.startsWith('file://') ? shot.screenshotPath : `file://${shot.screenshotPath}`;
}

// ---------------------------------------------------------------------------
// Sidebar list (portaled into AppLayout's sidebarSlot)
// ---------------------------------------------------------------------------

function MiniAppSidebarList({
  apps,
  selectedId,
  onSelect,
  onNew,
  onDelete,
}: {
  apps: MiniAppSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (app: MiniAppSummary) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const trimmed = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      trimmed.length === 0
        ? apps
        : apps.filter(
            (app) =>
              app.name.toLowerCase().includes(trimmed) ||
              app.description.toLowerCase().includes(trimmed) ||
              (app.template ?? '').toLowerCase().includes(trimmed),
          ),
    [apps, trimmed],
  );

  return (
    <div aria-label="Mini apps" className="flex min-h-0 flex-1 flex-col">
      <div className="side-label mt-1.5 px-2">
        <span className="flex-1 pl-2">Mini apps</span>
        <button
          type="button"
          className="side-icon mr-1"
          aria-label="New mini app"
          title="New mini app"
          onClick={onNew}
        >
          <PlusIcon size={14} />
        </button>
      </div>

      {apps.length > 3 ? (
        <div className="px-2 pb-1.5">
          <label className="flex h-7 items-center gap-2 rounded-md bg-sidebar-row-hover px-2 text-sidebar-muted-foreground focus-within:text-sidebar-foreground">
            <SearchIcon size={12} />
            <span className="sr-only">Filter mini apps</span>
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder="Filter apps"
              className="min-w-0 flex-1 bg-transparent text-xs text-sidebar-foreground outline-none placeholder:text-sidebar-muted-foreground"
            />
          </label>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {filtered.length === 0 ? (
          <p className="px-2 py-3 text-xs text-sidebar-muted-foreground">
            {apps.length === 0 ? 'No apps yet. Create one from the gallery.' : 'No apps match your filter.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {filtered.map((app) => {
              const active = selectedId === app.id;
              const updated = relativeTime(app.updatedAt);
              const subtitle = updated ? `${templateLabel(app.template)} · ${updated}` : templateLabel(app.template);
              return (
                <li key={app.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(app.id);
                    }}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'nav-row h-auto min-h-10 gap-2.5 px-2 py-1.5 pr-7 text-left',
                      active && 'text-sidebar-foreground',
                    )}
                  >
                    <AppGlyph icon={app.icon} template={app.template} size={15} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium leading-tight">{app.name}</span>
                      <span className="mt-0.5 block truncate text-[11px] leading-tight text-sidebar-muted-foreground">
                        {subtitle}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${app.name}`}
                    title={`Delete ${app.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(app);
                    }}
                    className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-sidebar-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-row-hover hover:text-destructive-foreground focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <TrashIcon size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Gallery / New App view
// ---------------------------------------------------------------------------

function AppsGallery({
  creatingTemplate,
  launchingAgent,
  onCreateStarter,
  onBuildWithAgent,
}: {
  creatingTemplate: MiniAppTemplate | null;
  launchingAgent: boolean;
  onCreateStarter: (template: StarterTemplate) => void;
  onBuildWithAgent: (idea: string) => void;
}): React.JSX.Element {
  const [idea, setIdea] = useState('');

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    if (!idea.trim() || launchingAgent) return;
    onBuildWithAgent(idea.trim());
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-6 py-10 md:px-10">
        {/* Header */}
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Mini apps</h1>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Interactive tools that run locally inside Conductor. Any agent or chat can build, edit, query live data, and
            verify them with screenshots.
          </p>
        </header>

        {/* Build with an agent prompt bar */}
        <section aria-label="Build with an agent" className="rounded-xl border border-border bg-surface-raised p-4 shadow-xs">
          <div className="mb-2.5 flex items-center gap-2">
            <SparklesIcon size={15} className="text-primary" />
            <h2 className="text-sm font-medium text-foreground">Build with an agent</h2>
          </div>
          <form onSubmit={handleSubmit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <label htmlFor="mini-app-idea" className="sr-only">
                Describe the mini app you want to build
              </label>
              <input
                id="mini-app-idea"
                type="text"
                value={idea}
                onChange={(event) => {
                  setIdea(event.target.value);
                }}
                placeholder="Build a SaaS revenue & churn dashboard with weekly targets"
                className={cn(inputClassName, 'h-9 text-sm')}
                disabled={launchingAgent}
              />
            </div>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={idea.trim().length === 0 || launchingAgent}
              className="h-9 shrink-0 px-3.5"
            >
              {launchingAgent ? <Spinner size={14} /> : <ArrowUpIcon size={14} />}
              Build with agent
            </Button>
          </form>
        </section>

        {/* Starter templates */}
        <section aria-label="Starter templates" className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-medium text-foreground">Starter templates</h2>
            <span className="text-xs text-muted-foreground">Opens immediately in Preview</span>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {STARTER_TEMPLATES.map((starter) => {
              const busy = creatingTemplate === starter.id;
              return (
                <button
                  key={starter.id}
                  type="button"
                  disabled={creatingTemplate !== null}
                  onClick={() => {
                    onCreateStarter(starter);
                  }}
                  className="group flex cursor-pointer flex-col gap-3 rounded-xl border border-border bg-surface-raised p-4 text-left transition-colors hover:border-primary/45 hover:bg-accent/35 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-wait disabled:opacity-65"
                >
                  <StarterSchematic template={starter.id} />
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <AppGlyph icon={starter.icon} template={starter.id} size={15} />
                      {starter.name}
                    </span>
                    {busy ? <Spinner size={13} /> : <Badge tone="neutral">{starter.badge}</Badge>}
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">{starter.description}</p>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Preview tab
// ---------------------------------------------------------------------------

function PreviewTab({
  detail,
  reloadNonce,
  viewport,
}: {
  detail: MiniAppDetail;
  reloadNonce: number;
  viewport: ViewportPreset;
}): React.JSX.Element {
  const preset = VIEWPORTS[viewport];
  const framed = viewport !== 'desktop';

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-muted/25 p-3">
      <div
        className={cn(
          'flex flex-col overflow-hidden bg-background transition-[width] duration-200',
          framed
            ? 'max-h-full rounded-2xl border border-border shadow-md'
            : 'h-full w-full rounded-lg border border-border/80 shadow-xs',
        )}
        style={framed ? { width: `${preset.width}px`, height: '100%', maxWidth: '100%' } : undefined}
      >
        {framed ? (
          <div className="flex shrink-0 items-center justify-between border-b border-border/70 bg-surface-raised px-3 py-1.5 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-border" />
              <span className="size-2 rounded-full bg-border" />
              <span className="size-2 rounded-full bg-border" />
            </div>
            <span className="font-mono tabular-nums">
              {preset.label} · {preset.width}px
            </span>
          </div>
        ) : null}
        <iframe
          key={reloadNonce}
          src={detail.url}
          title={detail.name}
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
          className="min-h-0 w-full flex-1 border-0 bg-background"
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Code tab
// ---------------------------------------------------------------------------

function CodeTab({
  detail,
  onSaveFiles,
}: {
  detail: MiniAppDetail;
  onSaveFiles: (files: MiniAppFile[]) => Promise<void>;
}): React.JSX.Element {
  const theme = useThemeStore((s) => s.appearance);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [activePath, setActivePath] = useState<string>(
    () => detail.files.find((f) => f.path === 'index.html')?.path ?? detail.files[0]?.path ?? 'index.html',
  );
  const [language, setLanguage] = useState<LanguageSupport | undefined>(undefined);
  const [addingFile, setAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  // Keep activePath valid if files list updates from main process.
  const allPaths = useMemo(() => {
    const set = new Set<string>(detail.files.map((f) => f.path));
    for (const p of Object.keys(drafts)) set.add(p);
    return Array.from(set);
  }, [detail.files, drafts]);

  useEffect(() => {
    if (allPaths.length > 0 && !allPaths.includes(activePath)) {
      setActivePath(allPaths[0]!);
    }
  }, [allPaths, activePath]);

  // Load CodeMirror language support for the selected file extension.
  useEffect(() => {
    let alive = true;
    setLanguage(undefined);
    void LanguageDescription.matchFilename(languages, activePath)
      ?.load()
      .then((lang) => {
        if (alive) setLanguage(lang);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [activePath]);

  const originalByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of detail.files) map.set(f.path, f.content);
    return map;
  }, [detail.files]);

  const dirtyPaths = useMemo(
    () =>
      Object.entries(drafts)
        .filter(([path, content]) => originalByPath.get(path) !== content)
        .map(([path]) => path),
    [drafts, originalByPath],
  );

  const isDirty = dirtyPaths.length > 0;
  const activeValue = drafts[activePath] ?? originalByPath.get(activePath) ?? '';

  const handleSave = useCallback(async (): Promise<void> => {
    if (!isDirty || saving) return;
    setSaving(true);
    try {
      const changedFiles: MiniAppFile[] = dirtyPaths.map((path) => ({
        path,
        content: drafts[path] ?? '',
      }));
      await onSaveFiles(changedFiles);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const path of dirtyPaths) delete next[path];
        return next;
      });
      setSavedAt(Date.now());
    } finally {
      setSaving(false);
    }
  }, [dirtyPaths, drafts, isDirty, onSaveFiles, saving]);

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSave();
    }
  };

  const handleCreateFile = (event: React.FormEvent): void => {
    event.preventDefault();
    const normalized = normalizeFilePath(newFileName);
    if (!normalized) return;
    if (!allPaths.includes(normalized)) {
      setDrafts((prev) => ({ ...prev, [normalized]: '' }));
    }
    setActivePath(normalized);
    setNewFileName('');
    setAddingFile(false);
  };

  return (
    <div className="flex min-h-0 flex-1" onKeyDown={handleKeyDown}>
      {/* File sidebar */}
      <aside aria-label="App files" className="flex w-52 shrink-0 flex-col border-r border-border bg-surface-raised/60">
        <div className="flex items-center justify-between border-b border-border/70 px-3 py-2">
          <span className="text-xs font-medium text-muted-foreground">Files</span>
          <Button
            size="icon-micro"
            variant="ghost"
            aria-label="New file"
            title="New file"
            onClick={() => {
              setAddingFile((prev) => !prev);
            }}
          >
            <PlusIcon size={12} />
          </Button>
        </div>

        {addingFile ? (
          <form onSubmit={handleCreateFile} className="border-b border-border/70 p-2">
            <input
              type="text"
              value={newFileName}
              onChange={(event) => {
                setNewFileName(event.target.value);
              }}
              placeholder="utils.js"
              aria-label="New file path"
              autoFocus
              className={cn(inputClassName, 'h-7 px-2 font-mono text-xs')}
            />
          </form>
        ) : null}

        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5">
          {allPaths.map((path) => {
            const active = path === activePath;
            const fileDirty = dirtyPaths.includes(path);
            return (
              <li key={path}>
                <button
                  type="button"
                  onClick={() => {
                    setActivePath(path);
                  }}
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-xs transition-colors',
                    active
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                  )}
                >
                  <DocumentIcon size={13} className="shrink-0 opacity-75" />
                  <span className="min-w-0 flex-1 truncate">{path}</span>
                  {fileDirty ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-primary" title="Unsaved changes" />
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* Editor pane */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <FileTextIcon size={13} className="shrink-0 text-muted-foreground" />
            <span className="truncate font-mono text-xs font-medium text-foreground">{activePath}</span>
            {isDirty ? <Badge tone="primary">Unsaved</Badge> : null}
            {!isDirty && savedAt !== null ? (
              <span className="inline-flex items-center gap-1 text-xs text-success">
                <CheckIcon size={12} /> Saved
              </span>
            ) : null}
          </div>
          <Button
            size="xs"
            variant={isDirty ? 'primary' : 'outline'}
            disabled={!isDirty || saving}
            onClick={() => {
              void handleSave();
            }}
          >
            {saving ? <Spinner size={12} /> : null}
            Save
            <Kbd>⌘S</Kbd>
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          <CodeMirror
            key={`${detail.id}:${activePath}`}
            className="h-full overflow-auto text-xs"
            height="100%"
            theme={theme}
            value={activeValue}
            extensions={[...(language ? [language] : []), EditorView.lineWrapping]}
            onChange={(value) => {
              setDrafts((prev) => ({ ...prev, [activePath]: value }));
              setSavedAt(null);
            }}
          />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Data tab
// ---------------------------------------------------------------------------

function DataTab({
  detail,
  onSaveData,
}: {
  detail: MiniAppDetail;
  onSaveData: (data: Record<string, unknown>) => Promise<void>;
}): React.JSX.Element {
  const serialized = useMemo(() => JSON.stringify(detail.data ?? {}, null, 2), [detail.data]);
  const [text, setText] = useState(serialized);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    setText(serialized);
    setSavedAt(null);
  }, [detail.id, serialized]);

  const parsed = useMemo<{ value: Record<string, unknown> | null; error: string | null }>(() => {
    try {
      const value: unknown = JSON.parse(text);
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { value: null, error: 'Root value must be a JSON object.' };
      }
      return { value: value as Record<string, unknown>, error: null };
    } catch (err) {
      return { value: null, error: err instanceof Error ? err.message : 'Invalid JSON' };
    }
  }, [text]);

  const isDirty = text !== serialized;

  const handleFormat = (): void => {
    if (parsed.value !== null) {
      setText(JSON.stringify(parsed.value, null, 2));
    }
  };

  const handleReset = (): void => {
    setText(serialized);
    setSavedAt(null);
  };

  const handleSave = async (): Promise<void> => {
    if (parsed.value === null || saving) return;
    setSaving(true);
    try {
      await onSaveData(parsed.value);
      setSavedAt(Date.now());
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-4 py-2">
        <div className="flex items-center gap-2">
          <DatabaseIcon size={14} className="text-muted-foreground" />
          <span className="text-xs font-medium text-foreground">Live app data (JSON)</span>
          {isDirty ? <Badge tone="primary">Modified</Badge> : null}
          {!isDirty && savedAt !== null ? (
            <span className="inline-flex items-center gap-1 text-xs text-success">
              <CheckIcon size={12} /> Saved
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={parsed.error !== null} onClick={handleFormat}>
            Format JSON
          </Button>
          <Button size="xs" variant="ghost" disabled={!isDirty} onClick={handleReset}>
            Reset
          </Button>
          <Button
            size="xs"
            variant={isDirty && parsed.error === null ? 'primary' : 'outline'}
            disabled={!isDirty || parsed.error !== null || saving}
            onClick={() => {
              void handleSave();
            }}
          >
            {saving ? <Spinner size={12} /> : null}
            Save Data
          </Button>
        </div>
      </div>

      {parsed.error !== null ? (
        <div className="px-4 pt-3">
          <Alert tone="destructive">{parsed.error}</Alert>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 p-4">
        <textarea
          aria-label="App JSON data"
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setSavedAt(null);
          }}
          className="inset-field min-h-0 w-full flex-1 resize-none p-3 font-mono text-xs leading-relaxed text-foreground outline-none"
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main AppsScreen
// ---------------------------------------------------------------------------

export function AppsScreen(): React.JSX.Element {
  const slot = useUiStore((s) => s.sidebarSlot);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const { openThread } = useThreadNavigation();

  const apps = useMiniAppsStore((s) => s.apps);
  const selectedId = useMiniAppsStore((s) => s.selectedId);
  const detail = useMiniAppsStore((s) => s.detail);
  const loading = useMiniAppsStore((s) => s.loading);
  const error = useMiniAppsStore((s) => s.error);
  const reloadNonce = useMiniAppsStore((s) => s.reloadNonce);
  const loadList = useMiniAppsStore((s) => s.loadList);
  const selectApp = useMiniAppsStore((s) => s.selectApp);
  const createApp = useMiniAppsStore((s) => s.createApp);
  const updateFiles = useMiniAppsStore((s) => s.updateFiles);
  const updateData = useMiniAppsStore((s) => s.updateData);
  const deleteApp = useMiniAppsStore((s) => s.deleteApp);
  const bumpReload = useMiniAppsStore((s) => s.bumpReload);
  const clearError = useMiniAppsStore((s) => s.clearError);
  const applyEvent = useMiniAppsStore((s) => s.applyEvent);

  const [tab, setTab] = useState<WorkspaceTab>('preview');
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [creatingTemplate, setCreatingTemplate] = useState<MiniAppTemplate | null>(null);
  const [launchingAgent, setLaunchingAgent] = useState(false);
  const [editBarOpen, setEditBarOpen] = useState(false);
  const [editInstruction, setEditInstruction] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<MiniAppSummary | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [screenshot, setScreenshot] = useState<MiniAppScreenshotResult | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void loadList();
    return subscribeMiniAppsChanged((event) => {
      applyEvent(event);
    });
  }, [loadList, applyEvent]);

  // Reset per-app transient UI when switching apps.
  useEffect(() => {
    setTab('preview');
    setEditBarOpen(false);
    setEditInstruction('');
    setScreenshot(null);
  }, [selectedId]);

  useEffect(() => {
    if (editBarOpen) {
      editInputRef.current?.focus();
    }
  }, [editBarOpen]);

  const handleCreateStarter = async (starter: StarterTemplate): Promise<void> => {
    setCreatingTemplate(starter.id);
    setLocalError(null);
    try {
      await createApp({
        name: starter.name,
        description: starter.description,
        icon: starter.icon,
        template: starter.id,
        workspaceId: activeWorkspaceId,
      });
      setTab('preview');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingTemplate(null);
    }
  };

  const handleBuildWithAgent = async (idea: string): Promise<void> => {
    setLaunchingAgent(true);
    setLocalError(null);
    try {
      const task = await window.conductor.task.create({
        ...(activeWorkspaceId !== null ? { workspaceId: activeWorkspaceId } : {}),
        objective: buildCreateObjective(idea),
      });
      await openThread(task);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunchingAgent(false);
    }
  };

  const handleEditWithAgent = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!detail || !editInstruction.trim() || launchingAgent) return;
    setLaunchingAgent(true);
    setLocalError(null);
    try {
      const task = await window.conductor.task.create({
        ...(activeWorkspaceId !== null ? { workspaceId: activeWorkspaceId } : {}),
        objective: buildEditObjective(detail, editInstruction),
      });
      setEditBarOpen(false);
      setEditInstruction('');
      await openThread(task);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunchingAgent(false);
    }
  };

  const handleVerifyScreenshot = async (): Promise<void> => {
    if (!detail || verifying) return;
    setVerifying(true);
    setLocalError(null);
    try {
      const preset = VIEWPORTS[viewport];
      const result = await getMiniAppsBridge().screenshot({
        id: detail.id,
        width: preset.width,
        height: preset.height,
      });
      setScreenshot(result);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  };

  const handleCopyScreenshotPath = (): void => {
    if (!screenshot) return;
    const url = screenshotFileUrl(screenshot);
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedPath(true);
    setTimeout(() => {
      setCopiedPath(false);
    }, 1500);
  };

  const bannerError = localError ?? error;

  const sidebarList = (
    <MiniAppSidebarList
      apps={apps}
      selectedId={selectedId}
      onSelect={(id) => {
        void selectApp(id);
      }}
      onNew={() => {
        void selectApp(null);
      }}
      onDelete={(app) => {
        setDeleting(app);
      }}
    />
  );

  return (
    <div data-screen="apps" className="flex h-full min-h-0">
      {/* Sidebar list portaled into AppLayout's sidebarSlot, matching AgentsScreen. */}
      {slot !== null ? createPortal(sidebarList, slot) : null}

      <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {bannerError !== null ? (
          <div className="shrink-0 px-4 pt-3">
            <Alert
              action={
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setLocalError(null);
                    clearError();
                  }}
                >
                  Dismiss
                </Button>
              }
            >
              {bannerError}
            </Alert>
          </div>
        ) : null}

        {selectedId === null ? (
          <AppsGallery
            creatingTemplate={creatingTemplate}
            launchingAgent={launchingAgent}
            onCreateStarter={(starter) => {
              void handleCreateStarter(starter);
            }}
            onBuildWithAgent={(idea) => {
              void handleBuildWithAgent(idea);
            }}
          />
        ) : detail === null ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
            {loading ? (
              <>
                <Spinner size={14} />
                <span>Loading mini app…</span>
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void selectApp(null);
                }}
              >
                Back to gallery
              </Button>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Workspace top bar */}
            <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-raised px-4 py-2">
              {/* App title & description */}
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/80 bg-background">
                  <AppGlyph icon={detail.icon} template={detail.template} size={15} />
                </div>
                <div className="min-w-0">
                  <h1 className="truncate text-sm font-semibold leading-tight text-foreground">{detail.name}</h1>
                  {detail.description ? (
                    <p className="truncate text-[11px] leading-tight text-muted-foreground">{detail.description}</p>
                  ) : null}
                </div>
              </div>

              {/* Segmented mode tabs: Preview | Code | Data */}
              <div
                role="tablist"
                aria-label="App view"
                className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
              >
                {(
                  [
                    { id: 'preview', label: 'Preview', icon: <EyeIcon size={13} /> },
                    { id: 'code', label: 'Code', icon: <CodeBracketsIcon size={13} /> },
                    { id: 'data', label: 'Data', icon: <DatabaseIcon size={13} /> },
                  ] as const
                ).map((item) => {
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setTab(item.id);
                      }}
                      className={cn(
                        'inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
                        active
                          ? 'bg-background text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {item.icon}
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {/* Actions */}
              <div className="flex items-center gap-1.5">
                {tab === 'preview' ? (
                  <div
                    role="group"
                    aria-label="Viewport size"
                    className="inline-flex items-center rounded-md border border-border bg-background p-0.5"
                  >
                    {(
                      [
                        { id: 'desktop', label: 'Desktop', icon: <MonitorIcon size={13} /> },
                        { id: 'tablet', label: 'Tablet', icon: <TabletIcon size={13} /> },
                        { id: 'mobile', label: 'Mobile', icon: <PhoneIcon size={13} /> },
                      ] as const
                    ).map((vp) => {
                      const active = viewport === vp.id;
                      return (
                        <button
                          key={vp.id}
                          type="button"
                          aria-label={`${vp.label} viewport`}
                          aria-pressed={active}
                          title={vp.label}
                          onClick={() => {
                            setViewport(vp.id);
                          }}
                          className={cn(
                            'inline-flex size-6 cursor-pointer items-center justify-center rounded-sm transition-colors',
                            active
                              ? 'bg-accent text-foreground'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {vp.icon}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label="Reload preview"
                  title="Reload preview"
                  onClick={() => {
                    bumpReload();
                  }}
                >
                  <RotateIcon size={13} />
                </Button>

                <Button
                  size="xs"
                  variant="outline"
                  disabled={verifying}
                  onClick={() => {
                    void handleVerifyScreenshot();
                  }}
                >
                  {verifying ? <Spinner size={12} /> : <ImageIcon size={13} />}
                  Verify Screenshot
                </Button>

                <Button
                  size="xs"
                  variant={editBarOpen ? 'primary' : 'outline'}
                  onClick={() => {
                    setEditBarOpen((prev) => !prev);
                  }}
                >
                  <SparklesIcon size={13} />
                  Edit with Agent
                </Button>

                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Delete app"
                  title="Delete app"
                  onClick={() => {
                    setDeleting(detail);
                  }}
                >
                  <TrashIcon size={13} />
                </Button>
              </div>
            </header>

            {/* Quick inline Edit with Agent prompt bar */}
            {editBarOpen ? (
              <form
                onSubmit={(event) => {
                  void handleEditWithAgent(event);
                }}
                className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-4 py-2"
              >
                <SparklesIcon size={14} className="shrink-0 text-primary" />
                <input
                  ref={editInputRef}
                  type="text"
                  value={editInstruction}
                  onChange={(event) => {
                    setEditInstruction(event.target.value);
                  }}
                  placeholder={`Ask an agent to update "${detail.name}" (e.g. add a dark chart, filter by status, or seed new rows)…`}
                  className={cn(inputClassName, 'h-7 flex-1 text-xs')}
                  disabled={launchingAgent}
                />
                <Button
                  type="submit"
                  size="xs"
                  variant="primary"
                  disabled={editInstruction.trim().length === 0 || launchingAgent}
                >
                  {launchingAgent ? <Spinner size={12} /> : <ArrowUpIcon size={12} />}
                  Send to Agent
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Close edit bar"
                  onClick={() => {
                    setEditBarOpen(false);
                  }}
                >
                  <XIcon size={13} />
                </Button>
              </form>
            ) : null}

            {/* Active workspace tab */}
            {tab === 'preview' ? (
              <PreviewTab detail={detail} reloadNonce={reloadNonce} viewport={viewport} />
            ) : tab === 'code' ? (
              <CodeTab
                key={detail.id}
                detail={detail}
                onSaveFiles={async (files) => {
                  await updateFiles({ id: detail.id, files });
                }}
              />
            ) : (
              <DataTab
                detail={detail}
                onSaveData={async (data) => {
                  await updateData({ id: detail.id, mode: 'replace', data });
                }}
              />
            )}
          </div>
        )}
      </main>

      {/* Verification Screenshot Lightbox */}
      <Dialog
        open={screenshot !== null}
        onClose={() => {
          setScreenshot(null);
        }}
        title="Verification screenshot"
        description={
          screenshot !== null
            ? `${detail?.name ?? 'Mini app'} · ${screenshot.width}×${screenshot.height}`
            : undefined
        }
        width="max-w-3xl"
        footer={
          screenshot !== null ? (
            <Button size="sm" variant="outline" onClick={handleCopyScreenshotPath}>
              {copiedPath ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              {copiedPath ? 'Copied path' : 'Copy file:// path'}
            </Button>
          ) : undefined
        }
      >
        {screenshot !== null ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground" title={screenshotFileUrl(screenshot)}>
                {screenshotFileUrl(screenshot)}
              </span>
              {screenshot.consoleErrors.length === 0 ? (
                <Badge tone="success">
                  <CheckIcon size={11} /> 0 console errors
                </Badge>
              ) : (
                <Badge tone="destructive">
                  <AlertCircleIcon size={11} /> {screenshot.consoleErrors.length} console{' '}
                  {screenshot.consoleErrors.length === 1 ? 'error' : 'errors'}
                </Badge>
              )}
            </div>

            <div className="overflow-hidden rounded-lg border border-border bg-muted/20">
              <img
                src={screenshotSrc(screenshot)}
                alt={`Verification screenshot of ${detail?.name ?? 'mini app'}`}
                className="max-h-[58vh] w-full object-contain"
              />
            </div>

            {screenshot.consoleErrors.length > 0 ? (
              <div className="rounded-lg border border-destructive/25 bg-destructive/6 p-2.5">
                <p className="mb-1 text-xs font-medium text-destructive-foreground">Console errors</p>
                <ul className="flex flex-col gap-1 font-mono text-[11px] text-destructive-foreground">
                  {screenshot.consoleErrors.map((msg, idx) => (
                    <li key={idx} className="break-words">
                      {msg}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      {/* Delete confirmation dialog */}
      <Dialog
        open={deleting !== null}
        onClose={() => {
          setDeleting(null);
        }}
        title={`Delete ${deleting?.name ?? ''}?`}
        description="This permanently removes the mini app's files and stored data."
        footer={
          <>
            <Button
              size="md"
              variant="ghost"
              onClick={() => {
                setDeleting(null);
              }}
            >
              Keep
            </Button>
            <Button
              size="md"
              variant="destructive"
              onClick={() => {
                const target = deleting;
                setDeleting(null);
                if (target !== null) {
                  void deleteApp(target.id);
                }
              }}
            >
              Delete
            </Button>
          </>
        }
      />
    </div>
  );
}
