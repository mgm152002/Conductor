import { useRef,useState,useEffect } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Archive,ArchiveRestore,Pin,PinOff,Undo2,ListChecks,TimerOff,Timer } from 'lucide-react';
import { Tool } from '../desk/controls';
import { useThreadTierStore } from '../../stores';
import type { ThreadView } from '../../lib/threads';
import type { ThreadTierGroup } from '../../lib/thread-tiers';
import { threadTitle } from '../../lib/thread-status';
import { usePreferences } from '../../stores/preferences';
import { toggleId } from '../../lib/project-organization';
import { useT } from '../../lib/i18n';
import { formatDateTime } from '../../lib/time';

interface Organization {
  mode:'Status'|'Projects'|'Groups';pinned:string[];archived:string[];groups:Record<string,string>;order:string[];
}
interface State extends Organization {selected:string[];selecting:boolean;archive:boolean;undo:(()=>void)|null}
const defaults:Organization={mode:'Status',pinned:[],archived:[],groups:{},order:[]};
export const useOrganization=create<State>()(persist(():State=>({...defaults,selected:[],selecting:false,archive:false,undo:null}),{name:'conductor.organization',partialize:({mode,pinned,archived,groups,order})=>({mode,pinned,archived,groups,order})}));
const update=useOrganization.setState;
function change(patch:Partial<Organization>){
  const {pinned,archived,groups,order,mode}=useOrganization.getState();
  update({...patch,selected:[],undo:()=>update({pinned,archived,groups,order,mode,undo:null})});
}
export function moveBefore(from:string,before:string,keys:string[]){
  if(!from||from===before||!keys.includes(from))return;
  const order=keys.filter(key=>key!==from);
  order.splice(order.indexOf(before),0,from);
  change({order});
}
export function sections(state:State,tiers:ThreadTierGroup[],projectName:(id:string)=>string){
  const rank=new Map(state.order.map((key,i)=>[key,i]));
  const sort=(a:ThreadView,b:ThreadView)=>(rank.get(a.key)??Infinity)-(rank.get(b.key)??Infinity);
  const groups=new Map<string,{id:string;label:string;threads:ThreadView[]}>();
  const pins:ThreadView[]=[];
  for(const tier of tiers){
    for(const thread of tier.threads){
      if(state.pinned.includes(thread.key)&&!state.archive){pins.push(thread);continue;}
      const project=thread.root.workspaceId;
      const label=state.mode==='Status'?tier.label:state.mode==='Projects'?projectName(project):state.groups[thread.key]||'Ungrouped';
      const id=state.mode==='Status'?tier.id:state.mode==='Projects'?'project-'+project:'group-'+label;
      if(!groups.has(id))groups.set(id,{id,label,threads:[]});
      groups.get(id)!.threads.push(thread);
    }
  }
  const result=[...groups.values()];
  if(pins.length)result.unshift({id:'pinned',label:'Pinned',threads:pins});
  return result.map(g=>({...g,threads:g.threads.sort(sort)}));
}
export function OrganizationBar({threads}:{threads:ThreadView[]}){
  const state=useOrganization();
  const [name,rename]=useState('');
  const selected=threads.filter(t=>state.selected.includes(t.key));
  function disposition(settle:boolean){
    const tiers=useThreadTierStore.getState();
    for(const t of selected){if(settle)tiers.markSettled(t.key,t.latest.updatedAt);else tiers.clear(t.key);}
    update({selected:[],undo:()=>{
      for(const t of selected){
        const pref=tiers.prefs[t.key];
        if(!pref)tiers.clear(t.key);
        else if(pref.mode==='settled')tiers.markSettled(t.key,pref.seenUpdatedAt);
        else tiers.snooze(t.key,pref.seenUpdatedAt,pref.snoozedUntil);
      }
      update({undo:null});
    }});
  }
  return <>
    <div className="flex items-center gap-0.5 px-1 text-xs text-sidebar-muted-foreground">
      <select aria-label="Group threads by" className="min-w-0 flex-1 cursor-pointer" value={state.mode} onChange={e=>update({mode:e.target.value as Organization['mode']})}>{['Status','Projects','Groups'].map(label=><option key={label}>{label}</option>)}</select>
      {state.undo&&<Tool icon={Undo2} label="Undo organization" click={state.undo}/>}
      <Tool icon={ListChecks} label="Select threads" active={state.selecting} click={()=>update({selecting:!state.selecting,selected:[]})}/>
      <Tool icon={Archive} active={state.archive} label={state.archive?'Return to active threads':'Show archive'} click={()=>update({archive:!state.archive,selected:[]})}/>
    </div>
    {state.archive&&<p className="px-2 py-1 text-xs text-muted-foreground">Archive · {threads.length}</p>}
    {state.selecting&&<div className="space-y-1 rounded-lg border border-border p-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={()=>update({selected:state.selected.length?[]:threads.map(t=>t.key)})}>{state.selected.length?'Clear':'Select all'}</button>
        {!!selected.length&&<><button onClick={()=>disposition(true)}>Settle</button><button onClick={()=>disposition(false)}>Wake</button>
          <button onClick={()=>change({archived:state.archive?state.archived.filter(k=>!state.selected.includes(k)):[...new Set([...state.archived,...state.selected])]})}>{state.archive?'Restore':'Archive'} {selected.length}</button></>}
      </div>
      {!!selected.length&&<div className="flex gap-2"><input className="desk-input flex-1" placeholder="Group name" list="group-names" value={name} onChange={e=>rename(e.target.value)}/><datalist id="group-names">{[...new Set(Object.values(state.groups))].map(v=><option key={v}>{v}</option>)}</datalist>
        <button onClick={()=>{change({mode:'Groups',groups:{...state.groups,...Object.fromEntries(selected.map(t=>[t.key,name.trim()]))}});rename('');}}>{name.trim()?'Group':'Ungroup'}</button></div>}
    </div>}
  </>;
}
/** Per-thread "Never auto-settle" toggle; shown only while an auto-settle rule is on unless `always`. */
export function AutoSettleToggle({id,always=false,showLabel=false}:{id:string;always?:boolean;showLabel?:boolean}){
  const t=useT();
  const never=usePreferences(s=>s.neverSettle);
  const enabled=usePreferences(s=>s.autoSettleDays>0||s.autoSettlePr);
  if(!enabled&&!always)return null;
  const excluded=never.includes(id);
  const label=excluded?t('thread.allowAutoSettle'):t('thread.neverAutoSettle');
  return <Tool icon={excluded?Timer:TimerOff} active={excluded} label={label} click={()=>usePreferences.setState({neverSettle:toggleId(never,id)})}>{showLabel ? label : null}</Tool>;
}
export function ThreadTools({id,showLabel=false}:{id:string;showLabel?:boolean}){
  const {pinned,archived}=useOrganization();
  const filter=(list:string[])=>list.includes(id)?list.filter(k=>k!==id):[id,...list];
  const pinLabel=pinned.includes(id)?'Unpin':'Pin';
  const archiveLabel=archived.includes(id)?'Restore':'Archive';
  return <>
    <AutoSettleToggle id={id} showLabel={showLabel}/>
    <Tool icon={pinned.includes(id)?PinOff:Pin} label={pinLabel} click={()=>change({pinned:filter(pinned)})}>{showLabel ? pinLabel : null}</Tool>
    <Tool icon={archived.includes(id)?ArchiveRestore:Archive} label={archiveLabel} click={()=>change({archived:filter(archived)})}>{showLabel ? archiveLabel : null}</Tool>
  </>;
}
export function ThreadPreview({thread, status}:{thread:ThreadView; status:string}){
  const ref=useRef<HTMLSpanElement>(null);
  const [top,setTop]=useState<number|null>(null);
  const enabled=usePreferences(s=>s.previews);
  useEffect(()=>{
    const row=ref.current?.parentElement;
    if(!row||!enabled)return;
    let timer=0;
    const hide=()=>{clearTimeout(timer);setTop(null);};
    const show=()=>{hide();timer=window.setTimeout(()=>setTop(Math.min(window.innerHeight-190,row.getBoundingClientRect().top)),550);};
    row.addEventListener('mouseenter',show);row.addEventListener('mouseleave',hide);row.addEventListener('mousedown',hide);
    return ()=>{clearTimeout(timer);row.removeEventListener('mouseenter',show);row.removeEventListener('mouseleave',hide);row.removeEventListener('mousedown',hide);};
  },[enabled]);
  return <span ref={ref}>{top!==null&&enabled&&createPortal(<div className="pointer-events-none fixed z-50 w-80 rounded-xl border border-border bg-surface-raised p-3 text-xs shadow-lg" style={{top,left:(ref.current?.parentElement?.getBoundingClientRect().right??0)+10}}>
    <strong className="block truncate">{threadTitle(thread.root)}</strong><p className="my-2 line-clamp-5 break-words">{thread.latest.objective}</p>
    <span className="text-muted-foreground">{thread.tasks.length} {thread.tasks.length === 1 ? 'turn' : 'turns'} · {status} · {formatDateTime(thread.latest.updatedAt)}</span>
  </div>,document.body)}</span>;
}
