import { useEffect, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { ArrowUp, AtSign, ChevronRight, ExternalLink, File, Folder, FolderOpen, RefreshCw, Save, TextQuote, X } from 'lucide-react';
import type { DocumentFile, FileEntry, Input } from '@shared/desk';
import { useThemeStore } from '../../stores/theme-store';
import { usePreferences } from '../../stores/preferences';
import { cn } from '../../lib/cn';
import { DeskAlert, DeskEmptyState, errorText, insertContext, Tool } from './controls';
import { MenuSelect } from '../ui/MenuSelect';

type External = Input<'desk.open'>['editor'];
type BufferFile = DocumentFile & { original: string };
const buffers = new Map<string, Record<string, BufferFile>>();

export default function Editor({
  taskId,
  review,
  reveal,
}: {
  taskId: string;
  review: (line: string) => void;
  /** A file to show, e.g. from a context chip. */
  reveal?: { path: string } | null;
}) {
  const [dir, setDir] = useState('');
  const [file, setFile] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [query, setQuery] = useState('');
  const [docs, setDocs] = useState<Record<string, BufferFile>>(() => buffers.get(taskId) ?? {});
  const [error, fail] = useState('');
  const [language, setLanguage] = useState<LanguageSupport>();
  const [external, setExternal] = useState<External>(() => (localStorage.getItem('conductor.editor') as External) || 'Finder');
  const [revision, reload] = useState(0);
  const [saving, setSaving] = useState(false);
  const view = useRef<EditorView | null>(null);
  const theme = useThemeStore((s) => s.appearance);
  const wrap = usePreferences((s) => s.wrap);
  const current = docs[file];
  const dirty = current && current.text !== current.original;

  useEffect(() => {
    let alive = true;
    void window.conductor.desk
      .files(taskId, dir)
      .then((list) => {
        if (alive) {
          setEntries(list);
          fail('');
        }
      })
      .catch((e) => {
        if (alive) fail(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, [taskId, dir, revision]);

  useEffect(() => {
    let alive = true;
    setLanguage(undefined);
    void LanguageDescription.matchFilename(languages, file)
      ?.load()
      .then((lang) => {
        if (alive) setLanguage(lang);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [file]);

  useEffect(() => {
    const changed = Object.entries(docs).filter(([, d]) => d.text !== d.original);
    if (changed.length) buffers.set(taskId, Object.fromEntries(changed));
    else buffers.delete(taskId);
  }, [docs, taskId]);

  useEffect(() => {
    if (reveal) void open(reveal.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [reveal]);

  async function open(path: string, refresh = false) {
    if (!refresh && docs[path]) {
      setFile(path);
      return;
    }
    if (refresh && dirty && !confirm('Discard unsaved edits and reload?')) return;
    try {
      const data = await window.conductor.desk.read(taskId, path);
      setDocs((old) => ({ ...old, [path]: { ...data, original: data.text } }));
      setFile(path);
      fail('');
    } catch (e) {
      fail(errorText(e));
    }
  }

  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const data = await window.conductor.desk.save({ taskId, path: file, text: current.text, revision: current.revision });
      setDocs((old) => ({ ...old, [file]: { ...data, text: old[file]?.text ?? data.text, original: data.text } }));
      fail('');
    } catch (e) {
      fail(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  function closeFile(target: string) {
    const doc = docs[target];
    if (doc && doc.text !== doc.original && !confirm('Discard unsaved edits?')) return;
    const next = { ...docs };
    delete next[target];
    setDocs(next);
    if (file === target) {
      const remaining = Object.keys(next);
      setFile(remaining[remaining.length - 1] ?? '');
    }
  }

  function quote() {
    const state = view.current?.state;
    if (!state) return;
    const { from, to } = state.selection.main;
    const a = state.doc.lineAt(from);
    const b = state.doc.lineAt(Math.max(from, to - 1));
    review(file + ':' + a.number + (b.number !== a.number ? '-' + b.number : '') + '\n' + (from === to ? a.text : state.sliceDoc(from, to)));
  }

  const filtered = entries.filter((e) => e.name.toLowerCase().includes(query.toLowerCase()));
  const segments = (file || dir).split('/').filter(Boolean);

  return (
    <div
      className="flex h-full min-h-0 flex-col text-xs"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
          e.preventDefault();
          void save();
        }
      }}
    >
      {/* File tabs */}
      <div className="desk-bar">
        <button type="button" onClick={() => setFile('')} aria-pressed={!file}>
          <FolderOpen size={12.5} />
          Explorer
        </button>
        {Object.entries(docs).map(([path, d]) => {
          const isDirty = d.text !== d.original;
          const isActive = path === file;
          return (
            <div
              key={path}
              className={cn(
                'inline-flex h-7 shrink-0 items-center rounded-md border transition-colors',
                isActive ? 'border-border bg-accent text-foreground' : 'border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              <button
                type="button"
                title={path}
                aria-pressed={isActive}
                onClick={() => setFile(path)}
                className="!h-full !rounded-r-none !bg-transparent !px-2"
              >
                {isDirty && <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-label="Unsaved" />}
                <span className="max-w-32 truncate">{path.split('/').pop()}</span>
              </button>
              <button
                type="button"
                aria-label={'Close ' + (path.split('/').pop() ?? 'file')}
                disabled={saving}
                onClick={() => closeFile(path)}
                className="!h-full !rounded-l-none !bg-transparent !px-1 text-muted-foreground hover:text-foreground"
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Action bar */}
      <div className="desk-bar">
        {file ? (
          <>
            <button
              type="button"
              className={cn(dirty && 'desk-btn-primary')}
              disabled={!dirty || saving}
              onClick={() => void save()}
              title="Save file (⌘S)"
            >
              <Save size={12.5} />
              {saving ? 'Saving…' : 'Save'}
            </button>
            <Tool icon={TextQuote} label="Review selection or current line" click={quote}>
              Review
            </Tool>
            <Tool
              icon={AtSign}
              label="Mention file in composer"
              click={() => insertContext({ kind: 'file', label: file, payload: '@' + file, source: { path: file } })}
            >
              Mention
            </Tool>
          </>
        ) : (
          <>
            <Tool
              icon={ArrowUp}
              label="Parent folder"
              disabled={!dir}
              click={() => {
                setDir(dir.split('/').slice(0, -1).join('/'));
                setQuery('');
              }}
            />
            <input className="flex-1" placeholder="Filter files…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </>
        )}
        <Tool icon={RefreshCw} label="Reload" click={() => (file ? void open(file, true) : reload((v) => v + 1))} />
        <MenuSelect
          label="External editor"
          className="max-w-36"
          value={external}
          onChange={(next) => {
            setExternal(next as External);
            localStorage.setItem('conductor.editor', next);
          }}
          options={['Finder', 'Visual Studio Code', 'Cursor', 'Zed', 'Sublime Text'].map((s) => ({ value: s, label: s }))}
        />
        <Tool
          icon={ExternalLink}
          label={'Open in ' + external}
          click={() => void window.conductor.desk.open({ taskId, path: file || dir, editor: external }).catch((e) => fail(errorText(e)))}
        />
      </div>

      {/* Breadcrumb bar */}
      <div
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/70 bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground"
        title={file || dir || 'Workspace'}
      >
        <button
          type="button"
          className="shrink-0 cursor-pointer font-medium hover:text-foreground"
          onClick={() => {
            setFile('');
            setDir('');
            setQuery('');
          }}
        >
          Workspace
        </button>
        {segments.map((seg, idx) => {
          const isLast = idx === segments.length - 1;
          const partial = segments.slice(0, idx + 1).join('/');
          return (
            <span key={partial} className="inline-flex shrink-0 items-center gap-1">
              <ChevronRight size={11} className="opacity-50" />
              {isLast ? (
                <span className="font-mono font-medium text-foreground">{seg}</span>
              ) : (
                <button
                  type="button"
                  className="cursor-pointer font-mono hover:text-foreground"
                  onClick={() => {
                    setFile('');
                    setDir(partial);
                    setQuery('');
                  }}
                >
                  {seg}
                </button>
              )}
            </span>
          );
        })}
      </div>

      {error && <DeskAlert message={error} onDismiss={() => fail('')} />}

      {current ? (
        <CodeMirror
          key={file}
          className="desk-editor min-h-0 flex-1 overflow-hidden"
          theme={theme}
          value={current.text}
          onCreateEditor={(editor) => {
            view.current = editor;
          }}
          extensions={[...(language ? [language] : []), ...(wrap ? [EditorView.lineWrapping] : [])]}
          onChange={(text) => setDocs((old) => ({ ...old, [file]: { ...old[file]!, text } }))}
        />
      ) : filtered.length === 0 ? (
        <DeskEmptyState
          icon={Folder}
          title={query ? 'No matching files' : 'Empty folder'}
          description={query ? `No files match "${query}" in this folder.` : 'This directory has no files yet.'}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {filtered.map((e) => {
            const path = dir ? dir + '/' + e.name : e.name;
            return (
              <button
                type="button"
                key={path}
                className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-foreground/90 transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => {
                  if (e.directory) {
                    setDir(path);
                    setQuery('');
                  } else {
                    void open(path);
                  }
                }}
              >
                {e.directory ? (
                  <Folder size={14} className="shrink-0 text-primary" />
                ) : (
                  <File size={14} className="shrink-0 text-muted-foreground" />
                )}
                <span className="truncate font-mono text-[12px]">{e.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
