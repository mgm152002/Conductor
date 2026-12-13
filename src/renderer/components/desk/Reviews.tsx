import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  GitPullRequest,
  Layers,
  Loader2,
  MessageSquare,
  RefreshCw,
  TextQuote,
  XCircle,
} from 'lucide-react';
import type { PrLineComment, PrMergeMethod, PrStackView, PullRequestBundle, PullRequestRecord } from '@shared/github-contract';
import { useTaskStore, useUiStore, useWorkspaceStore } from '../../stores';
import { cn } from '../../lib/cn';
import { DeskAlert, DeskEmptyState, errorText, insertContext, Tool } from './controls';
import { MenuSelect } from '../ui/MenuSelect';
import { readLocal, saveLocal } from '../chat/drafting';
import { Markdown } from '../chat/Markdown';

/** Where a review note lands when it is submitted to GitHub as a line comment. */
export type ReviewTarget = Omit<PrLineComment, 'body'> & { workspaceId: string; number: number };

function prStateBadge(state: string): { label: string; cls: string } {
  const s = state.toLowerCase();
  if (s === 'merged') return { label: 'Merged', cls: 'bg-violet-500/15 text-violet-600 dark:text-violet-300' };
  if (s === 'closed') return { label: 'Closed', cls: 'bg-red-500/15 text-red-600 dark:text-red-300' };
  if (s === 'draft') return { label: 'Draft', cls: 'bg-muted text-muted-foreground' };
  return { label: 'Open', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' };
}

function checkIcon(status: string, conclusion?: string | null) {
  const c = (conclusion ?? status).toLowerCase();
  if (c === 'success') return <CheckCircle2 size={13} className="shrink-0 text-emerald-500" />;
  if (c === 'failure' || c === 'timed_out' || c === 'cancelled') return <XCircle size={13} className="shrink-0 text-destructive" />;
  if (c === 'in_progress' || c === 'queued') return <Loader2 size={13} className="shrink-0 animate-spin text-primary" />;
  return <Clock size={13} className="shrink-0 text-muted-foreground" />;
}

export function sortReviewPrs(prs: readonly PullRequestRecord[], workspaceId: string): PullRequestRecord[] {
  return [...prs].sort(
    (a, b) =>
      Number(b.workspaceId === workspaceId) - Number(a.workspaceId === workspaceId) ||
      Number(b.state === 'open') - Number(a.state === 'open') ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      b.number - a.number,
  );
}

export default function Reviews({
  workspaceId,
  active = true,
  review,
}: {
  workspaceId: string;
  active?: boolean;
  review: (line: string, target?: ReviewTarget) => void;
}) {
  const projects = useWorkspaceStore((s) => s.workspaces);
  const [prs, setPrs] = useState<PullRequestRecord[]>([]);
  const [pr, select] = useState<PullRequestRecord>();
  const [bundle, show] = useState<PullRequestBundle>();
  const [revision, refresh] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [watch, monitor] = useState(false);
  const [error, fail] = useState('');
  const [busy, setBusy] = useState('');
  const [reviewers, setReviewers] = useState('');
  const [filter, search] = useState(() => readLocal('conductor.pr.filter', ''));
  const [viewed, mark] = useState(() => readLocal<Record<string, string>>('conductor.pr.viewed', {}));
  // Stacked PRs of the current project (a PR based on another PR's branch).
  const [stacks, setStacks] = useState<PrStackView[]>([]);
  const [method, setMethod] = useState<PrMergeMethod>('squash');

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void window.conductor.github
      .stacks(workspaceId)
      .then((s) => {
        if (alive) setStacks(s);
      })
      .catch(() => {
        if (alive) setStacks([]);
      });
    return () => {
      alive = false;
    };
  }, [workspaceId, revision, active]);

  const openLayer = (number: number) => {
    const known = prs.find((p) => p.workspaceId === workspaceId && p.number === number);
    const layer = stacks.flatMap((s) => s.layers).find((l) => l.number === number);
    const now = new Date().toISOString();
    show(undefined);
    select(
      known ??
        (layer
          ? {
              id: 'github#' + number,
              workspaceId,
              threadKey: '',
              number,
              url: layer.url,
              title: layer.title,
              branch: layer.head,
              state: 'open',
              threadTitle: layer.title,
              createdAt: now,
              updatedAt: now,
            }
          : undefined),
    );
  };

  const stackOf = pr && pr.workspaceId === workspaceId ? stacks.find((s) => s.layers.some((l) => l.number === pr.number)) : undefined;

  const mergeStack = (stack: PrStackView) =>
    void act('stack', async () => {
      const numbers = stack.layers.map((l) => l.number);
      if (
        !confirm(
          'Merge ' +
            numbers.map((n) => '#' + n).join(', ') +
            ' bottom-up into ' +
            stack.base +
            ' (' +
            method +
            ')? Each next PR is retargeted to ' +
            stack.base +
            ' after the one below merges. Stops at the first failure.',
        )
      )
        return;
      const r = await window.conductor.github.mergeStack({ workspaceId, numbers, method });
      useUiStore
        .getState()
        .setNotice(
          (r.merged.length ? 'Merged ' + r.merged.map((n) => '#' + n).join(', ') + '.' : 'Nothing merged.') +
            (r.failed ? ' Stopped at #' + r.failed.number + ': ' + r.failed.error : ''),
        );
      refresh((n) => n + 1);
    });

  const rebaseStack = (stack: PrStackView) =>
    void act('stack', async () => {
      const numbers = stack.layers.map((l) => l.number);
      if (
        !confirm(
          'Rebase each layer of ' +
            numbers.map((n) => '#' + n).join(' → ') +
            ' onto its updated parent in its local worktree and force-push with lease? This rewrites the PR branches on GitHub; a branch someone else pushed to in the meantime is left alone.',
        )
      )
        return;
      const r = await window.conductor.github.rebaseStack({ workspaceId, numbers, confirmed: true });
      useUiStore
        .getState()
        .setNotice(
          (r.rebased.length ? 'Rebased and pushed ' + r.rebased.map((l) => l.branch).join(', ') + '.' : 'Nothing rebased.') +
            (r.failed ? ' Stopped at #' + r.failed.number + ': ' + r.failed.error : ''),
        );
      refresh((n) => n + 1);
    });

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const projectIds = Array.from(new Set([workspaceId, ...projects.map((p) => p.id)]));

    const load = async () => {
      // Show cached PRs immediately so the list renders without waiting on network.
      const cached = await Promise.all(projectIds.map((id) => window.conductor.github.listPrs(id).catch(() => [])));
      if (!alive) return;
      const cachedByProject = new Map(projectIds.map((id, i) => [id, cached[i] ?? []]));
      setPrs(sortReviewPrs(Array.from(cachedByProject.values()).flat(), workspaceId));

      // Sync latest open/updated PRs from GitHub for connected projects.
      setSyncing(true);
      try {
        const synced = await Promise.all(
          projectIds.map(async (id) => {
            try {
              return await window.conductor.github.refreshPrs(id);
            } catch {
              return cachedByProject.get(id) ?? [];
            }
          }),
        );
        if (alive) {
          setPrs(sortReviewPrs(synced.flat(), workspaceId));
        }
      } finally {
        if (alive) setSyncing(false);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [projects, workspaceId, revision, active]);

  useEffect(() => {
    if (!pr) return;
    let alive = true;
    const fetchPr = () =>
      void window.conductor.github
        .getPr({ workspaceId: pr.workspaceId, number: pr.number })
        .then((r) => {
          if (alive) {
            show(r);
            fail('');
          }
        })
        .catch((e) => {
          if (alive) fail(errorText(e));
        });
    fetchPr();
    const timer = watch ? setInterval(fetchPr, 60000) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [pr, revision, watch]);

  useEffect(() => {
    if (!pr) {
      monitor(false);
      return;
    }
    let alive = true;
    void window.conductor.github
      .prWatch({ workspaceId: pr.workspaceId, number: pr.number })
      .then((s) => {
        if (alive) monitor(s.watching);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [pr]);

  const act = async (key: string, run: () => Promise<void>) => {
    setBusy(key);
    fail('');
    try {
      await run();
    } catch (e) {
      fail(errorText(e));
    } finally {
      setBusy('');
    }
  };

  const toggleWatch = () =>
    pr &&
    void act('watch', async () => {
      monitor((await window.conductor.github.watchPr({ workspaceId: pr.workspaceId, number: pr.number, watch: !watch })).watching);
    });

  const workOn = () =>
    pr &&
    void act('work', async () => {
      const task = await window.conductor.github.workOnPr({ workspaceId: pr.workspaceId, number: pr.number });
      useTaskStore.getState().upsert(task);
      useTaskStore.getState().focus(task.id);
    });

  const requestReviewers = () =>
    pr &&
    void act('reviewers', async () => {
      const logins = reviewers
        .split(/[\s,]+/)
        .map((r) => r.replace(/^@/, ''))
        .filter(Boolean);
      show(await window.conductor.github.requestReviewers({ workspaceId: pr.workspaceId, number: pr.number, reviewers: logins }));
      setReviewers('');
    });

  const project = (p: PullRequestRecord) => projects.find((w) => w.id === p.workspaceId)?.name ?? '';
  const d = bundle?.detail;
  const filteredPrs = prs.filter((p) =>
    [p.title, p.branch, p.state, '#' + p.number, project(p)].join(' ').toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      <div className="desk-bar">
        {pr ? (
          <>
            <button
              type="button"
              onClick={() => {
                select(undefined);
                show(undefined);
                monitor(false);
                fail('');
              }}
            >
              <ArrowLeft size={12.5} />
              All reviews
            </button>
            <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={`#${pr.number} ${pr.title}`}>
              <span className="font-mono text-muted-foreground">#{pr.number}</span> {pr.title}
            </span>
            <button
              type="button"
              className="desk-btn-outline"
              aria-pressed={watch}
              disabled={busy === 'watch'}
              onClick={toggleWatch}
              title={
                watch
                  ? 'Stop watching this PR'
                  : pr.threadKey
                    ? 'Check this PR in the background and post new checks, reviews, comments and conflicts to its thread'
                    : 'Check this PR in the background (link it to a thread to get follow-ups)'
              }
            >
              {watch ? <EyeOff size={12} /> : <Eye size={12} />}
              {watch ? 'Unwatch' : 'Watch'}
            </button>
            <Tool
              icon={ExternalLink}
              label="Open on GitHub"
              click={() => void window.conductor.github.openPr(pr.url).catch((e) => fail(errorText(e)))}
            />
          </>
        ) : (
          <input
            className="flex-1"
            placeholder="Search projects, PRs and branches…"
            value={filter}
            onChange={(e) => {
              search(e.target.value);
              saveLocal('conductor.pr.filter', e.target.value);
            }}
          />
        )}
        <Tool
          icon={RefreshCw}
          label="Refresh reviews"
          disabled={syncing}
          className={syncing ? '[&_svg]:animate-spin' : ''}
          click={() => refresh((n) => n + 1)}
        />
      </div>

      {error && <DeskAlert message={error} onDismiss={() => fail('')} />}

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {/* Stacked PRs */}
        {!pr && stacks.length > 0 && (
          <section aria-label="Stacked pull requests" className="mb-3 rounded-lg border border-border bg-surface/50 p-2.5">
            <div className="flex items-center gap-2">
              <Layers size={13} className="shrink-0 text-primary" />
              <strong className="flex-1 font-medium text-foreground">Stacks · {stacks.length}</strong>
              <MenuSelect
                label="Stack merge method"
                value={method}
                onChange={(next) => setMethod(next as PrMergeMethod)}
                options={[
                  { value: 'squash', label: 'Squash' },
                  { value: 'merge', label: 'Merge' },
                  { value: 'rebase', label: 'Rebase' },
                ]}
              />
            </div>
            {stacks.map((stack) => (
              <div key={stack.layers.map((l) => l.number).join('-')} className="mt-2.5 border-t border-border/70 pt-2">
                <ol className="flex flex-col-reverse gap-1">
                  {stack.layers.map((l, i) => (
                    <li key={l.number}>
                      <button
                        type="button"
                        className="block w-full cursor-pointer rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                        onClick={() => openLayer(l.number)}
                      >
                        <span className="font-mono text-[11px] text-muted-foreground">
                          Layer {i + 1} · #{l.number} · {l.head} → {l.base}
                        </span>
                        <strong className="block truncate font-medium text-foreground">{l.title}</strong>
                      </button>
                    </li>
                  ))}
                </ol>
                <p className="mt-1 px-2 text-[11px] text-muted-foreground">
                  Base: <span className="font-mono text-foreground/80">{stack.base}</span>
                </p>
                <div className="mt-2 flex items-center gap-1.5 px-2">
                  <button
                    type="button"
                    className="inline-flex h-7 cursor-pointer items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                    disabled={busy === 'stack'}
                    onClick={() => mergeStack(stack)}
                  >
                    Merge stack
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-40"
                    disabled={busy === 'stack'}
                    title="Rebase local worktrees layer by layer and force-push with lease"
                    onClick={() => rebaseStack(stack)}
                  >
                    Rebase stack
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Stack navigation when inside a stacked PR */}
        {stackOf &&
          pr &&
          (() => {
            const index = stackOf.layers.findIndex((l) => l.number === pr.number);
            const below = stackOf.layers[index - 1],
              above = stackOf.layers[index + 1];
            return (
              <nav
                aria-label="Stack navigation"
                className="mb-3 flex items-center gap-2 rounded-lg border border-border bg-surface/60 px-2.5 py-1.5"
              >
                <button
                  type="button"
                  disabled={!below}
                  onClick={() => below && openLayer(below.number)}
                  className="inline-flex h-6 cursor-pointer items-center rounded px-2 font-mono text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40"
                >
                  ↓ {below ? '#' + below.number : 'Bottom'}
                </button>
                <span className="flex-1 text-center text-[11px] font-medium text-muted-foreground">
                  Stack layer {index + 1} of {stackOf.layers.length}
                </span>
                <button
                  type="button"
                  disabled={!above}
                  onClick={() => above && openLayer(above.number)}
                  className="inline-flex h-6 cursor-pointer items-center rounded px-2 font-mono text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40"
                >
                  {above ? '#' + above.number : 'Top'} ↑
                </button>
              </nav>
            );
          })()}

        {/* PR List */}
        {!pr && filteredPrs.length > 0 && (
          <div className="space-y-1.5">
            {filteredPrs.map((p) => {
              const badge = prStateBadge(p.state);
              return (
                <button
                  type="button"
                  key={p.id}
                  className="block w-full cursor-pointer rounded-lg border border-border/70 bg-surface/40 px-3 py-2.5 text-left transition-colors hover:border-border hover:bg-accent/50"
                  onClick={() => select(p)}
                >
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="truncate font-medium">{project(p)}</span>
                    <span>·</span>
                    <span className="font-mono">#{p.number}</span>
                    <span className="flex-1" />
                    <span className={cn('rounded-full px-1.5 py-px text-[10px] font-semibold', badge.cls)}>{badge.label}</span>
                  </div>
                  <strong className="mt-1 block truncate font-medium text-foreground">{p.title}</strong>
                  <div className="mt-1 flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                    <GitBranch size={11} className="shrink-0 opacity-70" />
                    <span className="truncate">{p.branch}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {!pr && filteredPrs.length === 0 && (
          <DeskEmptyState
            icon={GitPullRequest}
            title={prs.length === 0 ? 'No pull requests synced' : 'No matching pull requests'}
            description={
              prs.length === 0
                ? 'Open a project’s pull requests to sync its GitHub reviews, checks, and inline diff comments.'
                : `No pull requests match "${filter}".`
            }
          />
        )}

        {pr && !bundle && !error && (
          <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
            <Loader2 size={14} className="animate-spin" />
            <span>Loading pull request…</span>
          </div>
        )}

        {d && bundle && (
          <div className="space-y-3">
            {/* Branch & diff summary */}
            <div className="rounded-lg border border-border/80 bg-surface/50 p-2.5">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11.5px]">
                <GitBranch size={12} className="shrink-0 text-primary" />
                <span className="font-medium text-foreground">{d.headBranch}</span>
                <span className="text-muted-foreground">→</span>
                <span className="text-muted-foreground">{d.baseBranch}</span>
                <span className="flex-1" />
                <span className="font-medium text-emerald-600 dark:text-emerald-400">+{d.additions}</span>
                <span className="font-medium text-red-600 dark:text-red-400">−{d.deletions}</span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-accent"
                  onClick={() => insertContext(d.title + ' ' + d.url + '\n' + d.body)}
                >
                  <TextQuote size={12} />
                  Add to draft
                </button>
                <button
                  type="button"
                  className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-accent"
                  onClick={() =>
                    insertContext(
                      'Review ' +
                        d.url +
                        ' at ' +
                        d.headSha +
                        '. Walk me through the changes, highest risk first. Group mechanical changes and identify missing tests.',
                    )
                  }
                >
                  Request walkthrough
                </button>
                <button
                  type="button"
                  className="inline-flex h-7 cursor-pointer items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                  disabled={busy === 'work'}
                  title="Check out the PR head in a new worktree and start a Work thread on it"
                  onClick={workOn}
                >
                  {busy === 'work' ? 'Starting…' : 'Work on PR'}
                </button>
              </div>
            </div>

            {/* Reviewers */}
            <div className="flex items-center gap-1.5 rounded-lg border border-border/80 bg-surface/40 p-2">
              <span className="shrink-0 text-muted-foreground">
                Reviewers{d.reviewers.length ? ': ' + d.reviewers.join(', ') : ''}
              </span>
              <input
                className="desk-input min-w-0 flex-1"
                aria-label="Request reviewers"
                placeholder="GitHub logins, comma separated"
                value={reviewers}
                onChange={(e) => setReviewers(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && reviewers.trim()) requestReviewers();
                }}
              />
              <button
                type="button"
                className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-40"
                disabled={!reviewers.trim() || busy === 'reviewers'}
                onClick={requestReviewers}
              >
                Request
              </button>
            </div>

            {/* Description */}
            <details className="group rounded-lg border border-border/80 bg-surface/30">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-foreground hover:bg-accent/40">
                <ChevronRight size={12} className="text-muted-foreground transition-transform group-open:rotate-90" />
                <span>Description</span>
              </summary>
              <div className="border-t border-border/60 px-3 py-2.5">
                {d.body ? <Markdown text={d.body} /> : <p className="text-muted-foreground">No description provided.</p>}
              </div>
            </details>

            {/* Checks */}
            <details open className="group rounded-lg border border-border/80 bg-surface/30">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-foreground hover:bg-accent/40">
                <ChevronRight size={12} className="text-muted-foreground transition-transform group-open:rotate-90" />
                <span>Checks</span>
                <span className="rounded-full bg-muted px-1.5 py-px text-[10px] tabular-nums text-muted-foreground">
                  {bundle.checks.length}
                </span>
              </summary>
              <div className="divide-y divide-border/50 border-t border-border/60">
                {bundle.checks.length === 0 && (
                  <p className="px-3 py-2 text-muted-foreground">No CI checks reported.</p>
                )}
                {bundle.checks.map((c, i) => {
                  const id = c.id;
                  return (
                    <div key={i} className="flex items-center gap-2 px-3 py-1.5">
                      {checkIcon(c.status, c.conclusion)}
                      <button
                        type="button"
                        className="min-w-0 flex-1 cursor-pointer truncate text-left text-foreground/90 hover:underline"
                        onClick={() =>
                          insertContext(d.url + ' · ' + c.name + ' · ' + (c.conclusion ?? c.status) + ' ' + (c.url ?? ''))
                        }
                      >
                        {c.name}
                      </button>
                      {id !== undefined && c.app === 'github-actions' && c.status === 'completed' && (
                        <button
                          type="button"
                          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded border border-border bg-background px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                          disabled={busy === 'logs' + id}
                          title="Add the end of this job's log to the draft"
                          onClick={() =>
                            void act('logs' + id, async () => {
                              const r = await window.conductor.github.checkLogs({ workspaceId: d.workspaceId, checkRunId: id });
                              insertContext(
                                'CI log for ' +
                                  r.name +
                                  (r.url ? ' (' + r.url + ')' : '') +
                                  (r.truncated ? ', last ' + r.lines + ' lines' : '') +
                                  ':\n```\n' +
                                  r.log +
                                  '\n```\n',
                              );
                            })
                          }
                        >
                          Logs
                        </button>
                      )}
                      {id !== undefined && c.status === 'completed' && (
                        <button
                          type="button"
                          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded border border-border bg-background px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                          disabled={busy === 'rerun' + id}
                          title="Re-run this check"
                          onClick={() =>
                            void act('rerun' + id, async () => {
                              await window.conductor.github.rerunCheck({ workspaceId: d.workspaceId, checkRunId: id });
                              useUiStore.getState().setNotice('Re-run requested for ' + c.name + '.');
                              refresh((n) => n + 1);
                            })
                          }
                        >
                          Re-run
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </details>

            {/* Discussion */}
            <details className="group rounded-lg border border-border/80 bg-surface/30">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-foreground hover:bg-accent/40">
                <ChevronRight size={12} className="text-muted-foreground transition-transform group-open:rotate-90" />
                <MessageSquare size={12} className="text-muted-foreground" />
                <span>Discussion</span>
                <span className="rounded-full bg-muted px-1.5 py-px text-[10px] tabular-nums text-muted-foreground">
                  {bundle.comments.length}
                </span>
              </summary>
              <div className="divide-y divide-border/60 border-t border-border/60">
                {bundle.comments.length === 0 && (
                  <p className="px-3 py-2 text-muted-foreground">No comments yet.</p>
                )}
                {bundle.comments.map((c) => (
                  <div key={c.id} className="space-y-1.5 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="font-medium text-foreground">{c.author}</strong>
                      <button
                        type="button"
                        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        onClick={() => insertContext(c.url + '\n' + c.body)}
                      >
                        <TextQuote size={11} />
                        Quote
                      </button>
                    </div>
                    <Markdown text={c.body} />
                  </div>
                ))}
              </div>
            </details>

            {/* Changed files */}
            <div className="space-y-2">
              {bundle.files.map((f) => {
                const key = d.url + '#' + f.filename;
                const isViewed = viewed[key] === d.headSha;
                let number = 0,
                  old = 0;
                return (
                  <details key={key} className="group overflow-hidden rounded-lg border border-border/80 bg-surface/20">
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-accent/40">
                      <ChevronRight size={12} className="shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                      <FileCode2 size={12.5} className="shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium text-foreground" title={f.filename}>
                        {f.filename}
                      </span>
                      {isViewed && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-px text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                          <Check size={10} />
                          Viewed
                        </span>
                      )}
                      <span className="shrink-0 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">+{f.additions}</span>
                      <span className="shrink-0 font-mono text-[11px] text-red-600 dark:text-red-400">−{f.deletions}</span>
                    </summary>
                    <div className="border-t border-border/60">
                      <label className="flex cursor-pointer items-center gap-1.5 border-b border-border/50 bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground hover:text-foreground">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          checked={isViewed}
                          onChange={(e) => {
                            const next = { ...viewed, [key]: e.target.checked ? d.headSha : '' };
                            mark(next);
                            saveLocal('conductor.pr.viewed', next);
                          }}
                        />
                        Mark file as viewed
                      </label>
                      <div className="overflow-x-auto font-mono text-[11px] leading-[1.55]">
                        {f.patch?.split('\n').map((line, index) => {
                          const hunk = line.startsWith('@@'),
                            marker = line.startsWith('\\');
                          if (hunk) {
                            const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
                            old = Number(m?.[1] ?? 1) - 1;
                            number = Number(m?.[2] ?? 1) - 1;
                          } else if (line.startsWith('-')) old++;
                          else if (line.startsWith('+')) number++;
                          else if (!marker) {
                            old++;
                            number++;
                          }
                          const side = line.startsWith('-') ? ('LEFT' as const) : ('RIGHT' as const);
                          const location = side === 'LEFT' ? old : number;
                          const target: ReviewTarget | undefined =
                            hunk || marker
                              ? undefined
                              : { workspaceId: d.workspaceId, number: d.number, path: f.filename, line: location, side };
                          return (
                            <button
                              type="button"
                              key={index}
                              className={cn(
                                'block w-full cursor-pointer px-3 text-left whitespace-pre-wrap break-all transition-colors hover:bg-primary/15',
                                hunk
                                  ? 'bg-muted/40 py-0.5 text-[10.5px] text-muted-foreground'
                                  : line.startsWith('+')
                                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                    : line.startsWith('-')
                                      ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                                      : '',
                              )}
                              onClick={() => review(d.url + ' ' + f.filename + ':' + location + '\n' + line, target)}
                            >
                              {line}
                            </button>
                          );
                        }) ?? <p className="px-3 py-2 text-muted-foreground">Patch unavailable</p>}
                      </div>
                    </div>
                  </details>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
