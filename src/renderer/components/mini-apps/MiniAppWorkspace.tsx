import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { Prec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import type { MiniAppDetail, MiniAppFile } from '../../stores/mini-apps-store';
import { useThemeStore } from '../../stores';
import { cn } from '../../lib/cn';
import { ActionPopover } from '../ui/ActionPopover';
import { Alert, Badge, Button, Kbd, inputClassName } from '../ui/primitives';
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  DatabaseIcon,
  DocumentIcon,
  EyeIcon,
  FileTextIcon,
  ImageIcon,
  MonitorIcon,
  PencilIcon,
  PhoneIcon,
  PlusIcon,
  RotateIcon,
  SparklesIcon,
  Spinner,
  TrashIcon,
  XIcon,
} from '../ui/icons';
import {
  AppGlyph,
  CodeBracketsIcon,
  EDIT_SUGGESTIONS,
  TabletIcon,
  VIEWPORTS,
  formatBytes,
  normalizeFilePath,
  type ViewportPreset,
  type WorkspaceTab,
} from './mini-app-shared';

const CONDUCTOR_EDITOR_THEME = Prec.highest(
  EditorView.theme({
    '&': {
      backgroundColor: 'var(--background)',
      color: 'var(--foreground)',
      fontFamily: 'var(--font-mono)',
      fontSize: '12px',
    },
    '.cm-content': {
      caretColor: 'var(--foreground)',
    },
    '.cm-scroller': {
      fontFamily: 'var(--font-mono)',
      lineHeight: '1.6',
      backgroundColor: 'var(--background)',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--card)',
      color: 'var(--muted-foreground)',
      borderRight: '1px solid var(--border)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--accent)',
      color: 'var(--foreground)',
    },
    '.cm-activeLine': {
      backgroundColor: 'color-mix(in srgb, var(--accent) 55%, transparent)',
    },
  }),
);

// ---------------------------------------------------------------------------
// Preview tab
// ---------------------------------------------------------------------------

function PreviewTab({
  detail,
  reloadNonce,
  viewport,
  onResetViewport,
}: {
  detail: MiniAppDetail;
  reloadNonce: number;
  viewport: ViewportPreset;
  onResetViewport: () => void;
}): React.JSX.Element {
  const preset = VIEWPORTS[viewport];
  const framed = viewport !== 'desktop';

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto',
        framed ? 'bg-muted/25 p-4' : 'bg-background p-2.5',
      )}
    >
      <div
        className={cn(
          'flex flex-col overflow-hidden bg-background transition-[width] duration-200',
          framed
            ? 'max-h-full rounded-2xl border border-border/90 shadow-sm'
            : 'h-full w-full rounded-xl border border-border/80',
        )}
        style={framed ? { width: `${preset.width}px`, height: '100%', maxWidth: '100%' } : undefined}
      >
        {framed ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-card px-3 py-1.5 text-[11px] text-muted-foreground">
            <div className="flex items-center gap-1.5" aria-hidden="true">
              <span className="size-2 rounded-full bg-border-strong" />
              <span className="size-2 rounded-full bg-border-strong" />
              <span className="size-2 rounded-full bg-border-strong" />
            </div>
            <span className="font-mono tabular-nums">
              {preset.label} · {preset.width}×{preset.height}
            </span>
            <button
              type="button"
              onClick={onResetViewport}
              className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              Full
            </button>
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
  onDeleteFile,
}: {
  detail: MiniAppDetail;
  onSaveFiles: (files: MiniAppFile[]) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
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
  const activeDirty = dirtyPaths.includes(activePath);
  const activeValue = drafts[activePath] ?? originalByPath.get(activePath) ?? '';
  const lineCount = useMemo(() => (activeValue.length === 0 ? 0 : activeValue.split('\n').length), [activeValue]);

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

  const handleRevertActive = (): void => {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[activePath];
      return next;
    });
  };

  const handleRemoveFile = async (path: string): Promise<void> => {
    if (path === 'index.html') return;
    if (!originalByPath.has(path)) {
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[path];
        return next;
      });
      return;
    }
    await onDeleteFile(path);
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[path];
      return next;
    });
  };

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
    <div className="flex min-h-0 flex-1 bg-background" onKeyDown={handleKeyDown}>
      {/* Quiet file sidebar */}
      <aside aria-label="App files" className="flex w-48 shrink-0 flex-col border-r border-border/80 bg-card/50 lg:w-52">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border/80 px-3">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Files</span>
            <span className="text-2xs text-muted-foreground/75 tabular-nums">{allPaths.length}</span>
          </div>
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
          <form onSubmit={handleCreateFile} className="border-b border-border/80 p-2">
            <input
              type="text"
              value={newFileName}
              onChange={(event) => {
                setNewFileName(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setAddingFile(false);
                  setNewFileName('');
                }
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
            const canDelete = path !== 'index.html' && allPaths.length > 1;
            return (
              <li key={path} className="group/file relative flex items-center">
                <button
                  type="button"
                  onClick={() => {
                    setActivePath(path);
                  }}
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left font-mono text-xs transition-colors',
                    canDelete && 'pr-7',
                    active
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                  )}
                >
                  <DocumentIcon size={12} className="shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 truncate">{path}</span>
                  {fileDirty ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-primary" title="Unsaved changes" />
                  ) : null}
                </button>
                {canDelete ? (
                  <button
                    type="button"
                    aria-label={`Remove ${path}`}
                    title={`Remove ${path}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleRemoveFile(path);
                    }}
                    className="absolute right-1 flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-destructive-foreground focus-visible:opacity-100 group-hover/file:opacity-100"
                  >
                    <TrashIcon size={11} />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </aside>

      {/* Editor pane */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-card/30 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <FileTextIcon size={13} className="shrink-0 text-muted-foreground" />
            <span className="truncate font-mono text-xs font-medium text-foreground">{activePath}</span>
            <span className="hidden text-2xs text-muted-foreground tabular-nums sm:inline">
              {lineCount} {lineCount === 1 ? 'line' : 'lines'}
            </span>
            {isDirty ? <Badge tone="primary">Unsaved</Badge> : null}
            {!isDirty && savedAt !== null ? (
              <span className="inline-flex items-center gap-1 text-xs text-success">
                <CheckIcon size={12} /> Saved
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {activeDirty ? (
              <Button size="xs" variant="ghost" disabled={saving} onClick={handleRevertActive}>
                Revert
              </Button>
            ) : null}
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
        </div>

        <div className="desk-editor min-h-0 flex-1 overflow-hidden">
          <CodeMirror
            key={`${detail.id}:${activePath}`}
            className="h-full overflow-auto text-xs"
            height="100%"
            theme={theme}
            value={activeValue}
            extensions={[CONDUCTOR_EDITOR_THEME, ...(language ? [language] : []), EditorView.lineWrapping]}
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

function summarizeValue(val: unknown): string {
  if (Array.isArray(val)) return `${val.length} ${val.length === 1 ? 'item' : 'items'}`;
  if (val !== null && typeof val === 'object') {
    const count = Object.keys(val).length;
    return `${count} ${count === 1 ? 'key' : 'keys'}`;
  }
  if (typeof val === 'string') return val.length > 20 ? `"${val.slice(0, 18)}…"` : `"${val}"`;
  return String(val);
}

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
  const [copied, setCopied] = useState(false);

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

  const topEntries = useMemo(() => {
    if (!parsed.value) return [];
    return Object.entries(parsed.value).slice(0, 8);
  }, [parsed.value]);

  const byteSize = useMemo(() => new TextEncoder().encode(text).length, [text]);
  const isDirty = text !== serialized;

  const handleFormat = (): void => {
    if (parsed.value !== null) {
      setText(JSON.stringify(parsed.value, null, 2));
    }
  };

  const handleCopy = (): void => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    window.setTimeout(() => {
      setCopied(false);
    }, 1500);
  };

  const handleReset = (): void => {
    setText(serialized);
    setSavedAt(null);
  };

  const handleSave = useCallback(async (): Promise<void> => {
    if (parsed.value === null || !isDirty || saving) return;
    setSaving(true);
    try {
      await onSaveData(parsed.value);
      setSavedAt(Date.now());
    } finally {
      setSaving(false);
    }
  }, [isDirty, onSaveData, parsed.value, saving]);

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSave();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" onKeyDown={handleKeyDown}>
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-card/30 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <DatabaseIcon size={13} className="shrink-0 text-muted-foreground" />
          <span className="truncate text-xs font-medium text-foreground">Live app data</span>
          <span className="hidden text-2xs text-muted-foreground tabular-nums sm:inline">
            {formatBytes(byteSize)}
          </span>
          {isDirty ? <Badge tone="primary">Modified</Badge> : null}
          {!isDirty && savedAt !== null ? (
            <span className="inline-flex items-center gap-1 text-xs text-success">
              <CheckIcon size={12} /> Saved
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="xs" variant="ghost" onClick={handleCopy}>
            {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button size="xs" variant="outline" disabled={parsed.error !== null} onClick={handleFormat}>
            Format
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

      {/* Quick read-only summary strip of top-level keys */}
      {topEntries.length > 0 ? (
        <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-border/60 bg-background px-4 py-2">
          <span className="shrink-0 text-2xs text-muted-foreground">Keys</span>
          {topEntries.map(([key, val]) => (
            <span
              key={key}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border/70 bg-card px-2 py-0.5 text-2xs"
            >
              <span className="font-mono font-medium text-foreground">{key}</span>
              <span className="text-muted-foreground tabular-nums">{summarizeValue(val)}</span>
            </span>
          ))}
        </div>
      ) : null}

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
          className="inset-field min-h-0 w-full flex-1 resize-none rounded-xl bg-card/60 p-3.5 font-mono text-xs leading-relaxed text-foreground outline-none"
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main App Workspace
// ---------------------------------------------------------------------------

const WORKSPACE_TABS: readonly {
  readonly id: WorkspaceTab;
  readonly label: string;
  readonly icon: React.JSX.Element;
}[] = [
  { id: 'preview', label: 'Preview', icon: <EyeIcon size={12} /> },
  { id: 'code', label: 'Code', icon: <CodeBracketsIcon size={12} /> },
  { id: 'data', label: 'Data', icon: <DatabaseIcon size={12} /> },
];

export function MiniAppWorkspace({
  detail,
  tab,
  viewport,
  reloadNonce,
  verifying,
  launchingAgent,
  editBarOpen,
  editInstruction,
  onTabChange,
  onViewportChange,
  onBackToGallery,
  onReload,
  onVerifyScreenshot,
  onToggleEditBar,
  onEditInstructionChange,
  onSubmitEditWithAgent,
  onSaveFiles,
  onDeleteFile,
  onSaveData,
  onOpenRename,
  onRequestDelete,
}: {
  detail: MiniAppDetail;
  tab: WorkspaceTab;
  viewport: ViewportPreset;
  reloadNonce: number;
  verifying: boolean;
  launchingAgent: boolean;
  editBarOpen: boolean;
  editInstruction: string;
  onTabChange: (tab: WorkspaceTab) => void;
  onViewportChange: (viewport: ViewportPreset) => void;
  onBackToGallery: () => void;
  onReload: () => void;
  onVerifyScreenshot: () => void;
  onToggleEditBar: () => void;
  onEditInstructionChange: (value: string) => void;
  onSubmitEditWithAgent: (event: React.FormEvent) => void;
  onSaveFiles: (files: MiniAppFile[]) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  onSaveData: (data: Record<string, unknown>) => Promise<void>;
  onOpenRename: () => void;
  onRequestDelete: () => void;
}): React.JSX.Element {
  const editInputRef = useRef<HTMLInputElement>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    if (editBarOpen) {
      editInputRef.current?.focus();
    }
  }, [editBarOpen]);

  const handleCopyUrl = (): void => {
    void navigator.clipboard?.writeText(detail.url).catch(() => {});
    setCopiedUrl(true);
    window.setTimeout(() => {
      setCopiedUrl(false);
    }, 1500);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Quiet 48px Conductor breadcrumb header matching Desktop.png */}
      <header className="window-header group/header flex shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-[var(--chrome)] px-3.5">
        {/* Left: Mini apps / App title + overflow popover */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <button
            type="button"
            onClick={onBackToGallery}
            aria-label="Back to mini apps"
            title="Back to mini apps"
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ArrowLeftIcon size={13} className="lg:hidden" />
            <span className="hidden lg:inline">Mini apps</span>
          </button>
          <span className="hidden shrink-0 text-muted-foreground/45 lg:inline" aria-hidden="true">
            /
          </span>
          <AppGlyph
            icon={detail.icon}
            template={detail.template}
            seed={detail.id}
            size={11}
            framed
            className="size-5 rounded-[5px]"
          />
          <h1
            className="min-w-0 truncate text-[13px] font-medium text-foreground"
            title={detail.description ? `${detail.name} — ${detail.description}` : detail.name}
          >
            {detail.name}
          </h1>
          <ActionPopover
            label="App actions"
            trigger={<ChevronDownIcon size={12} className="text-muted-foreground" />}
          >
            <Button variant="ghost" onClick={onOpenRename}>
              <PencilIcon size={14} /> Edit name &amp; description
            </Button>
            <Button variant="ghost" onClick={handleCopyUrl}>
              {copiedUrl ? <CheckIcon size={14} className="text-success" /> : <CopyIcon size={14} />}
              {copiedUrl ? 'Copied local URL' : 'Copy local URL'}
            </Button>
            <Button variant="ghost" onClick={onBackToGallery}>
              <PlusIcon size={14} /> All mini apps
            </Button>
            <hr className="my-1 border-border" />
            <Button
              variant="ghost"
              className="text-destructive-foreground hover:text-destructive-foreground"
              onClick={onRequestDelete}
            >
              <TrashIcon size={14} /> Delete app
            </Button>
          </ActionPopover>
        </div>

        {/* Center: Conductor native segmented control */}
        <div role="tablist" aria-label="App view" className="seg-control shrink-0">
          {WORKSPACE_TABS.map((item, index) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-active={active}
                tabIndex={active ? 0 : -1}
                onClick={() => {
                  onTabChange(item.id);
                }}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                  event.preventDefault();
                  const nextIdx =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? WORKSPACE_TABS.length - 1
                        : (index + (event.key === 'ArrowRight' ? 1 : -1) + WORKSPACE_TABS.length) %
                          WORKSPACE_TABS.length;
                  const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
                  const nextBtn = buttons?.[nextIdx];
                  nextBtn?.focus();
                  nextBtn?.click();
                }}
                className="seg-item h-[26px] gap-1.5 px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-ring"
              >
                {item.icon}
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Right: Quiet runtime controls */}
        <div className="flex shrink-0 items-center gap-1">
          {tab === 'preview' ? (
            <div
              role="group"
              aria-label="Viewport size"
              className="inline-flex items-center rounded-lg border border-border/80 bg-card/70 p-0.5"
            >
              {(
                [
                  { id: 'desktop', label: 'Desktop', icon: <MonitorIcon size={12} /> },
                  { id: 'tablet', label: 'Tablet', icon: <TabletIcon size={12} /> },
                  { id: 'mobile', label: 'Mobile', icon: <PhoneIcon size={12} /> },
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
                      onViewportChange(vp.id);
                    }}
                    className={cn(
                      'inline-flex size-6 cursor-pointer items-center justify-center rounded-md transition-colors focus-visible:outline-2 focus-visible:outline-ring',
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
            variant="ghost"
            aria-label="Reload preview"
            title="Reload preview"
            className="size-7"
            onClick={onReload}
          >
            <RotateIcon size={13} />
          </Button>

          <Button
            size="xs"
            variant="ghost"
            disabled={verifying}
            aria-label="Verify screenshot"
            title="Capture a verification screenshot and check for console errors"
            className="h-7 px-2"
            onClick={onVerifyScreenshot}
          >
            {verifying ? <Spinner size={12} /> : <ImageIcon size={13} />}
            <span>Verify</span>
          </Button>

          <Button
            size="xs"
            variant={editBarOpen ? 'primary' : 'outline'}
            aria-label="Edit with agent"
            aria-expanded={editBarOpen}
            className="h-7 px-2.5"
            onClick={onToggleEditBar}
          >
            <SparklesIcon size={12} />
            <span className="hidden xl:inline">Edit with Agent</span>
            <span className="xl:hidden">Edit</span>
          </Button>
        </div>
      </header>

      {/* Inline Edit with Agent composer strip */}
      {editBarOpen ? (
        <div className="shrink-0 border-b border-border/80 bg-card/75 px-4 py-2.5">
          <form onSubmit={onSubmitEditWithAgent} className="mx-auto flex max-w-4xl flex-col gap-2">
            <div className="flex items-center gap-2">
              <SparklesIcon size={13} className="shrink-0 text-primary" />
              <input
                ref={editInputRef}
                type="text"
                value={editInstruction}
                onChange={(event) => {
                  onEditInstructionChange(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    onToggleEditBar();
                  }
                }}
                placeholder={`Ask an agent to update "${detail.name}"…`}
                className={cn(inputClassName, 'h-8 flex-1 text-xs')}
                disabled={launchingAgent}
              />
              <Button
                type="submit"
                size="xs"
                variant="primary"
                className="h-8 px-3"
                disabled={editInstruction.trim().length === 0 || launchingAgent}
              >
                {launchingAgent ? <Spinner size={12} /> : <ArrowUpIcon size={12} />}
                Send
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Close edit bar"
                className="size-7"
                onClick={onToggleEditBar}
              >
                <XIcon size={13} />
              </Button>
            </div>

            {editInstruction.trim().length === 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pl-5">
                {EDIT_SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion.label}
                    type="button"
                    onClick={() => {
                      onEditInstructionChange(suggestion.instruction);
                      editInputRef.current?.focus();
                    }}
                    className="inline-flex h-5 cursor-pointer items-center rounded-md border border-border/70 bg-background px-2 text-2xs text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
                  >
                    {suggestion.label}
                  </button>
                ))}
              </div>
            ) : null}
          </form>
        </div>
      ) : null}

      {/* Active runtime view */}
      {tab === 'preview' ? (
        <PreviewTab
          detail={detail}
          reloadNonce={reloadNonce}
          viewport={viewport}
          onResetViewport={() => {
            onViewportChange('desktop');
          }}
        />
      ) : tab === 'code' ? (
        <CodeTab
          key={detail.id}
          detail={detail}
          onSaveFiles={onSaveFiles}
          onDeleteFile={onDeleteFile}
        />
      ) : (
        <DataTab detail={detail} onSaveData={onSaveData} />
      )}
    </div>
  );
}
