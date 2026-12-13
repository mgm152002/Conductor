import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, MessagesSquare, Send, Square, TextQuote } from 'lucide-react';
import type { Task } from '@shared/domain';
import { useThreadNavigation } from '../../hooks/useThreadNavigation';
import { useTaskDetails } from '../../hooks/useTaskDetails';
import { useAgents } from '../../hooks/useAgents';
import { useTaskStore } from '../../stores';
import { isWorkingState, threadStatus, threadTitle } from '../../lib/thread-status';
import { groupThreads, threadKey, threadTasks } from '../../lib/threads';
import { buildTimeline } from '../../lib/timeline';
import { cn } from '../../lib/cn';
import { MessagesTimeline } from '../chat/MessagesTimeline';
import { ChatMarkers, type ChatMarkerItem } from '../chat/ChatMarkers';
import { ScrollToBottomButton } from '../chat/ScrollToBottomButton';
import { useAutoScroll } from '../../hooks/useAutoScroll';
import { WorkingIndicator } from '../chat/WorkingIndicator';
import { PendingApprovalPanel } from '../chat/PendingApprovalPanel';
import { PendingQuestionPanel } from '../chat/PendingQuestionPanel';
import { DeskAlert, DeskEmptyState, errorText, insertContext } from './controls';
import { MenuSelect } from '../ui/MenuSelect';
import { ProviderAvatar, agentBrand } from '../ui/BrandMarks';

function SideTurn({ task, live }: { task: Task; live: boolean }): React.JSX.Element {
  const { details } = useTaskDetails(task);
  const items = useMemo(() => buildTimeline(task, details), [task, details]);
  return <MessagesTimeline items={items} live={live} taskId={task.id} />;
}

export function SideThread({ parent, draft }: { parent: Task; draft: { text: string } | null }): React.JSX.Element {
  const tasks = useTaskStore((s) => s.tasks);
  const parentKey = threadKey(parent);
  const threads = useMemo(
    () => groupThreads(Object.values(tasks)).filter((t) => t.key !== parentKey),
    [tasks, parentKey],
  );
  const [key, select] = useState('');
  const side = threads.find((t) => t.key === key);
  const [text, setText] = useState('');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const agents = useAgents();
  const availableAgents = useMemo(() => agents.filter((a) => a.available), [agents]);
  const [agentId, setAgentId] = useState(() => localStorage.getItem('conductor.side.agent') ?? '');
  const autoScroll = useAutoScroll({ resetKey: side?.key ?? '' });
  const scrollRef = autoScroll.ref;
  const { openThread } = useThreadNavigation();

  useEffect(() => {
    select((current) => (current === parentKey ? '' : current));
    fail('');
  }, [parentKey]);

  useEffect(() => {
    if (draft) {
      select('');
      setText(draft.text);
      const id = requestAnimationFrame(() => { inputRef.current?.focus(); });
      return () => cancelAnimationFrame(id);
    }
    return undefined;
  }, [draft]);

  const sideTurns = useMemo(() => (side ? threadTasks(tasks, side.key) : []), [tasks, side]);
  const sideMarkers = useMemo<ChatMarkerItem[]>(
    () => sideTurns.map((turn) => ({
      id: turn.id,
      label: turn.objective,
      at: turn.createdAt,
      live: isWorkingState(turn.state),
    })),
    [sideTurns],
  );
  const latestTurn = side ? (sideTurns[sideTurns.length - 1] ?? side.latest) : null;
  const working = latestTurn !== null && isWorkingState(latestTurn.state);
  const status = latestTurn ? threadStatus(latestTurn, false) : null;

  async function send(): Promise<void> {
    if (!text.trim() || busy || working) return;
    setBusy(true);
    fail('');
    try {
      const chosen = availableAgents.some((a) => a.id === agentId) ? agentId : undefined;
      const task = await window.conductor.task.create({
        objective: text.trim(),
        workspaceId: side?.latest.workspaceId ?? parent.workspaceId,
        ...(chosen ? { agentId: chosen } : {}),
        ...(side
          ? { parentTaskId: side.latest.id }
          : { forkFromTaskId: parent.id, shareParentCheckout: true }),
      });
      useTaskStore.getState().upsert(task);
      select(threadKey(task));
      setText('');
    } catch (e) {
      fail(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function stop(): Promise<void> {
    if (!latestTurn || !working || stopping) return;
    setStopping(true);
    fail('');
    try {
      await window.conductor.task.cancel(latestTurn.id);
    } catch (e) {
      fail(errorText(e));
    } finally {
      setStopping(false);
    }
  }

  function quoteToMain(): void {
    if (!side) return;
    const selected = window.getSelection()?.toString().trim();
    const fallback = scrollRef.current?.innerText?.trim() || latestTurn?.objective || '';
    const snippet = (selected || fallback).slice(-4000);
    if (!snippet) return;
    insertContext({
      kind: 'thread',
      label: `From ${threadTitle(side.root)}`,
      payload: `From ${threadTitle(side.root)}:\n${snippet}`,
      source: { thread: side.root.id },
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      <div className="desk-bar">
        <MenuSelect
          label="Adjacent conversation"
          variant="box"
          searchable={threads.length > 6}
          className="h-7 min-w-0 flex-1"
          value={side?.key ?? ''}
          onChange={(next) => {
            select(next);
            fail('');
          }}
          options={[
            { value: '', label: 'New side thread' },
            ...threads.map((t) => ({ value: t.key, label: threadTitle(t.root) })),
          ]}
        />
        {side ? (
          <button
            type="button"
            className="desk-btn-outline"
            onClick={() => { void openThread(side.latest); }}
            title="Open as full thread"
          >
            <ExternalLink size={11.5} />
            Open
          </button>
        ) : null}
      </div>

      {side && status ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border/70 bg-muted/20 px-3 py-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
            <span className={cn('h-1.5 w-1.5 rounded-full', status.dotClass, status.pulse && 'animate-pulse')} />
            <span className={status.colorClass}>{status.label}</span>
          </span>
          <span className="text-[11px] text-muted-foreground/70">
            · {sideTurns.length} {sideTurns.length === 1 ? 'turn' : 'turns'}
          </span>
          <span className="flex-1" />
          <button
            type="button"
            onMouseDown={(e) => { e.preventDefault(); }}
            onClick={quoteToMain}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title="Insert selected text or latest reply into the main thread draft"
          >
            <TextQuote size={12} />
            Quote to main
          </button>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} onScroll={autoScroll.onScroll} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {side ? (
            <div className="space-y-5">
              {sideTurns.map((turn, idx) => (
                <div key={turn.id} data-chat-marker={turn.id}>
                  <SideTurn
                    task={turn}
                    live={idx === sideTurns.length - 1 && isWorkingState(turn.state)}
                  />
                </div>
              ))}
              {working ? <WorkingIndicator label={status?.label ?? 'Working'} since={latestTurn?.createdAt} /> : null}
            </div>
          ) : (
            <DeskEmptyState
              icon={MessagesSquare}
              title="Side thread"
              description="Ask a follow-up or explore a tangent in a separate thread using the current conversation as context."
            />
          )}
        </div>
        {side ? <ChatMarkers scrollerRef={scrollRef} items={sideMarkers} compact /> : null}
        {side ? (
          <ScrollToBottomButton
            visible={autoScroll.showJump}
            onClick={() => { autoScroll.scrollToBottom(); }}
            streaming={working}
            compact
          />
        ) : null}
      </div>

      {latestTurn ? (
        <div className="shrink-0 space-y-2 border-t border-border/60 px-2.5 py-1.5 empty:hidden">
          <PendingApprovalPanel task={latestTurn} />
          <PendingQuestionPanel scopeId={latestTurn.id} />
        </div>
      ) : null}

      {error ? <DeskAlert message={error} onDismiss={() => { fail(''); }} /> : null}

      <form
        className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-surface/50 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="flex items-center gap-1.5">
          <input
            ref={inputRef}
            type="text"
            placeholder={side ? 'Follow up in side thread…' : 'Ask in side thread…'}
            className="desk-input min-w-0 flex-1"
            value={text}
            onChange={(e) => { setText(e.target.value); }}
            disabled={busy}
          />
          {working ? (
            <button
              type="button"
              onClick={() => { void stop(); }}
              disabled={stopping}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/15 disabled:cursor-default disabled:opacity-40"
            >
              <Square size={10} className="fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={busy || !text.trim()}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-40"
            >
              <Send size={11} />
              Send
            </button>
          )}
        </div>
        {availableAgents.length > 0 ? (
          <div className="flex items-center justify-between gap-2">
            <MenuSelect
              label="Side thread agent"
              variant="pill"
              className="max-w-48"
              value={availableAgents.some((a) => a.id === agentId) ? agentId : ''}
              onChange={(next) => {
                setAgentId(next);
                localStorage.setItem('conductor.side.agent', next);
              }}
              options={[
                { value: '', label: 'Same as main thread' },
                ...availableAgents.map((a) => ({
                  value: a.id,
                  label: a.name,
                  mark: <ProviderAvatar brand={agentBrand(a.id)} label={a.name} size={14} />,
                })),
              ]}
            />
          </div>
        ) : null}
      </form>
    </div>
  );
}
