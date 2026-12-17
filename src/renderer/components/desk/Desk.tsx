import {ProjectActions} from './ProjectActions';
import type {ProjectAction} from '../../stores/preferences';
import {useRef} from 'react';
import { lazy,Suspense,useEffect,useState,type ReactNode } from 'react';
import { AppWindow,PanelTopClose,Files,GitPullRequest,GitBranch,Globe,MessagesSquare,Minimize2,Maximize2,SquareTerminal,Network,X,Search,Info,TextQuote,ChevronUp,ChevronDown,Copy } from 'lucide-react';
import type { Task } from '@shared/domain';
import { useHostContextStore } from '../../stores/host-context-store';
import { useUiStore } from '../../stores';
import { matchesBinding,shortcut,usePreferences } from '../../stores/preferences';
import { projectActions } from './repo-actions';
import { threadKey } from '../../lib/threads';
import { cn } from '../../lib/cn';
import { Tool,useDimension,insertContext } from './controls';
import { MenuSelect } from '../ui/MenuSelect';
import { SideThread } from './SideThread';
import { isDelegationActive } from '@shared/delegation';
import { useDelegations } from '../../hooks/useDelegations';
import {
  applyThreadHighlights,
  clearThreadHighlights,
  findThreadMatches,
  scrollMatchIntoView,
  type FindMatch,
} from '../../lib/thread-find';
import type { ContextItem } from '../chat/drafting';
import type { ReviewTarget } from './Reviews';
const Editor=lazy(()=>import('./Editor'));
const GitPanel=lazy(()=>import('./GitPanel'));
const Terminal=lazy(()=>import('./Terminal'));
const Browser=lazy(()=>import('./Browser'));
const Reviews=lazy(()=>import('./Reviews'));
const SubagentsPanel=lazy(()=>import('./SubagentsPanel'));
const tabs={subagents:[Network,'Subagents'],reviews:[GitPullRequest,'Reviews'],files:[Files,'Files'],git:[GitBranch,'Git'],browser:[Globe,'Browser'],side:[MessagesSquare,'Threads']} as const;
type Tab=keyof typeof tabs;
export function Desk({task,turns,children,header,details}:{task:Task;turns:Task[];children:ReactNode;header:ReactNode;details:ReactNode}){
  const detached=window.conductor.desk?.detached;
  const local=useHostContextStore(s=>s.active===null);
  const [tab,setTab]=useState<Tab|null>(null);
  const [mounted,mount]=useState(new Set<Tab>());
  const [terminal,showTerminal]=useState(false);
  const [max,maximize]=useState<'right'|'bottom'|null>(null);
  const [sideDraft,seedSide]=useState<{text:string}|null>(null);
  const [request,preview]=useState<{url:string}|null>(null);
  const right=useDimension('workspace',500,300,1600,'right');
  const bottom=useDimension('terminal',250,140,900,'bottom');
  const changes=useUiStore(s=>s.detailsOpen);
  const [line,setLine]=useState('');
  const [target,aim]=useState<ReviewTarget>();
  // Notes from Reviews carry a PR line target so they can be posted to GitHub.
  const review=(text:string,next?:ReviewTarget)=>{setLine(text);aim(next);};
  const [comment,write]=useState('');
  const [notes,collect]=useState<{text:string;target?:ReviewTarget&{body:string}}[]>([]);
  const [posting,post]=useState(false);
  const remote=notes.filter(n=>n.target);
  async function submitToGitHub(){
    const groups=new Map<string,typeof remote>();
    for(const n of remote){const k=n.target!.workspaceId+'#'+n.target!.number;groups.set(k,[...(groups.get(k)??[]),n]);}
    post(true);
    try{
      for(const group of groups.values()){
        const {workspaceId,number}=group[0]!.target!;
        await window.conductor.github.submitReviewComments({workspaceId,number,comments:group.map(n=>({path:n.target!.path,line:n.target!.line,side:n.target!.side,body:n.target!.body}))});
        collect(prev=>prev.filter(n=>!group.includes(n)));
        useUiStore.getState().setNotice('Posted a review with '+group.length+' comment'+(group.length===1?'':'s')+' on #'+number+'.');
      }
    }catch(e){useUiStore.getState().setNotice(String(e));}
    finally{post(false);}
  }
  const [find,showFind]=useState(false);
  const [query,search]=useState('');
  const [matches,setMatches]=useState<FindMatch[]>([]);
  const [position,jump]=useState(0);
  const conversationRef=useRef<HTMLDivElement|null>(null);
  const findInputRef=useRef<HTMLInputElement|null>(null);
  const [quote,setQuote]=useState('');
  const showDetails=usePreferences(s=>s.showDetails);
  const title=usePreferences(s=>s.title);
  const minimap=usePreferences(s=>s.minimap);
  const taskId=threadKey(task);
  const { lineage, refresh: refreshDelegations } = useDelegations(taskId);
  const [selectedSubagent, setSelectedSubagent] = useState<string | null>(null);
  const subagentCount = lineage.children.length;
  const subagentRunning = lineage.children.some((c) => isDelegationActive(c.workState));
  const subagentAttention = lineage.children.reduce((n, c) => n + c.pendingApprovals + c.pendingQuestions, 0);
  const priorSubagents = useRef(0);
  useEffect(() => {
    const prev = priorSubagents.current;
    priorSubagents.current = subagentCount;
    if (!local || subagentCount === 0) return;
    if (prev === 0 && !tab && !max) {
      mount((s) => new Set([...s, 'subagents'] as Tab[]));
      setTab('subagents');
    }
  }, [subagentCount, local, tab, max]);
  useEffect(() => {
    const onSubagent = (e: Event): void => {
      const id = (e as CustomEvent<string>).detail;
      if (typeof id === 'string') setSelectedSubagent(id);
      mount((s) => new Set([...s, 'subagents'] as Tab[]));
      setTab('subagents');
      maximize(null);
    };
    document.addEventListener('conductor:subagent', onSubagent);
    return () => { document.removeEventListener('conductor:subagent', onSubagent); };
  }, []);
  const [shellRequest,selectShell]=useState('');
  const [reveal,setReveal]=useState<{path:string}|null>(null);
  const autoChanges=usePreferences(s=>s.autoChanges);
  const autoReview=usePreferences(s=>s.autoReview);
  const rootPr=turns.find(t=>t.id===taskId)?.prNumber;
  const prior=useRef({pr:rootPr,state:task.state});
  useEffect(()=>{
    const before=prior.current;prior.current={pr:rootPr,state:task.state};
    if(!local||tab||max)return;
    const next=autoReview&&rootPr&&before.pr!==rootPr?'reviews':autoChanges&&task.state==='COMPLETED'&&before.state!==task.state?'git':null;
    if(next){mount(prev=>new Set([...prev,next] as Tab[]));setTab(next);}
  },[task.state,rootPr,autoChanges,autoReview,tab,max,local]);
  const openPreview=(url:string)=>{preview({url});mount(prev=>new Set([...prev,'browser']));setTab('browser');maximize(null);};
  const generation=useRef(0);
  useEffect(()=>()=>{generation.current++;},[local,taskId]);
  async function launch(action:ProjectAction){
    const ticket=++generation.current;
    const desk=window.conductor.desk;
    try{
      const r=await desk.terminal(taskId,{op:'start',shell:usePreferences.getState().shell,cols:90,rows:28});
      const id=r.sessions.at(-1)!.id;
      await desk.terminal(taskId,{op:'write',id,data:action.command+'\r'});
      if(ticket!==generation.current)return;
      selectShell(id);showTerminal(true);maximize(null);
      if(!action.port)return;
      for(let i=0;i<30&&ticket===generation.current;i++){
        await new Promise(resolve=>setTimeout(resolve,1000));
        if(ticket!==generation.current)return;
        const server=(await desk.servers(taskId)).find(s=>s.session===id&&s.port===Number(action.port));
        if(ticket!==generation.current)return;
        if(server){openPreview(action.preview??server.url);return;}
      }
      if(ticket===generation.current)useUiStore.getState().setNotice('No server detected on port '+action.port+'. Check the terminal.');
    }catch(e){useUiStore.getState().setNotice(String(e));}
  }
  useEffect(()=>{
    if(!local)return;
    const run=(index:number)=>{
      const action=projectActions(task.workspaceId)[index];
      if(action)void launch(action);
      return !!action;
    };
    const onKey=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.repeat||e.isComposing||document.querySelector('[aria-modal="true"]')||shortcut(e))return;
      // A repository action's own hotkey first, then ⌘⇧1–9 by position.
      const bound=projectActions(task.workspaceId).findIndex(a=>a.hotkey&&matchesBinding(a.hotkey,e));
      if(bound>=0){e.preventDefault();run(bound);return;}
      if((e.metaKey||e.ctrlKey)&&e.shiftKey&&!e.altKey&&/^Digit[1-9]$/.test(e.code)&&run(Number(e.code.slice(-1))-1))e.preventDefault();
    };
    const command=(e:Event)=>run((e as CustomEvent<number>).detail);
    const visit=(e:Event)=>openPreview((e as CustomEvent<string>).detail);
    document.addEventListener('conductor:action',command);document.addEventListener('conductor:preview',visit);window.addEventListener('keydown',onKey);
    return ()=>{document.removeEventListener('conductor:action',command);document.removeEventListener('conductor:preview',visit);window.removeEventListener('keydown',onKey);};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[local,task.workspaceId,taskId]);
  const toggle=(next:Tab)=>{
    if(!local&&next!=='side')return;
    mount(prev=>new Set([...prev,next]));
    setTab(prev=>prev===next?null:next);maximize(null);
  };
  useEffect(()=>{
    if(!title)return;
    const previous=document.title;
    document.title=(turns[0]?.title??task.objective).slice(0,70)+' · '+task.state+' · Conductor';
    return ()=>{document.title=previous;};
  },[title,turns,task.objective,task.state]);
  useEffect(()=>{
    function command(action:string){
      if(action==='find'){
        showFind(true);
        requestAnimationFrame(()=>{findInputRef.current?.focus();findInputRef.current?.select();});
      }
      else if(action==='terminal'&&local){showTerminal(v=>!v);maximize(null);}
      else if(Object.hasOwn(tabs,action))toggle(action as Tab);
    }
    const key=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||document.querySelector('[aria-modal="true"]'))return;
      const action=shortcut(e);
      if(action&&['find','files','git','browser','terminal'].includes(action)){
        e.preventDefault();command(action);
      }
    };
    const run=(e:Event)=>command((e as CustomEvent<string>).detail);
    const side=(e:Event)=>{
      mount(prev=>new Set([...prev,'side']));setTab('side');maximize(null);seedSide({text:(e as CustomEvent<string>).detail});
    };
    // A context chip in the composer reopens where it came from.
    const reopen=(e:Event)=>{
      const {kind,source}=(e as CustomEvent<Pick<ContextItem,'kind'|'source'>>).detail;
      if(kind==='thread'){mount(prev=>new Set([...prev,'side']));setTab('side');maximize(null);return;}
      if(!local)return;
      if(kind==='file'&&source?.path){mount(prev=>new Set([...prev,'files']));setTab('files');maximize(null);setReveal({path:source.path});}
      else if(kind==='terminal'){if(source?.terminal)selectShell(source.terminal);showTerminal(true);maximize(null);}
      else if(kind==='browser'&&source?.url)openPreview(source.url);
    };
    document.addEventListener('conductor:open-context',reopen);
    document.addEventListener('conductor:side',side);
    document.addEventListener('conductor:tool',run);
    window.addEventListener('keydown',key);
    return ()=>{document.removeEventListener('conductor:open-context',reopen);document.removeEventListener('conductor:side',side);window.removeEventListener('keydown',key);document.removeEventListener('conductor:tool',run);};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[local]);
  const trimmedQuery=query.trim();
  useEffect(()=>{
    if(!find||!trimmedQuery){
      setMatches([]);
      jump(0);
      clearThreadHighlights();
      return;
    }
    const container=conversationRef.current;
    if(!container){
      setMatches([]);
      clearThreadHighlights();
      return;
    }
    const scan=(resetPosition:boolean)=>{
      const found=findThreadMatches(container,trimmedQuery);
      setMatches(found);
      jump(prev=>resetPosition?0:found.length===0?0:Math.min(prev,found.length-1));
    };
    scan(true);
    let frame:number|null=null;
    const observer=typeof MutationObserver!=='undefined'
      ? new MutationObserver(()=>{
          if(frame!==null)return;
          frame=requestAnimationFrame(()=>{
            frame=null;
            scan(false);
          });
        })
      : null;
    observer?.observe(container,{childList:true,subtree:true,characterData:true});
    return ()=>{
      observer?.disconnect();
      if(frame!==null)cancelAnimationFrame(frame);
      clearThreadHighlights();
    };
  },[trimmedQuery,find,turns,taskId]);
  useEffect(()=>{
    if(!find||!trimmedQuery||matches.length===0){
      clearThreadHighlights();
      return;
    }
    const activeIndex=Math.min(position,matches.length-1);
    applyThreadHighlights(matches,activeIndex);
    scrollMatchIntoView(matches[activeIndex]);
    return ()=>{clearThreadHighlights();};
  },[find,trimmedQuery,matches,position]);
  const step=(delta:number)=>{if(matches.length)jump(n=>(n+delta+matches.length)%matches.length);};
  const expand=(which:'right'|'bottom')=><Tool label={max?'Restore size':'Maximize'} icon={max?Minimize2:Maximize2} click={()=>maximize(max?null:which)}/>;
  const panel=tab!==null;
  const TabIcon=tab?tabs[tab][0]:null;
  return <div className="flex h-full min-h-0 flex-col">
    {header}
    <div className="desk-bar">
      <Tool icon={Search} label="Find in conversation" active={find} click={()=>showFind(!find)}/>
      <Tool icon={Copy} label="Copy thread reference" click={()=>void navigator.clipboard.writeText('conductor://thread/'+taskId)}/>
      {local&&<Tool icon={detached?PanelTopClose:AppWindow} label={detached?'Return to main window':'Open thread in new window'} click={()=>void window.conductor.desk.window(taskId).catch(e=>useUiStore.getState().setNotice(String(e)))}/>}
      {minimap&&turns.length>1&&<MenuSelect label="Jump to message" className="max-w-36" value="" onChange={v=>{if(v)document.getElementById('turn-'+v)?.scrollIntoView({block:'start'});}} options={[{value:'',label:`${turns.length} turns`,disabled:true},...turns.map((t,i)=>({value:t.id,label:`${i+1}. ${t.objective.slice(0,85)}`}))]}/>}
      {quote&&<Tool icon={TextQuote} label="Quote selection" click={()=>{insertContext(quote);setQuote('');}}>Quote</Tool>}
      <span className="flex-1"/>
      <Tool icon={Info} label="Thread details card" active={showDetails} click={()=>usePreferences.setState({showDetails:!showDetails})}/>
      {local&&<ProjectActions project={task.workspaceId} launch={action=>void launch(action)}/>}
      {local&&<Tool icon={SquareTerminal} label="Terminal" active={terminal} click={()=>{showTerminal(!terminal);maximize(null);}}/>}
      <span className="mx-0.5 h-4 w-px shrink-0 bg-border/80" aria-hidden="true"/>
      {(Object.keys(tabs) as Tab[]).filter(t=>local||t==='side').map(t=><Tool key={t} label={tabs[t][1]} icon={tabs[t][0]} active={tab===t} click={()=>toggle(t)}>{tabs[t][1]}{t==='subagents'&&subagentCount>0?<span className={cn('ml-0.5 inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[10px] font-semibold leading-tight tabular-nums',subagentAttention>0?'bg-amber-500/15 text-amber-600 dark:text-amber-300':subagentRunning?'bg-sky-500/12 text-sky-600 dark:text-sky-300':'bg-muted text-muted-foreground')}>{subagentRunning&&subagentAttention===0?<span className="size-1.5 animate-pulse rounded-full bg-sky-500 dark:bg-sky-400" aria-hidden="true" />:null}{subagentCount}</span>:null}</Tool>)}
    </div>
    {find&&<div className="desk-bar"><input ref={findInputRef} autoFocus className="flex-1" placeholder="Find in thread…" value={query} onChange={e=>search(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')showFind(false);if(e.key==='Enter')step(e.shiftKey?-1:1);}}/>
      <span className="px-1 text-[11px] tabular-nums text-muted-foreground">{matches.length?position+1:0} / {matches.length}</span>
      <Tool label="Previous result" icon={ChevronUp} click={()=>step(-1)}/><Tool label="Next result" icon={ChevronDown} click={()=>step(1)}/><Tool label="Close search" icon={X} click={()=>showFind(false)}/></div>}
    <div className="relative flex min-h-0 flex-1">
      <div className={cn('relative min-w-0 flex-1 flex-col',max==='right'?'hidden':'flex')}>
        <div ref={conversationRef} data-area="conversation" data-find-active={find&&trimmedQuery?'true':undefined} className={cn('thread-layout relative min-h-0 flex-1 flex-col',max==='bottom'?'hidden':'flex')} onMouseUp={()=>{
          const selection=window.getSelection();const text=selection?.toString().trim();
          const turn=selection?.anchorNode?.parentElement?.closest<HTMLElement>('[data-turn]');
          setQuote(text&&turn?'[Turn '+turn.dataset.turn+']\n> '+text.replaceAll('\n','\n> ')+'\n':'');
        }}>{!changes&&showDetails?details:null}{children}
        </div>
        {terminal&&local&&<>
          {!max&&bottom.handle}
          <section data-area="terminal" aria-label="Thread terminal" style={max?{flex:1}:{height:bottom.value,maxHeight:'65%'}} className="flex min-h-0 flex-col border-t border-border bg-background">
            <div className="desk-bar"><SquareTerminal size={13.5} className="text-muted-foreground"/><span className="font-medium text-foreground">Terminal</span><span className="flex-1"/>{expand('bottom')}<Tool icon={X} label="Hide terminal" click={()=>{showTerminal(false);maximize(null);}}/></div>
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Loading terminal…</div>}><Terminal taskId={taskId} preferred={shellRequest} preview={openPreview}/></Suspense>
          </section>
        </>}
      </div>
      {panel&&!max&&right.handle}
      <aside data-area="tools" aria-label="Workspace tools" className={cn('min-h-0 min-w-0 shrink-0 flex-col border-l border-border bg-background',panel&&max!=='bottom'?'flex':'hidden')} style={max?{flex:1}:{width:right.value,maxWidth:'min(65%, max(300px, 100% - 370px))'}}>
        <div className="desk-bar">
          {TabIcon&&<TabIcon size={13.5} className="shrink-0 text-muted-foreground"/>}
          <span className="flex-1 font-medium text-foreground">{tab&&tabs[tab][1]}</span>
          {expand('right')}
          <Tool label="Close panel" icon={X} click={()=>{setTab(null);maximize(null);}}/>
        </div>
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">Opening…</div>}>
          {[...mounted].map(t=><div key={t} className={cn('min-h-0 flex-1',t!==tab&&'hidden')}>
            {t==='subagents'?<SubagentsPanel selectedId={selectedSubagent} onSelect={setSelectedSubagent} onRefresh={refreshDelegations}>{lineage.children}</SubagentsPanel>:t==='reviews'?<Reviews workspaceId={task.workspaceId} active={tab==='reviews'} review={review}/>:t==='files'?<Editor taskId={taskId} review={review} reveal={reveal}/>:t==='git'?<GitPanel taskId={taskId} review={review}/>:t==='side'?<SideThread parent={task} draft={sideDraft}/>:<Browser taskId={taskId} active={tab==='browser'&&max!=='bottom'} request={request}/>}
          </div>)}
        </Suspense>
        {line&&<div className="flex flex-col gap-2 border-t border-border bg-surface/60 p-2.5 text-xs">
          <pre className="max-h-20 overflow-auto rounded-md border border-border/70 bg-muted/40 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">{line}</pre>
          <textarea autoFocus className="desk-input" placeholder="Write a review comment…" value={comment} onChange={e=>write(e.target.value)}/>
          <div className="flex items-center justify-end gap-1.5">
            <button type="button" className="inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground" onClick={()=>{review('');write('');}}>Cancel</button>
            <button type="button" className="inline-flex h-7 cursor-pointer items-center rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40" disabled={!comment.trim()} onClick={()=>{collect([...notes,{text:line+'\n'+comment,...(target?{target:{...target,body:comment.trim()}}:{})}]);write('');review('');}}>Add comment</button>
          </div>
        </div>}
        {notes.length>0&&<div className="desk-bar desk-bar-footer">
          <button type="button" className="desk-btn-primary" onClick={()=>{insertContext('Review comments:\n\n'+notes.map(n=>n.text).join('\n\n'));collect([]);maximize(null);}}>Add {notes.length} {notes.length===1?'comment':'comments'} to draft</button>
          {remote.length>0&&<button type="button" className="desk-btn-outline" disabled={posting} title="Post the PR line comments as one GitHub review" onClick={()=>void submitToGitHub()}>{posting?'Submitting…':'Submit '+remote.length+' to GitHub'}</button>}
          <span className="flex-1"/>
          <button type="button" onClick={()=>collect(notes.slice(0,-1))}>Undo</button>
        </div>}
      </aside>
    </div>
  </div>;
}
