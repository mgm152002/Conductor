import { useDimension } from './desk/controls';
import { shortcut,usePreferences } from '../stores/preferences';
import { useThemeStore } from '../stores/theme-store';
import { isWorkingState } from '../lib/thread-status';
import { useTaskStore } from '../stores/task-store';
import { useEffect,useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { CommandPalette } from './CommandPalette';
import { AddProjectDialog } from './projects/AddProjectDialog';
import { OnboardingWalkthrough } from './onboarding/OnboardingWalkthrough';
import { RemoteConductorDialog } from './phone/RemoteConductorDialog';
import { Alert, Button } from './ui/primitives';
import { PanelLeftIcon, ServerIcon } from './ui/icons';
import { useSystemAppearance } from '../hooks/useSystemAppearance';
import { useTaskEvents } from '../hooks/useTaskEvents';
import { useThreadNavigation } from '../hooks/useThreadNavigation';
import { useUiStore } from '../stores/ui-store';
import { useChatStore } from '../stores/chat-store';
import { useHostContextStore } from '../stores/host-context-store';
import { useChatEvents } from '../hooks/useChatEvents';
import { useThreadLoaders } from '../hooks/useThreadLoaders';
import { usePromptLinks } from '../hooks/usePromptLinks';

// App shell: the sidebar at the left (navigation and the current surface's
// list) and the routed screen beside it, each screen with its own thin header.
// ⌘K opens the command palette, ⌘B shows or hides the sidebar,
// ⌘N starts a new thread or chat, ⌘, opens Settings. It owns the one app-wide data pump (task, approval
// and workspace events) and the system-appearance subscription, so both stay
// mounted across every screen (Requirement 22.1, 22.2).
export function AppLayout(): React.JSX.Element {
  useSystemAppearance();
  const sidebar=useDimension('sidebar',244,220,500,'left');
  const keepAwake=usePreferences(s=>s.keepAwake);
  const working=useTaskStore(s=>{
    for(const id in s.tasks) if(isWorkingState(s.tasks[id]!.state)) return true;
    return false;
  });
  useEffect(()=>{
    if(!window.conductor.desk)return;
    void window.conductor.desk.power(keepAwake&&working).catch(()=>{});
    return ()=>{void window.conductor.desk.power(false).catch(()=>{});};
  },[keepAwake,working]);
  useChatEvents();
  useThreadLoaders();
  usePromptLinks();
  const { errors, retry } = useTaskEvents();
  const { newThread,openThread } = useThreadNavigation();
  const initialThread=useRef(new URLSearchParams(useLocation().search).get('thread'));
  useEffect(()=>{
    const focus=(id:unknown)=>{
      if(typeof id!=='string')return;
      void window.conductor.task.get(id).then(task=>{
        useTaskStore.getState().upsert(task);
        return openThread(task);
      }).catch(()=>useUiStore.getState().setNotice('Could not open that thread.'));
    };
    if(initialThread.current){
      if(window.conductor.desk?.detached)useUiStore.setState({panelCollapsed:true});
      focus(initialThread.current);
      initialThread.current=null;
    }
    return window.conductor.on('desk.focus',focus);
  },[openThread]);
  const { pathname } = useLocation();
  const notice = useUiStore((s) => s.notice);
  const setNotice = useUiStore((s) => s.setNotice);

  const navigate = useNavigate();
  const panelCollapsed = useUiStore((s) => s.panelCollapsed);
  const remoteHost = useHostContextStore((s) => s.active);
  const remoteDialogOpen = useHostContextStore((s) => s.dialogOpen);
  const openRemoteDialog = useHostContextStore((s) => s.openDialog);
  const closeRemoteDialog = useHostContextStore((s) => s.closeDialog);
  const refreshHost = useHostContextStore((s) => s.refresh);

  useEffect(() => {
    void refreshHost();
    const id = setInterval(() => {
      if (!document.hidden) void refreshHost();
    }, 10_000);
    return () => { clearInterval(id); };
  }, [refreshHost]);

  useEffect(() => {
    const memory=new WeakMap<Element,HTMLElement>();
    const selector='nav[aria-label="Primary"], [data-area]';
    const remember=(e:FocusEvent)=>{
      if(!(e.target instanceof HTMLElement))return;
      const region=e.target.closest(selector);
      if(region)memory.set(region,e.target);
    };
    document.addEventListener('focusin',remember);
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      const key = shortcut(event);
      if (!key || (event.repeat && key !== 'focus')) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if(key==='focus'){
        const regions=Array.from(document.querySelectorAll<HTMLElement>('nav[aria-label="Primary"], [data-area]')).filter(el=>el.offsetWidth>0);
        const current=regions.findIndex(el=>el.contains(document.activeElement));
        const region=regions[(current+(event.shiftKey?-1:1)+regions.length)%regions.length];
        const saved=region&&memory.get(region);
        const target=saved?.isConnected&&saved.getClientRects().length&&!saved.matches(':disabled')?saved:region?.querySelector<HTMLElement>('textarea:not(:disabled),input:not(:disabled),button:not(:disabled),[tabindex="0"]');
        if(target){event.preventDefault();target.focus();}
      }else if(key==='theme'){
        event.preventDefault();const theme=useThemeStore.getState();theme.setScheme(theme.appearance==='dark'?'light':'dark');
      }else if (key === 'new') {
        event.preventDefault();
        if (pathname === '/home') useChatStore.getState().select(null);
        else void newThread();
      } else if (key === 'palette') {
        event.preventDefault();
        const ui = useUiStore.getState();
        ui.setPaletteOpen(!ui.paletteOpen);
      } else if (key === 'sidebar') {
        event.preventDefault();
        const ui = useUiStore.getState();
        ui.setPanelCollapsed(!ui.panelCollapsed);
      } else if (key === 'settings') {
        event.preventDefault();
        navigate('/settings');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {document.removeEventListener('focusin',remember); window.removeEventListener('keydown', onKey); };
  }, [newThread, pathname, navigate]);

  return (
    <div data-sidebar={panelCollapsed ? 'hidden' : 'shown'} className="flex h-full w-full flex-col bg-background text-foreground">
      <div className="flex min-h-0 flex-1">
        {panelCollapsed ? null : <><Sidebar width={sidebar.value}/>{sidebar.handle}</>}
        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {remoteHost !== null ? (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-xs text-foreground">
              <div className="flex min-w-0 items-center gap-2">
                <span className={`size-2 shrink-0 rounded-full ${remoteHost.connected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                <ServerIcon size={13} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="truncate font-medium">Cloud: {remoteHost.name}</span>
                {remoteHost.platform !== undefined ? <span className="hidden text-[11px] text-muted-foreground md:inline">({remoteHost.platform})</span> : null}
                <span className="hidden truncate font-mono text-[11px] text-muted-foreground sm:inline">{remoteHost.url}</span>
                {!remoteHost.connected ? <span className="text-amber-600 dark:text-amber-300">(reconnecting…)</span> : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="xs" variant="ghost" onClick={openRemoteDialog}>Manage</Button>
                <Button size="xs" variant="ghost" onClick={() => { void window.conductor.remoteConductor.disconnect().then(() => { window.location.reload(); }); }}>
                  Switch to Local
                </Button>
              </div>
            </div>
          ) : null}
          {errors.length > 0 || notice !== null ? (
            <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--header-height)+2.5rem)] z-40 flex justify-end px-4 sm:px-6">
              <div className="pointer-events-auto flex w-full max-w-md flex-col gap-2">
                {notice !== null ? <Alert tone="warning" className="bg-surface-raised shadow-pop backdrop-blur-sm" action={<Button size="xs" variant="ghost" onClick={() => { setNotice(null); }}>Dismiss</Button>}>{notice}</Alert> : null}
                {errors.length > 0 ? (
                <Alert className="bg-surface-raised shadow-pop backdrop-blur-sm" action={<Button size="xs" variant="ghost" onClick={retry}>Retry loading</Button>}>
                  <ul>{errors.map((error) => <li key={error}>{error}</li>)}</ul>
                </Alert>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="min-h-0 flex-1">
            <Outlet />
          </div>
        </main>
      </div>
      {/* Last in the page on purpose: the window's drag area is built in page
          order, so a header that came after this button would swallow its clicks. */}
      {panelCollapsed ? (
        <button type="button" onClick={() => { useUiStore.getState().setPanelCollapsed(false); }} aria-label="Show sidebar" title="Show sidebar (⌘B)" className="side-icon fixed top-[10px] left-[80px] z-40 [-webkit-app-region:no-drag]">
          <PanelLeftIcon size={14} />
        </button>
      ) : null}
      <AddProjectDialog />
      <CommandPalette />
      <OnboardingWalkthrough />
      {remoteDialogOpen ? <RemoteConductorDialog onClose={() => { closeRemoteDialog(); void refreshHost(); }} /> : null}
    </div>
  );
}
