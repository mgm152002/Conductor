import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import parse from 'parse-diff';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Columns2,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  Plus,
  RefreshCw,
  UploadCloud,
} from 'lucide-react';
import type { GitAction, ProjectRepository, Repository } from '@shared/desk';
import type { ThreadPrLink } from '@shared/github-contract';
import { usePreferences } from '../../stores/preferences';
import { useTaskStore, useWorkspaceStore } from '../../stores';
import { cn } from '../../lib/cn';
import { DeskAlert, DeskEmptyState, errorText, Tool } from './controls';
import { MenuSelect } from '../ui/MenuSelect';

type Source = Extract<GitAction, { op: 'diff' }>['source'];

export function splitRows(changes: parse.Change[]) {
  const rows: [parse.Change | null, parse.Change | null][] = [];
  let pending = -1;
  for (const line of changes) {
    if (line.type === 'normal') {
      rows.push([line, line]);
      pending = -1;
    } else if (line.type === 'del') {
      if (pending === -1) pending = rows.length;
      rows.push([line, null]);
    } else if (pending >= 0 && pending < rows.length) {
      rows[pending++]![1] = line;
      if (pending === rows.length) pending = -1;
    } else rows.push([null, line]);
  }
  return rows;
}

function statusBadge(status: string): { label: string; cls: string } {
  const code = status.trim() || '?';
  if (code.includes('?')) return { label: 'U', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-300' };
  if (code.includes('D')) return { label: 'D', cls: 'bg-red-500/15 text-red-600 dark:text-red-300' };
  if (code.includes('A')) return { label: 'A', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' };
  if (code.includes('R')) return { label: 'R', cls: 'bg-violet-500/15 text-violet-600 dark:text-violet-300' };
  return { label: code.slice(0, 2), cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-300' };
}

function Patch({ text, review }: { text: string; review: (line: string) => void }) {
  const [split, setSplit] = useState(false);
  const [query, filter] = useState('');
  const deferredQuery = useDeferredValue(query);
  const files = useMemo(() => parse(text), [text]);
  const colors = usePreferences((s) => s.colors);
  const visibleFiles = useMemo(() => {
    if (!deferredQuery) return files;
    return files.filter((f) => {
      const name = (f.deleted ? f.from : f.to) ?? '';
      return (
        name.toLowerCase().includes(deferredQuery) ||
        f.chunks.some((c) => c.changes.some((l) => l.content.toLowerCase().includes(deferredQuery)))
      );
    });
  }, [files, deferredQuery]);
  const chunkRows = useMemo(
    () =>
      visibleFiles.map((f) =>
        f.chunks.map((c) => (split ? splitRows(c.changes) : c.changes.map((l) => [l]))),
      ),
    [visibleFiles, split],
  );

  return (
    <>
      <div className="desk-bar">
        <Tool icon={Columns2} label="Split view" active={split} click={() => setSplit(!split)}>
          Split
        </Tool>
        <input
          placeholder="Filter files and lines…"
          value={query}
          onChange={(e) => filter(e.target.value.toLowerCase())}
          className="flex-1"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {files.length === 0 && (
          <DeskEmptyState
            icon={FileDiff}
            title="No changes"
            description="No diff hunks in this comparison. Switch the diff source above or make edits in the workspace."
          />
        )}
        {visibleFiles.map((f, i) => {
          const name = (f.deleted ? f.from : f.to) ?? '';
          return (
            <details open key={name + i} className="group border-b border-border/70 [content-visibility:auto] [contain-intrinsic-size:auto_240px]">
              <summary className="sticky top-0 z-10 flex cursor-pointer list-none items-center gap-2 border-b border-border/70 bg-surface-raised/95 px-3 py-2 backdrop-blur-sm hover:bg-accent/50">
                <ChevronRight size={12} className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium text-foreground">{name}</span>
                <span className="shrink-0 font-mono text-[11px] font-medium text-emerald-600 dark:text-emerald-400">+{f.additions}</span>
                <span className="shrink-0 font-mono text-[11px] font-medium text-red-600 dark:text-red-400">−{f.deletions}</span>
              </summary>
              {f.chunks.map((c, j) => (
                <div key={j} className="font-mono text-[11px] leading-[1.55]">
                  <div className="border-b border-border/40 bg-muted/40 px-3 py-0.5 text-[10.5px] text-muted-foreground">
                    {c.content}
                  </div>
                  {(chunkRows[i]?.[j] ?? []).map((row, k) => (
                    <div className="flex" key={k}>
                      {row.map((line, col) => {
                        if (!line) return <span key={col} className="flex-1 bg-muted/20" />;
                        const n = line.type === 'normal' ? (split && col === 0 ? line.ln1 : line.ln2) : line.ln;
                        const color =
                          line.type === 'add'
                            ? colors
                              ? 'bg-blue-500/15'
                              : 'bg-emerald-500/12'
                            : line.type === 'del'
                              ? colors
                                ? 'bg-orange-500/15'
                                : 'bg-red-500/12'
                              : '';
                        return (
                          <button
                            type="button"
                            key={col}
                            title="Add review comment"
                            onClick={() =>
                              review(name + ':' + n + (line.type === 'del' ? ' (removed)' : '') + '\n' + line.content)
                            }
                            className={cn(
                              'flex min-w-0 flex-1 cursor-pointer text-left transition-colors hover:bg-primary/15',
                              color,
                              split && col === 0 && 'border-r border-border/50',
                            )}
                          >
                            <span className="w-10 shrink-0 select-none border-r border-border/40 pr-2 text-right tabular-nums text-muted-foreground/70">
                              {n}
                            </span>
                            <span className="pl-2 whitespace-pre-wrap break-all">{line.content}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </details>
          );
        })}
      </div>
    </>
  );
}

export default function GitPanel({ taskId, review }: { taskId: string; review: (line: string) => void }) {
  const [info, setInfo] = useState<Repository>();
  const [rev, bump] = useState(0);
  const [source, setSource] = useState<Source>('working');
  const [ref, setRef] = useState('');
  const [ignoreSpace, toggle] = useState(false);
  const [patch, setPatch] = useState('');
  const [message, setMessage] = useState('');
  const [branch, setBranch] = useState('');
  const [note, report] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useTaskStore((s) => s.tasks[taskId]);
  const workspaceId = task?.workspaceId;
  const threadId = task ? (task.threadId ?? task.id) : undefined;
  // Multi-repository projects: Git actions address one repository of the thread folder.
  const [repos, setRepos] = useState<ProjectRepository[]>([]);
  const [repo, pick] = useState<string>();
  const [links, setLinks] = useState<ThreadPrLink[]>([]);

  useEffect(() => {
    let active = true;
    if (!workspaceId) return;
    void window.conductor.desk
      .repos({ op: 'list', workspaceId })
      .then((list) => {
        if (active) {
          setRepos(list);
          pick((p) => (list.some((r) => r.name === p) ? p : list[0]?.name));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [workspaceId, rev]);

  useEffect(() => {
    let active = true;
    if (!workspaceId || !threadId || !repos.length) return;
    void window.conductor.github
      .threadPrs({ workspaceId, threadId })
      .then((l) => {
        if (active) setLinks(l);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [workspaceId, threadId, repos.length, rev]);

  const multi = repos.length > 0;

  useEffect(() => {
    let active = true;
    if (multi && !repo) return;
    void window.conductor.desk
      .git(taskId, { op: 'info' }, repo)
      .then((r) => {
        if (active) setInfo(r);
      })
      .catch((e) => {
        if (active) {
          setInfo(undefined);
          report(errorText(e));
        }
      });
    return () => {
      active = false;
    };
  }, [taskId, rev, repo, multi]);

  async function repositories(op: 'detect' | 'add' | 'remove') {
    if (!workspaceId) return;
    try {
      let next: ProjectRepository[] | undefined;
      if (op === 'detect') next = await window.conductor.desk.repos({ op, workspaceId });
      else if (op === 'add') {
        const path = await window.conductor.system.pickDirectory({ title: 'Add a repository to this project' });
        if (path) next = await window.conductor.desk.repos({ op, workspaceId, path });
      } else if (repo && confirm(`Remove repository "${repo}" from this project?`)) {
        next = await window.conductor.desk.repos({ op, workspaceId, name: repo });
      }
      if (!next) return;
      setRepos(next);
      pick((p) => (next.some((r) => r.name === p) ? p : next[0]?.name));
      bump((v) => v + 1);
    } catch (e) {
      report(errorText(e));
    }
  }

  async function openPr() {
    if (!workspaceId || !threadId || !repo || busy) return;
    setBusy(true);
    report('');
    try {
      const r = await window.conductor.github.createRepoPr({ workspaceId, threadId, repo });
      report(
        r.status === 'no-changes'
          ? 'No changes to open a PR for on ' + r.branch + '.'
          : (r.status === 'created' ? 'Opened ' : 'Already open: ') + r.pr.url,
      );
      bump((v) => v + 1);
    } catch (e) {
      report(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    setPatch('');
    if (!info?.branch || ((source === 'commit' || source === 'branch') && !ref) || (source === 'turn' && !info.turns?.length))
      return;
    void window.conductor.desk
      .git(taskId, { op: 'diff', source, ignoreSpace, ...(ref ? { ref } : {}) }, repo)
      .then((r) => {
        if (active) setPatch(r.output);
      })
      .catch((e) => {
        if (active) report(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [info, source, ref, ignoreSpace, taskId, repo]);

  async function run(command: GitAction) {
    if (busy) return;
    if (
      ['push', 'pull', 'switch', 'branch', 'init'].includes(command.op) &&
      !confirm('Run git ' + command.op + ('ref' in command ? ' ' + command.ref : '') + ' in this checkout?')
    )
      return;
    setBusy(true);
    report('');
    try {
      const r = await window.conductor.desk.git(taskId, command, repo);
      report(r.output);
      bump((v) => v + 1);
      if (command.op === 'commit') setMessage('');
      if (command.op === 'branch') setBranch('');
    } catch (e) {
      report(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const selectedRepo = repos.find((r) => r.name === repo);
  const changedFiles = info?.files ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      {(multi || (!info?.branch && workspaceId)) && (
        <div className="desk-bar">
          {multi && (
            <MenuSelect
              label="Repository"
              className="max-w-40"
              value={repo ?? ''}
              onChange={(next) => {
                pick(next);
                setSource('working');
                setRef('');
              }}
              options={repos.map((r) => ({ value: r.name, label: r.name, hint: r.path }))}
            />
          )}
          <span className="flex-1" />
          {multi &&
            links
              .filter((l) => l.repoName === repo)
              .map((l) => (
                <button
                  type="button"
                  key={l.repoFullName + l.number}
                  className="desk-btn-outline"
                  title={l.url}
                  onClick={() => void window.conductor.github.openPr(l.url).catch((e) => report(errorText(e)))}
                >
                  #{l.number} {l.state}
                </button>
              ))}
          {multi && (
            <button
              type="button"
              className="desk-btn-primary"
              disabled={busy || !info?.branch}
              title="Commit this repository's changes, push the thread branch and open a pull request"
              onClick={() => void openPr()}
            >
              Open PR
            </button>
          )}
          {selectedRepo?.source === 'explicit' && (
            <button type="button" title="Remove this repository from the project" onClick={() => void repositories('remove')}>
              Remove
            </button>
          )}
          <button
            type="button"
            className="desk-btn-outline"
            title="Find repositories one level below the project folder"
            onClick={() => void repositories('detect')}
          >
            Detect
          </button>
          <button
            type="button"
            className="desk-btn-outline"
            title="Add a repository from another folder"
            onClick={() => void repositories('add')}
          >
            Add…
          </button>
        </div>
      )}

      {/* Branch & remote actions */}
      <div className="desk-bar">
        <GitBranch size={13.5} className="shrink-0 text-primary" />
        <span className="min-w-16 flex-1 truncate font-mono font-medium text-foreground" title={info?.branch}>
          {info?.branch ?? info?.output ?? 'Loading…'}
        </span>
        <Tool icon={RefreshCw} label="Refresh status" click={() => bump((v) => v + 1)} />
        {!info?.branch ? (
          <button type="button" className="desk-btn-primary" disabled={!info || busy} onClick={() => void run({ op: 'init' })}>
            Initialize Git
          </button>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => void run({ op: 'fetch' })}>
              Fetch
            </button>
            <Tool icon={ArrowDown} label="Pull fast-forward only" disabled={busy} click={() => void run({ op: 'pull' })}>
              Pull
            </Tool>
            <Tool icon={ArrowUp} label="Push HEAD to origin" disabled={busy} click={() => void run({ op: 'push' })}>
              Push
            </Tool>
          </>
        )}
      </div>

      {info?.branch && workspaceId && (
        <Publish
          workspaceId={workspaceId}
          remotes={info.remotes ?? []}
          {...(repo ? { repo } : {})}
          done={(text) => {
            report(text);
            bump((v) => v + 1);
          }}
        />
      )}

      {note && <DeskAlert tone="info" message={note} onDismiss={() => report('')} />}

      {info?.branch ? (
        <>
          <details className="group border-b border-border/70 bg-muted/15">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-1.5 font-medium text-muted-foreground hover:text-foreground">
              <ChevronRight size={12} className="transition-transform group-open:rotate-90" />
              <span>Branches</span>
              {info.branches && (
                <span className="rounded-full bg-muted px-1.5 py-px text-[10px] tabular-nums">
                  {info.branches.filter((b) => !b.startsWith('origin/')).length}
                </span>
              )}
            </summary>
            <div className="desk-bar !border-b-0 !bg-transparent">
              <MenuSelect
                disabled={busy}
                label="Switch branch"
                searchable={(info.branches?.length ?? 0) > 8}
                className="max-w-36"
                value=""
                onChange={(next) => {
                  if (next) void run({ op: 'switch', ref: next });
                }}
                options={[
                  { value: '', label: 'Switch…', disabled: true },
                  ...(info.branches?.filter((b) => !b.startsWith('origin/')).map((b) => ({ value: b, label: b })) ?? []),
                ]}
              />
              <input
                className="flex-1 font-mono"
                placeholder="New branch name…"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
              />
              <button
                type="button"
                className="desk-btn-outline"
                disabled={!branch || busy}
                onClick={() => void run({ op: 'branch', ref: branch })}
              >
                Create
              </button>
            </div>
          </details>

          {changedFiles.length > 0 && (
            <div className="max-h-36 shrink-0 overflow-y-auto border-b border-border/70 px-2 py-1">
              {changedFiles.map((f) => {
                const badge = statusBadge(f.status);
                return (
                  <div
                    key={f.path}
                    className="flex items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent/50"
                  >
                    <span
                      className={cn(
                        'inline-flex h-4 min-w-5 shrink-0 items-center justify-center rounded px-1 font-mono text-[10px] font-semibold',
                        badge.cls,
                      )}
                      title={f.status}
                    >
                      {badge.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-foreground/90" title={f.path}>
                      {f.path}
                    </span>
                    {f.status[0] !== ' ' && f.status[0] !== '?' && (
                      <Tool
                        icon={Minus}
                        label={'Unstage ' + f.path}
                        disabled={busy}
                        click={() => void run({ op: 'unstage', path: f.path })}
                      />
                    )}
                    {f.status[1] !== ' ' && (
                      <Tool
                        icon={Plus}
                        label={'Stage ' + f.path}
                        disabled={busy}
                        click={() => void run({ op: 'stage', path: f.path })}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Commit bar */}
          <div className="desk-bar">
            <GitCommitHorizontal size={13.5} className="shrink-0 text-muted-foreground" />
            <input
              className="flex-1"
              value={message}
              placeholder="Commit message…"
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && message.trim() && !busy) void run({ op: 'commit', message });
              }}
            />
            <button
              type="button"
              className="desk-btn-primary"
              disabled={!message.trim() || busy}
              onClick={() => void run({ op: 'commit', message })}
            >
              Commit staged
            </button>
          </div>

          {/* Diff controls */}
          <div className="desk-bar">
            <MenuSelect
              label="Diff source"
              value={source}
              onChange={(next) => {
                setSource(next as Source);
                setRef('');
              }}
              options={[
                { value: 'working', label: 'Unstaged' },
                { value: 'staged', label: 'Staged' },
                { value: 'branch', label: 'Base branch' },
                { value: 'commit', label: 'Commit' },
                { value: 'turn', label: 'Since turn' },
              ]}
            />
            {(source === 'branch' || source === 'commit') && (
              <MenuSelect
                label="Compare ref"
                searchable
                className="max-w-44"
                value={ref}
                onChange={setRef}
                options={[
                  { value: '', label: 'Choose…', disabled: true },
                  ...((source === 'branch' ? info.branches : info.commits)?.map((r) => ({
                    value: r.split(' ')[0]!,
                    label: r,
                  })) ?? []),
                ]}
              />
            )}
            {source === 'turn' &&
              (info.turns?.length ? (
                <MenuSelect
                  label="Turn"
                  className="max-w-44"
                  value={ref}
                  onChange={setRef}
                  options={[
                    { value: '', label: 'Latest turn' },
                    ...info.turns.map((t) => ({ value: t.id, label: t.label })),
                  ]}
                />
              ) : (
                <span className="text-muted-foreground">No turn snapshots yet</span>
              ))}
            <span className="flex-1" />
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-muted-foreground hover:text-foreground">
              <input type="checkbox" checked={ignoreSpace} onChange={() => toggle(!ignoreSpace)} />
              Ignore whitespace
            </label>
          </div>

          <Patch text={patch} review={review} />
        </>
      ) : (
        info && (
          <DeskEmptyState
            icon={GitBranch}
            title="Not a Git repository"
            description="Initialize Git above or detect/add a repository in this project to view diffs, stage files, and commit changes."
          />
        )
      )}
    </div>
  );
}

/** Create a GitHub repository for this checkout's repository, add it as a remote and push the branch. */
function Publish({
  workspaceId,
  remotes,
  repo,
  done,
}: {
  workspaceId: string;
  remotes: string[];
  repo?: string;
  done: (text: string) => void;
}) {
  const project = useWorkspaceName(workspaceId);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [description, setDescription] = useState('');
  const [remote, setRemote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = remote.trim() || 'origin';
  const taken = remotes.includes(chosen);

  // Already published (has origin): offered only under another remote name.
  if (remotes.includes('origin') && !remote && !name) {
    return (
      <details className="group border-b border-border/70 bg-muted/15 px-3 py-1.5">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground">
          <ChevronRight size={12} className="transition-transform group-open:rotate-90" />
          <UploadCloud size={12.5} />
          <span>Publish to another GitHub repository…</span>
        </summary>
        <input
          className="desk-input mt-2 w-full"
          aria-label="Remote name"
          placeholder="New remote name, e.g. github"
          value={remote}
          onChange={(e) => setRemote(e.target.value)}
        />
      </details>
    );
  }

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await window.conductor.github.publish({
        workspaceId,
        name: (name.trim() || repo || project).replace(/[^A-Za-z0-9._-]+/g, '-'),
        private: visibility === 'private',
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(remote.trim() ? { remote: remote.trim() } : {}),
        ...(repo ? { repo } : {}),
      });
      done('Published ' + r.repo.fullName + ' and pushed ' + r.branch + ' to ' + r.remote + '.\n' + r.output);
      setName('');
      setDescription('');
      setRemote('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="group border-b border-border/70 bg-muted/15 px-3 py-1.5" open={remotes.length === 0 ? undefined : true}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground">
        <ChevronRight size={12} className="transition-transform group-open:rotate-90" />
        <UploadCloud size={12.5} />
        <span>Publish to GitHub…</span>
      </summary>
      <div className="mt-2 flex flex-col gap-1.5 pb-1">
        <input
          className="desk-input"
          aria-label="Repository name"
          placeholder={(repo || project || 'repository').replace(/[^A-Za-z0-9._-]+/g, '-')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="desk-input"
          aria-label="Description"
          placeholder="Description (optional)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="flex items-center gap-1.5">
          <MenuSelect
            variant="box"
            className="h-7 w-24 shrink-0"
            label="Visibility"
            value={visibility}
            onChange={(next) => setVisibility(next as 'private' | 'public')}
            options={[
              { value: 'private', label: 'Private' },
              { value: 'public', label: 'Public' },
            ]}
          />
          <input
            className="desk-input min-w-0 flex-1 font-mono"
            aria-label="Remote name"
            placeholder="origin"
            value={remote}
            onChange={(e) => setRemote(e.target.value)}
          />
          <button
            type="button"
            disabled={busy || taken}
            onClick={() => void submit()}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:cursor-default disabled:opacity-40"
          >
            {busy ? 'Publishing…' : 'Create and push'}
          </button>
        </div>
        {taken && <p className="text-[11px] text-warning">A remote named {chosen} already exists. Choose a different remote name.</p>}
        {error && (
          <p role="alert" className="text-[11px] text-warning">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}

function useWorkspaceName(id: string) {
  return useWorkspaceStore((s) => s.workspaces.find((w) => w.id === id)?.name ?? '');
}
