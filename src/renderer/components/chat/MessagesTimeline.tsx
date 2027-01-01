import {ScreenshotGallery} from './ScreenshotGallery';
import {imageRuns,workImages} from '../../lib/screenshots';
import {usePreferences} from '../../stores/preferences';
import { Suspense, lazy, memo, useState, type ReactNode } from 'react';
import { useSecondTick } from '../../hooks/useSecondTick';
import { GitBranch } from 'lucide-react';
import { isDelegationActive } from '@shared/delegation';
import { formatWorkLabel, type TimelineItem, type WorkEntry } from '../../lib/timeline';
import { quizFallback } from '../../lib/quiz';
import { formatDuration } from '../../lib/time';
import { useDelegationById } from '../../lib/delegation-context';
import { cn } from '../../lib/cn';

// The markdown engine is the heaviest renderer dependency and no first
// paint needs it: replies stream in as plain text, then swap to rendered
// markdown when the chunk arrives (and it is cached for the session).
const loadMarkdown = (): Promise<typeof import('./Markdown')> => import('./Markdown');
const Markdown = lazy(() => loadMarkdown().then((m) => ({ default: m.Markdown })));
// Prefetch when the main thread is idle so cold startup never competes with
// parsing the markdown + math chunks, while replies still render immediately.
if (typeof window !== 'undefined') {
  const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1500));
  idle(() => { void loadMarkdown(); });
}

const MarkdownText = memo(function MarkdownText({ text, live = false }: { text: string; live?: boolean }): React.JSX.Element {
  // Streamed replies type out smoothly instead of jumping per snapshot.
  const shown = useSmoothText(text, live);
  return (
    <Suspense fallback={<p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{shown}</p>}>
      <Markdown text={shown} live={live} />
    </Suspense>
  );
});
import { WorkIcon } from './WorkIcon';
import {
  AlertCircleIcon, CheckIcon, ChevronRightIcon, ListChecksIcon, SparklesIcon, Spinner, TerminalIcon, XIcon,
} from '../ui/icons';
import { AttachmentTray } from '../attachments';
import { HandoffDivider, SubagentIcon } from './AgentMark';
import { SubagentStatusIcon, roleBadgeClass, shortModelName, subagentStatusMeta } from './SubagentBadge';
import { MessageActions } from './MessageActions';
import { UserText } from './UserText';
import { useSmoothText } from '../../hooks/useSmoothText';

// Renders the chat timeline built by lib/timeline: right-aligned user bubble,
// collapsible "work log" groups, assistant prose, errors, and diagnostics.

const UserMessage = memo(function UserMessage({ item, onEdit, editor }: { item: Extract<TimelineItem, { kind: 'user' }>; onEdit?: (() => void) | undefined; editor?: ReactNode }): React.JSX.Element {
  if (editor !== undefined && editor !== null) return <div className="flex flex-col items-end">{editor}</div>;
  const checks = item.criteria.filter((criterion) => criterion !== 'response: nonempty');
  return (
    <div className="group/msg flex flex-col items-end gap-1 [@media(max-height:700px)]:gap-0">
      <div className="relative max-w-[80%] min-w-0 rounded-2xl bg-message px-4 py-2.5 text-message-foreground">
        {item.attachments.length > 0 ? (
          <div className="mb-2">
            <AttachmentTray attachments={item.attachments} />
          </div>
        ) : null}
        <UserText text={item.text} />
        {checks.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1" aria-label="Acceptance criteria">
            {checks.map((criterion, index) => (
              <li key={`${index}:${criterion}`} className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background/60 px-2 py-0.5 text-3xs text-muted-foreground">
                <ListChecksIcon size={10} />
                <span className="truncate">{criterion}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <MessageActions text={item.text} at={item.at} align="end" onEdit={onEdit} />
    </div>
  );
});

const WorkRow = memo(function WorkRow({ entry }: { entry: WorkEntry }): React.JSX.Element {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const isThinking = entry.icon === 'thinking';
  const isRunning = entry.tone === 'running';
  const expandable = entry.detail !== undefined && entry.detail !== '' && (!isThinking || entry.detail.trim() !== entry.label.trim());
  // Rows stay still while the agent works: no auto-expanding output, no
  // spinners. Running tool calls use a soft shimmer on the action verb.
  const open = manualOpen ?? false;
  const { verb, subject } = formatWorkLabel(entry);
  const content = (
    <>
      <WorkIcon icon={entry.icon} size={15} className={cn('mt-[2px] shrink-0 text-muted-foreground/80', isRunning && 'animate-pulse')} />
      {entry.source !== undefined ? <span className="mt-0.5 shrink-0 rounded-full bg-accent px-1.5 py-px text-3xs font-medium text-foreground/80">{entry.source}</span> : null}
      {isThinking ? (
        <span className={cn('min-w-0 flex-1 break-words whitespace-pre-wrap text-[13px] leading-[1.45] text-muted-foreground', isRunning && 'cc-shimmer')}>
          {subject}
        </span>
      ) : (
        <span className={cn('min-w-0 flex-1 truncate text-left text-[13px] leading-[1.45]', entry.tone === 'error' ? 'text-destructive-foreground' : 'text-muted-foreground')}>
          {verb !== undefined ? (
            <>
              <span className={cn(isRunning ? 'cc-shimmer' : 'text-muted-foreground')}>{verb}</span>{' '}
              <span className={cn('font-semibold', entry.tone === 'error' ? 'text-destructive-foreground' : 'text-foreground')}>{subject}</span>
            </>
          ) : (
            <span className={cn(isRunning ? 'cc-shimmer font-medium' : entry.tone === 'error' ? 'text-destructive-foreground' : 'text-foreground/85')}>{subject}</span>
          )}
        </span>
      )}
      {entry.tone === 'error' ? <XIcon size={12} className="mt-1 shrink-0 text-destructive" /> : null}
      {expandable ? (
        <ChevronRightIcon
          size={12}
          className={cn(
            'mt-1 shrink-0 text-muted-foreground/60 transition-all',
            open ? 'rotate-90 opacity-100' : 'opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100',
          )}
        />
      ) : null}
    </>
  );
  return (
    <li>
      {expandable ? (
        <button
          type="button"
          onClick={() => { setManualOpen(!open); }}
          aria-expanded={open}
          className="group/row flex w-full cursor-pointer items-start gap-2.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-accent/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {content}
        </button>
      ) : (
        <div className="flex items-start gap-2.5 px-1.5 py-1">{content}</div>
      )}
      {open && expandable ? (
        <pre className="mx-1.5 mt-1 mb-2 max-h-72 overflow-auto rounded-lg border border-border bg-code px-3 py-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">{entry.detail}</pre>
      ) : null}
    </li>
  );
});

const WorkGroup = memo(function WorkGroup({ item, live }: { item: Extract<TimelineItem, { kind: 'work' }>; live: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const entries = item.entries;
  const commands = entries.filter((e) => e.icon === 'terminal').length;
  const files = entries.filter((e) => e.icon === 'file').length;
  const tools = entries.filter((e) => e.icon === 'tool' || e.icon === 'search' || e.icon === 'read').length;
  const summaryParts = [
    commands > 0 ? `${commands} command${commands === 1 ? '' : 's'}` : null,
    files > 0 ? `${files} file change${files === 1 ? '' : 's'}` : null,
    tools > 0 ? `${tools} tool call${tools === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  const last = [...entries].reverse().find((e) => e.notice !== true) ?? entries[entries.length - 1]!;
  // Short groups and the live group stay expanded.
  const hasImages=entries.some(e=>e.screenshots?.length||e.imagePath);
  const expanded = open || (!hasImages&&(live || entries.length <= 3));
  const reads=entries.filter(e=>e.icon==='read').length;
  const count=(n:number,label:string)=>n+' '+label+(n===1?'':'s');
  const summary=[commands?'Ran '+count(commands,'command'):'',reads?'Read '+count(reads,'file'):'',files?'Changed '+count(files,'file'):'',tools>reads?'Used '+count(tools-reads,'tool'):''].filter(Boolean);
  const description=summary.map((s,i)=>i?s.toLowerCase():s).join(' and ');
  // Work heading: "Worked for 4m 6s ›" over a hairline; the steps open beneath it.
  const started = Date.parse(entries[0]!.at);
  const ended = Date.parse(entries[entries.length - 1]!.at);
  const seconds = Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, Math.round((ended - started) / 1000)) : 0;
  const took = seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m` : seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
  return (
    <div className="flex flex-col">
      {hasImages?<button type="button" aria-expanded={expanded} onClick={()=>setOpen(!open)}
        className="flex min-w-0 cursor-pointer items-center gap-2 py-1 text-left text-sm text-muted-foreground hover:text-foreground">
        <WorkIcon icon="tool" size={14}/><span className="truncate">{description||'Show activity'}</span>
        <ChevronRightIcon size={13} className={cn('transition-transform',expanded&&'rotate-90')}/>
      </button>:entries.length > 3 && !live ? (
        <button type="button" onClick={() => { setOpen((v) => !v); }} aria-expanded={expanded}
          title={`${entries.length} steps${summaryParts.length > 0 ? ` — ${summaryParts.join(', ')}` : ''}`}
          className="flex h-8 w-full cursor-pointer items-center gap-1 border-b border-border text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <span className="shrink-0 whitespace-nowrap">Worked for {took}</span>
          <ChevronRightIcon size={14} className={cn('shrink-0 transition-transform', expanded && 'rotate-90')} />
          {!expanded ? <span className="ms-auto min-w-0 truncate ps-4 text-xs text-muted-foreground/70">{entries.length} steps · {last.label}</span> : null}
        </button>
      ) : null}
      {expanded ? <ul className="flex flex-col gap-1 py-0.5">{entries.map((entry) => <WorkRow key={entry.id} entry={entry} />)}</ul> : null}
    </div>
  );
});

const Diagnostics = memo(function Diagnostics({ text }: { text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const lines = text.split('\n').length;
  return (
    <div className="bg-transparent">
      <button type="button" onClick={() => { setOpen((v) => !v); }} aria-expanded={open} className="flex h-8 w-full cursor-pointer items-center gap-2 px-2.5 text-left text-xs text-muted-foreground hover:text-foreground">
        <ChevronRightIcon size={12} className={cn('transition-transform', open && 'rotate-90')} />
        <TerminalIcon size={13} />
        <span>Agent diagnostics (stderr)</span>
        <span className="text-muted-foreground/70">· {lines} line{lines === 1 ? '' : 's'}</span>
      </button>
      {open ? <pre className="mx-2.5 mb-2.5 max-h-80 overflow-auto rounded-lg bg-code px-3 py-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">{text}</pre> : null}
    </div>
  );
});

const DelegationCard = memo(function DelegationCard({ item }: { item: Extract<TimelineItem, { kind: 'delegation' }> }): React.JSX.Element {
  const live = useDelegationById(item.delegationId);
  const active = live !== undefined && isDelegationActive(live.workState);
  const now = useSecondTick(active);

  const title = live?.title ?? item.title;
  const role = live?.role ?? item.role;
  const agentId = live?.agentId ?? item.agentId;
  const agentName = live?.agentName ?? item.agentName ?? agentId ?? 'Subagent';
  const model = live?.model ?? item.model;
  const modelName = shortModelName(model);
  const isolation = live?.isolation ?? item.isolation;
  const statusMeta = live ? subagentStatusMeta(live.workState) : null;
  const attention = live ? live.pendingApprovals + live.pendingQuestions : 0;
  const elapsedMs = live
    ? Math.max(0, (live.completedAt ? Date.parse(live.completedAt) : now) - Date.parse(live.createdAt))
    : 0;

  return (
    <button
      type="button"
      onClick={() => { document.dispatchEvent(new CustomEvent('conductor:subagent', { detail: item.delegationId })); }}
      className="group flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-border/80 bg-card/60 px-3 py-2.5 text-left text-xs transition-all hover:border-ring/50 hover:bg-card"
    >
      <SubagentIcon agentId={agentId} name={agentName} model={model} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{title}</span>
          {statusMeta && live ? (
            <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium', statusMeta.pillClass)}>
              <SubagentStatusIcon state={live.workState} />
              {statusMeta.label}
            </span>
          ) : null}
          {attention > 0 ? (
            <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 tabular-nums dark:text-amber-300">
              {attention}
            </span>
          ) : null}
          {elapsedMs > 0 ? (
            <span className="shrink-0 text-[11px] text-muted-foreground/80 tabular-nums">
              {formatDuration(elapsedMs)}
            </span>
          ) : null}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground/75">{agentName}{modelName ? ` · ${modelName}` : ''}</span>
          <span className={cn('rounded px-1.5 py-px text-[10px] font-medium capitalize', roleBadgeClass(role))}>{role}</span>
          {isolation === 'worktree' ? (
            <span className="inline-flex items-center gap-0.5 rounded bg-muted/80 px-1.5 py-px text-[10px] text-muted-foreground">
              <GitBranch size={9} />
              worktree
            </span>
          ) : null}
        </span>
      </span>
      <ChevronRightIcon size={14} className="shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
    </button>
  );
});

const AgentTasksCard = memo(function AgentTasksCard({ item }: { item: Extract<TimelineItem, { kind: 'tasks' }> }): React.JSX.Element {
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const total = item.tasks.length;
  const done = item.tasks.filter((t) => t.status === 'completed').length;
  const failed = item.tasks.filter((t) => t.status === 'failed').length;
  const active = item.tasks.find((t) => t.status === 'in_progress');
  const allDone = total > 0 && item.tasks.every((t) => t.status === 'completed' || t.status === 'skipped');
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  // Stay expanded while tasks are being worked through (or for compact lists);
  // allow collapsing at any time.
  const open = manualOpen ?? (!allDone || total <= 6);

  return (
    <section
      aria-label="Agent tasks"
      className="overflow-hidden rounded-xl border border-border/80 bg-card/60 text-xs"
    >
      <button
        type="button"
        onClick={() => { setManualOpen(!open); }}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <ListChecksIcon
          size={14}
          className={cn(
            'shrink-0',
            failed > 0 ? 'text-destructive' : allDone ? 'text-success' : 'text-primary',
          )}
        />
        <span className="shrink-0 text-[13px] font-medium text-foreground">Tasks</span>
        {item.source !== undefined ? (
          <span className="shrink-0 rounded-full bg-accent px-1.5 py-px text-3xs font-medium text-foreground/80">
            {item.source}
          </span>
        ) : null}
        {!open && active !== undefined ? (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {active.title}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {done}/{total} done
        </span>
        <span
          className="hidden h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-muted sm:block"
          role="progressbar"
          aria-valuenow={done}
          aria-valuemin={0}
          aria-valuemax={total}
        >
          <span
            className={cn(
              'block h-full rounded-full transition-all duration-300',
              failed > 0 ? 'bg-destructive' : allDone ? 'bg-success' : 'bg-primary',
            )}
            style={{ width: `${pct}%` }}
          />
        </span>
        <ChevronRightIcon
          size={13}
          className={cn('shrink-0 text-muted-foreground/60 transition-transform', open && 'rotate-90')}
        />
      </button>
      {open ? (
        <ul className="flex flex-col gap-1.5 border-t border-border/60 px-3 py-2.5">
          {item.tasks.map((task, index) => (
            <li key={task.id ?? `${index}:${task.title}`} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                {task.status === 'completed' ? (
                  <span className="flex size-3.5 items-center justify-center rounded-full bg-success/15 text-success">
                    <CheckIcon size={10} />
                  </span>
                ) : task.status === 'in_progress' ? (
                  <Spinner size={12} className="text-info" />
                ) : task.status === 'failed' ? (
                  <span className="flex size-3.5 items-center justify-center rounded-full bg-destructive/15 text-destructive">
                    <XIcon size={10} />
                  </span>
                ) : task.status === 'skipped' ? (
                  <span className="text-[11px] leading-none text-muted-foreground/60">–</span>
                ) : (
                  <span className="size-3 rounded-full border border-muted-foreground/45" />
                )}
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 text-[13px] leading-[1.4] break-words',
                  task.status === 'completed' && 'text-muted-foreground line-through decoration-muted-foreground/40',
                  task.status === 'in_progress' && 'font-medium text-foreground',
                  task.status === 'failed' && 'text-destructive-foreground',
                  task.status === 'skipped' && 'text-muted-foreground/70 line-through',
                  task.status === 'pending' && 'text-foreground/80',
                )}
              >
                {task.title}
              </span>
              {task.status === 'in_progress' ? (
                <span className="mt-0.5 shrink-0 rounded-full bg-info/12 px-1.5 py-px text-3xs font-medium text-info">
                  In progress
                </span>
              ) : task.status === 'failed' ? (
                <span className="mt-0.5 shrink-0 rounded-full bg-destructive/12 px-1.5 py-px text-3xs font-medium text-destructive">
                  Failed
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
});

export const MessagesTimeline = memo(function MessagesTimeline({ items, live, taskId, onEdit, editor, requestText }: {
  items: TimelineItem[]; live: boolean; taskId?: string | undefined;
  /** Completed chat turns can add answer controls to a plain-text quiz. */
  requestText?: string | undefined;
  /** Edit the user's prompt (Work threads, while idle). */ onEdit?: (() => void) | undefined;
  /** Shown in place of the user's prompt while it is being edited. */ editor?: ReactNode }): React.JSX.Element {
  const activity = usePreferences((s) => s.activity);
  const stream = usePreferences((s) => s.stream);
  const announcements = usePreferences((s) => s.announcements);
  const final=items.findLast(item=>item.kind==='assistant');
  const quiz = !live && requestText && final ? quizFallback(requestText, final.text) : null;
  const galleries=new Map(items.flatMap(item=>item.kind==='work'?[[item.id,workImages(item.entries)] as const]:[]));
  items=items.flatMap((item):TimelineItem[]=>{
    if(item.kind==='assistant'&&live&&!stream)return [];
    if(activity==='zen'&&!['user','error'].includes(item.kind)&&(live||item!==final))return [];
    if(item.kind==='work'){
      const gallery=galleries.get(item.id)?.length;
      if(activity==='hidden')return gallery?[{...item,entries:[]}]:[];
      if(activity==='failures'&&!live){
        const entries=item.entries.filter(e=>e.tone==='error');
        return entries.length||gallery?[{...item,entries}]:[];
      }
    }
    return [item];
  });
  const lastWorkIndex = items.findLastIndex((item) => item.kind === 'work');
  return (
    <ol className="flex flex-col gap-5" aria-live={announcements?"polite":"off"} aria-relevant="additions text" aria-label="Conversation">
      {items.map((item, index) => (
        <li key={item.id} className={item.kind === 'user' && index < items.length - 1 ? '[@media(max-height:700px)]:-mb-4' : undefined}>
          {item.kind === 'user' ? (item.id.startsWith('steer:')
            ? <UserMessage item={item} />
            : <UserMessage item={item} onEdit={onEdit} editor={editor} />) : null}
          {item.kind === 'work' ? <div className="flex flex-col gap-2 px-1">
            {item.entries.length>0&&<WorkGroup item={item} live={live && index === lastWorkIndex} />}
            <ScreenshotGallery shots={galleries.get(item.id)??[]} taskId={taskId}/>
          </div> : null}
          {item.kind === 'handoff' ? (
            <HandoffDivider
              toAgentId={item.toAgentId}
              toAgent={item.toAgent}
              {...(item.fromAgent !== undefined ? { fromAgent: item.fromAgent } : {})}
              {...(item.fromModel !== undefined ? { fromModel: item.fromModel } : {})}
              {...(item.toModel !== undefined ? { toModel: item.toModel } : {})}
              {...(item.reason !== undefined ? { reason: item.reason } : {})}
            />
          ) : null}
          {item.kind === 'notice' ? (
            <div role="status" className="flex items-start gap-2 bg-transparent px-1 py-2 text-xs text-muted-foreground">
              <SparklesIcon size={13} className="mt-0.5 shrink-0" />
              <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{item.text}</p>
            </div>
          ) : null}
          {item.kind === 'assistant' ? (
            <div className="flex flex-col gap-3 px-1">
              {imageRuns(item.text).map((part,n)=>typeof part==='string'?<MarkdownText key={n} text={part} live={live && index === items.length - 1} />:<ScreenshotGallery key={n} shots={part} taskId={taskId}/>)}
              {item === final && quiz !== null ? (
                <Suspense fallback={null}><Markdown text={'```a2ui\n' + quiz + '\n```'} /></Suspense>
              ) : null}
            </div>
          ) : null}
          {item.kind === 'error' && item.stale === true ? (
            <div className="flex items-start gap-2 rounded-xl border border-border px-3 py-2 text-xs text-muted-foreground">
              <AlertCircleIcon size={13} className="mt-0.5 shrink-0" />
              <p className="min-w-0 flex-1 break-words whitespace-pre-wrap"><span className="font-medium">Earlier attempt:</span> {item.text}</p>
            </div>
          ) : item.kind === 'error' ? (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/6 px-3 py-2 text-[13px] text-destructive-foreground">
              <AlertCircleIcon size={15} className="mt-0.5 shrink-0" />
              <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{item.text}</p>
            </div>
          ) : null}
          {item.kind === 'diagnostics' ? <Diagnostics text={item.text} /> : null}
          {item.kind === 'delegation' ? <DelegationCard item={item} /> : null}
          {item.kind === 'tasks' ? <AgentTasksCard item={item} /> : null}
        </li>
      ))}
    </ol>
  );
});
