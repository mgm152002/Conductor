import { matchesBinding, usePreferences } from '../stores/preferences';
import {useHostContextStore} from '../stores/host-context-store';
import {useThemeStore} from '../stores/theme-store';
import type { Task } from '@shared/domain';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { NAV_ENTRIES } from '../navigation';
import { useTaskStore, useUiStore, useWorkspaceStore } from '../stores';
import { useSandboxAgentStore } from '../stores/sandbox-agent-store';
import { useChatStore } from '../stores/chat-store';
import { useThreadNavigation } from '../hooks/useThreadNavigation';
import { baseAdapterId } from '@shared/agent-accounts';
import { groupThreads, threadKey } from '../lib/threads';
import { agentLabel } from '../lib/usage-format';
import { ProviderAvatar, agentBrand } from './ui/BrandMarks';
import { threadTitle } from '../lib/thread-status';
import { relativeTime } from '../lib/time';
import { cn } from '../lib/cn';
import {
  BugIcon, DocumentIcon, FolderIcon, FolderPlusIcon, GitBranchIcon, GlobeIcon, MessageIcon, PanelLeftIcon,
  PullRequestIcon, ReturnIcon, SearchIcon, SquarePenIcon, TerminalIcon, HistoryIcon, RotateIcon, LayersIcon, XIcon,
  BrainIcon, GradCapIcon, HomeIcon, ListChecksIcon, PlugIcon, SettingsIcon, ShapesIcon, SparklesIcon, UsageIcon, WorkflowIcon,
} from './ui/icons';
import type { NavEntryId } from '../navigation';
import { SESSION_COMMANDS, SESSION_COMMAND_DESCRIPTIONS, type SessionCommand } from '@shared/conversation';

import { useProjectActions } from './desk/repo-actions';
import { useArchivedProjectIds, usePickerProjects } from '../hooks/useProjectPicker';
import { useT } from '../lib/i18n';

const SESSION_LABELS: Record<SessionCommand, string> = { compact: 'Compact conversation', clear: 'Clear agent session', restart: 'Restart agent' };
const SESSION_ICONS = { compact: LayersIcon, clear: XIcon, restart: RotateIcon };
const TOOLS = [
  ['files', 'Toggle files', DocumentIcon],
  ['git', 'Toggle Git', GitBranchIcon],
  ['terminal', 'Toggle terminal', TerminalIcon],
  ['browser', 'Toggle browser', GlobeIcon],
  ['reviews', 'Toggle reviews', PullRequestIcon],
  ['side', 'Toggle side thread', MessageIcon],
  ['find', 'Find in thread', SearchIcon],
] as const;

function shortcutLabel(binding = ''): string {
  const mac = navigator.platform.startsWith('Mac');
  const modifiers: Record<string, string> = mac
    ? { Mod: '⌘', Meta: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃' }
    : { Mod: 'Ctrl' };
  return binding.split('+').map((key) => modifiers[key] ?? (key.length === 1 ? key.toUpperCase() : key)).join(mac ? '' : '+');
}

/** The same icons the sidebar uses for each destination. */
const NAV_ICONS: Record<NavEntryId, typeof FolderIcon> = {
  home: HomeIcon, projects: FolderIcon, 'active-tasks': ListChecksIcon, learning: GradCapIcon, workflows: WorkflowIcon,
  skills: ShapesIcon, 'connected-apps': PlugIcon, memory: BrainIcon, usage: UsageIcon, settings: SettingsIcon,
};

// ⌘K: one field that reaches everything — any screen, any project thread,
// any chat, and the handful of actions that start something new. Results
// are grouped, the first match is preselected, and it is fully keyboard
// driven (arrows, Enter, Escape).

interface Command {
  id: string;
  group: 'Actions' | 'Go to' | 'Threads' | 'Chats';
  label: string;
  /** Secondary text at the right (project, time, shortcut). */
  hint?: string;
  /** Extra text matched by the filter but not shown. */
  keywords?: string;
  icon: React.ReactNode;
  run: () => void;
}

const GROUP_ORDER: Command['group'][] = ['Actions', 'Go to', 'Threads', 'Chats'];
/** With no query, long lists are trimmed to their most recent entries. */
const IDLE_LIMIT: Partial<Record<Command['group'], number>> = { Threads: 6, Chats: 5 };

function matches(command: Command, terms: string[]): boolean {
  const haystack = `${command.label} ${command.hint ?? ''} ${command.keywords ?? ''} ${command.group}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function PaletteBody({ onClose }: { onClose: () => void }): React.JSX.Element {
  const navigate = useNavigate();
  const { openThread, newThread } = useThreadNavigation();
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  // "New thread in …" offers visible projects, favorites first; archived projects' threads are left out.
  const pickerProjects = usePickerProjects();
  const archivedProjects = useArchivedProjectIds();
  const t = useT();
  const tasks = useTaskStore((s) => s.tasks);
  const chats = useChatStore((s) => s.threads);
  const [query, setQuery] = useState('');
  const local = useHostContextStore((s) => s.active === null);
  const [results, setResults] = useState<{ phrase: string; tasks: Task[]; chats: string[] } | null>(null);
  const phrase = query.trim().replace(/^"|"$/g, '').trim();
  const canSearch = local && phrase.length >= 2 && phrase.length <= 256 && !!window.conductor?.desk?.search;
  const matchesInHistory = canSearch && results?.phrase === phrase ? results : null;
  const searching = canSearch && !matchesInHistory;
  useEffect(() => {
    if (!canSearch) return;
    let alive = true;
    const timer = setTimeout(() => {
      void window.conductor.desk.search(phrase).then(
        (result) => { if (alive) setResults({ ...result, phrase }); },
        () => { if (alive) setResults({ tasks: [], chats: [], phrase }); },
      );
    }, 260);
    return () => { alive = false; clearTimeout(timer); };
  }, [canSearch, phrase]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    const previous = document.activeElement;
    panel.showModal();
    input.current?.focus();
    return () => {
      panel.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const project = useWorkspaceStore((s) => s.activeWorkspaceId);
  const actions = useProjectActions(project ?? '');
  const bindings = usePreferences((s) => s.bindings);
  const commands = useMemo<Command[]>(() => {
    const projectName = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
    const ui = useUiStore.getState();
    const historyTasks = matchesInHistory?.tasks ?? [];
    const foundThreads = new Set(historyTasks.map(threadKey));
    const foundChats = new Set(matchesInHistory?.chats);
    const allTasks = new Map([...historyTasks, ...Object.values(tasks)].map((task) => [task.id, task]));
    const inConversation = !!document.querySelector('[data-area="conversation"]');
    const result: Command[] = [
      ...(local && inConversation ? actions.map((action, i): Command => ({
        id: `run:${i}`, group: 'Actions', label: `Run ${action.name}`,
        hint: shortcutLabel(action.hotkey ?? (i < 9 ? `Mod+Shift+${i + 1}` : '')),
        keywords: action.command, icon: <TerminalIcon size={15} />,
        run: () => document.dispatchEvent(new CustomEvent('conductor:action', { detail: i })),
      })) : []),
      ...(local?[{id:'troubleshoot',group:'Actions' as const,label:'Troubleshoot Conductor',keywords:'diagnostics health logs triage',icon:<BugIcon size={15}/>,run:()=>{
        void window.conductor.desk.health().then(async data=>{
          const id=useWorkspaceStore.getState().activeWorkspaceId;
          if(localStorage.getItem('conductor.drafts.local.new')){ui.setNotice('Stash or send your existing new-thread draft before starting troubleshooting.');return;}
          ui.setComposerSeed({workspaceId:id??'',text:'Help me troubleshoot Conductor. Ask me for the symptoms and reproduction steps first. Use the version and host diagnostics below to narrow down likely causes. Keep the investigation read-only and ask before changing settings or files.\n\n'+Object.entries(data).map(([k,v])=>k+' — '+v).join('\n')});
          await newThread();
        }).catch(e=>ui.setNotice(String(e)));
      }}]:[]),
      { id:'theme',group:'Actions',label:t('palette.toggleTheme'),hint:shortcutLabel(bindings.theme),icon:<SparklesIcon size={15}/>,run:()=>{const s=useThemeStore.getState();s.setScheme(s.appearance==='dark'?'light':'dark');}},
      ...(inConversation ? TOOLS.filter(([key]) => local || key === 'side' || key === 'find').map(([key, label, Icon]): Command => ({
        id: `tool:${key}`, group: 'Actions', label, icon: <Icon size={15} />,
        hint: key === 'side' || key === 'reviews' ? '' : shortcutLabel(bindings[key]),
        run: () => document.dispatchEvent(new CustomEvent('conductor:tool', { detail: key })),
      })) : []),
      ...(inConversation ? SESSION_COMMANDS.map((name): Command => {
        const Icon = SESSION_ICONS[name];
        return {
          id: `session:${name}`, group: 'Actions', label: SESSION_LABELS[name],
          keywords: `/${name} ${SESSION_COMMAND_DESCRIPTIONS[name]}`, icon: <Icon size={15} />,
          run: () => document.dispatchEvent(new CustomEvent('conductor:session', { detail: name })),
        };
      }) : []),
      { id: 'new-thread', group: 'Actions', label: t('nav.newThread'), hint: shortcutLabel(bindings.new), keywords: 'work task start', icon: <SquarePenIcon size={15} />, run: () => { void newThread(); } },
      { id: 'new-chat', group: 'Actions', label: t('nav.newChat'), keywords: 'conversation ask', icon: <MessageIcon size={15} />, run: () => { useChatStore.getState().select(null); navigate('/home'); } },
      { id: 'add-project', group: 'Actions', label: t('nav.addProject'), keywords: 'folder workspace', icon: <FolderPlusIcon size={15} />, run: () => { ui.setAddProjectOpen(true); } },
      { id: 'toggle-panel', group: 'Actions', label: ui.panelCollapsed ? t('nav.showSidebar') : t('nav.hideSidebar'), hint: shortcutLabel(bindings.sidebar), keywords: 'sidebar panel', icon: <PanelLeftIcon size={15} />, run: () => { ui.setPanelCollapsed(!ui.panelCollapsed); } },
      ...pickerProjects.map((workspace): Command => ({
        id: `new-in:${workspace.id}`, group: 'Actions', label: t('palette.newThreadIn', { name: workspace.name }), keywords: `project ${workspace.rootPath}`,
        icon: <FolderIcon size={15} />, run: () => { void newThread(workspace.id); },
      })),
      { id: 'go:work', group: 'Go to', label: t('nav.work'), keywords: 'threads projects', icon: <TerminalIcon size={15} />, run: () => { navigate('/work'); } },
      ...(phrase ? [
        {
          id: 'new-agent-flow', group: 'Actions' as const, label: 'New agent flow', keywords: 'visual canvas automation',
          icon: <WorkflowIcon size={15} />,
          run: () => { useSandboxAgentStore.getState().select({ kind: 'flow', id: 'new' }); navigate('/agents'); },
        },
        {
          id: 'flow-history', group: 'Go to' as const, label: 'Agent flow run history', keywords: 'automation',
          icon: <HistoryIcon size={15} />,
          run: () => { useSandboxAgentStore.getState().select({ kind: 'history', id: 'all' }); navigate('/agents'); },
        },
      ] : []),
      { id: 'go:apps', group: 'Go to', label: t('nav.apps'), keywords: 'mini apps dashboard tracker', icon: <ShapesIcon size={15} />, run: () => { navigate('/apps'); } },
      { id: 'go:agents', group: 'Go to', label: t('nav.agents'), keywords: 'sandbox bots browser flows', icon: <SparklesIcon size={15} />, run: () => { navigate('/agents'); } },
      { id: 'go:home', group: 'Go to', label: t('nav.chat'), keywords: 'home conversations', icon: <MessageIcon size={15} />, run: () => { navigate('/home'); } },
      ...NAV_ENTRIES.filter((entry) => entry.id !== 'home').map((entry): Command => ({
        id: `go:${entry.id}`, group: 'Go to', label: entry.id === 'workflows' ? t('nav.workflows') : entry.id === 'connected-apps' ? t('nav.connections') : entry.id === 'settings' ? t('nav.settings') : entry.label,
        ...(entry.id === 'settings' ? { hint: shortcutLabel(bindings.settings) } : {}),
        keywords: entry.id === 'connected-apps' ? 'connected apps mcp agents cli' : entry.id === 'usage' ? 'cost tokens limits' : '',
        icon: (() => { const Icon = NAV_ICONS[entry.id]; return <Icon size={15} />; })(), run: () => { navigate(entry.path); },
      })),
      ...groupThreads(allTasks.values()).filter((thread) => !archivedProjects.has(thread.root.workspaceId)).map((thread): Command => {
        const agent = thread.tasks.findLast((turn) => turn.lastAdapterId)?.lastAdapterId;
        const name = agent ? agentLabel(baseAdapterId(agent)) : undefined;
        return {
          id: `thread:${thread.key}`, group: 'Threads', label: threadTitle(thread.root),
          keywords: [name, thread.key, thread.root.prUrl, thread.root.prNumber ? '#' + thread.root.prNumber : '',
            ...thread.tasks.map((task) => task.objective), foundThreads.has(thread.key) ? phrase : ''].join(' '),
          hint: [projectName.get(thread.root.workspaceId), relativeTime(thread.latest.updatedAt)].filter(Boolean).join(' · '),
          icon: agent && name ? <span title={name}><ProviderAvatar brand={agentBrand(agent)} label={name} size={15} /></span> : <SparklesIcon size={15} />,
          run: () => { useTaskStore.getState().upsert(thread.latest); void openThread(thread.latest); },
        };
      }),
      ...chats.map((chat): Command => ({
        id: `chat:${chat.id}`, group: 'Chats', keywords: foundChats.has(chat.id) ? phrase : '', label: chat.title, hint: relativeTime(chat.updatedAt),
        icon: <MessageIcon size={15} />, run: () => { useChatStore.getState().select(chat.id); navigate('/home'); },
      })),
    ];
    return result;
  }, [workspaces,pickerProjects,archivedProjects,t,tasks,chats,navigate,newThread,openThread,matchesInHistory,phrase,local,bindings,actions]);

  const groups = useMemo(() => {
    const terms = query.trimStart().startsWith('"') && phrase ? [phrase.toLowerCase()] : phrase.toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = terms.length === 0 ? commands : commands.filter((command) => matches(command, terms));
    return GROUP_ORDER.map((group) => {
      const items = filtered.filter((command) => command.group === group);
      const limit = terms.length === 0 ? IDLE_LIMIT[group] : undefined;
      return { group, items: limit !== undefined ? items.slice(0, limit) : items.slice(0, 30) };
    }).filter((entry) => entry.items.length > 0);
  }, [commands,query,phrase]);
  const flat = useMemo(() => groups.flatMap((entry) => entry.items), [groups]);
  // Results may be inserted ahead of a keyboard selection as history arrives.
  const index = Math.max(0, flat.findIndex((command) => command.id === selectedId));
  const active = flat[index];
  useLayoutEffect(() => {
    if (index === 0 && list.current) list.current.scrollTop = 0;
    else list.current?.querySelector<HTMLElement>('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id, index]);

  const run = (command: Command | undefined): void => {
    if (command === undefined) return;
    onClose();
    command.run();
  };

  return (
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-label="Search and commands"
      className="app-no-drag fixed mx-auto mt-[14dvh] w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-2xl border border-border bg-surface-raised p-0 text-foreground shadow-pop backdrop:bg-black/35 backdrop:backdrop-blur-[2px]"
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape' || (bindings.palette && matchesBinding(bindings.palette, event.nativeEvent))) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="animate-pop-in flex max-h-[min(30rem,70dvh)] flex-col">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4 text-muted-foreground">
          <SearchIcon size={16} className="shrink-0" />
          <input
            ref={input}
            aria-label="Search threads, chats, screens and actions"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setSelectedId(null); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                if (flat.length) setSelectedId(flat[(index + direction + flat.length) % flat.length]!.id);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                run(active);
              }
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-results"
            aria-activedescendant={active !== undefined ? `command-${active.id}` : undefined}
            placeholder="Search threads, chats, screens and actions"
            className="min-w-0 flex-1 bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-foreground/70"
          />
          <button type="button" aria-label="Close search" onClick={onClose} className="shrink-0 cursor-pointer rounded border border-border px-1.5 py-0.5 text-2xs hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">Esc</button>
        </div>
        <div ref={list} id="command-palette-results" role="listbox" aria-label="Results" aria-busy={searching} tabIndex={-1} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-1.5">
          {flat.length === 0 ? (
            <p role="status" className="px-3 py-8 text-center text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
              {searching ? 'Searching history…' : `Nothing matches “${query}”.`}
            </p>
          ) : groups.map((entry) => (
            <div key={entry.group} role="group" aria-label={entry.group} className="pb-1">
              <p aria-hidden="true" className="px-2.5 pt-2 pb-1 text-2xs font-semibold text-muted-foreground">{entry.group}</p>
              {entry.items.map((command) => {
                const selected = command.id === active?.id;
                return (
                  <div
                    key={command.id}
                    id={`command-${command.id}`}
                    role="option"
                    aria-selected={selected}
                    data-selected={selected}
                    onMouseMove={() => { if (!selected) setSelectedId(command.id); }}
                    onMouseDown={(event) => { event.preventDefault(); }}
                    onClick={() => { run(command); }}
                    className={cn('flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px]', selected ? 'bg-accent text-foreground' : 'text-foreground/85')}
                  >
                    <span className={cn('flex shrink-0 items-center', selected ? 'text-primary' : 'text-muted-foreground')}>{command.icon}</span>
                    <span title={command.label} className="min-w-0 flex-1 truncate">{command.label}</span>
                    {command.hint ? <span title={command.hint} className="max-w-[38%] shrink-0 truncate text-xs text-muted-foreground tabular-nums">{command.hint}</span> : null}
                    <ReturnIcon size={13} className={cn('shrink-0 text-muted-foreground', !selected && 'invisible')} />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </dialog>
  );
}

export function CommandPalette(): React.JSX.Element | null {
  const open = useUiStore((s) => s.paletteOpen);
  const setOpen = useUiStore((s) => s.setPaletteOpen);
  if (!open || typeof document === 'undefined') return null;
  return createPortal(<PaletteBody onClose={() => { setOpen(false); }} />, document.body);
}
