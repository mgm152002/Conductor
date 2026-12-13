import {useEffect,useState} from 'react';
import {Globe,Square,CornerDownRight} from 'lucide-react';
import type {DevelopmentServer} from '@shared/desk';
import type {Task} from '@shared/domain';
import type {TaskDetails} from '@shared/task-view';
import type {UsageClient} from '@shared/usage';
import {usePreferences} from '../../stores/preferences';
import {useTaskStore} from '../../stores';
import {useThreadNavigation} from '../../hooks/useThreadNavigation';
import {groupThreads,threadKey} from '../../lib/threads';
import {threadTitle} from '../../lib/thread-status';
import {Tool,errorText} from './controls';
import {ContextMeter} from '../chat/ContextMeter';

export function ThreadInsights({task,details,local}:{task:Task;details:TaskDetails|null;local:boolean}){
 const {machine,quotas,turnUsage,servers,lineage}=usePreferences();
 const [health,update]=useState<Record<string,string>>({});
 const [jobs,setJobs]=useState<DevelopmentServer[]>([]);
 const [clients,setClients]=useState<UsageClient[]>([]);
 const [error,fail]=useState('');
 const scope=threadKey(task);
 const tasks=useTaskStore(s=>s.tasks);
 const {openThread}=useThreadNavigation();
 const parent=tasks[scope]?.parentTaskId;
 const related=lineage?groupThreads(Object.values(tasks)).filter(t=>t.key!==scope&&(t.tasks.some(turn=>turn.id===parent)||threadKey(tasks[t.root.parentTaskId??'']??t.root)===scope)):[];
 const total=details?.usage?.total;
 const provider=details?.steps.at(-1)?.assignedAdapterId;
 useEffect(()=>{
   let alive=true;
   const refresh=()=>{
     if(document.hidden)return;
     if(local&&machine)void window.conductor.desk.health().then(h=>{if(alive)update(h);}).catch(()=>{});
     if(quotas&&provider)void window.conductor.usage.summary({range:'24h'}).then(s=>{if(alive)setClients(s.clients);}).catch(()=>{});
   };
   refresh();const timer=setInterval(refresh,30000);
   return ()=>{alive=false;clearInterval(timer);};
 },[local,machine,quotas,provider]);
 useEffect(()=>{
   if(!servers||!local)return;
   let alive=true,timer=0;
   async function poll(){
     try{
       if(!document.hidden){const rows=await window.conductor.desk.servers(scope);if(alive)setJobs(rows);}
     }catch(e){if(alive)fail(errorText(e));}
     finally{if(alive)timer=window.setTimeout(poll,4000);}
   }
   void poll();return ()=>{alive=false;clearTimeout(timer);};
 },[scope,servers,local]);
 const row='flex min-w-0 items-center justify-between gap-1 px-2.5 py-1 text-xs text-muted-foreground tabular-nums';
 return <>
   <ContextMeter details={details} variant="row"/>
   {turnUsage&&total&&<div className={row} title={'Input '+total.inputTokens+' · Output '+total.outputTokens}><span>Turn usage</span><span>{total.totalTokens.toLocaleString()} tokens{total.costUsd!==undefined?' · $'+total.costUsd.toFixed(3):''}</span></div>}
   {quotas&&clients.find(c=>c.key===provider)?.limits.map((l,i)=><div key={i} className={row} title={l.resetsAt?'Resets '+new Date(l.resetsAt).toLocaleString():undefined}><span className="truncate">{l.label??provider} · {l.kind}</span><span className="shrink-0">{l.remainingPercent!==undefined?l.remainingPercent+'% left':l.usedPercent!==undefined?l.usedPercent+'% used':'Unknown'}</span></div>)}
   {machine&&local&&health['Free memory']&&<><div className={row}>Free RAM<span>{health['Free memory']}</span></div><div className={row}>Load · 1 / 5 / 15 min<span>{health['Load averages']}</span></div></>}
   {local&&servers&&jobs.map(job=><div className={row} key={job.session+job.port}>
     <Tool label={'Preview '+job.url} icon={Globe} click={()=>document.dispatchEvent(new CustomEvent('conductor:preview',{detail:job.url}))}>{job.name} · {job.port}{job.agent?' · agent':''}</Tool>
     <Tool label={job.foreground?'Stop server on port '+job.port:'Stop '+(job.agent?'agent-started ':'background ')+'process '+job.pid+' on port '+job.port} icon={Square} click={()=>{if(!job.foreground&&!confirm('Send SIGTERM to '+job.name+' (PID '+job.pid+')?'))return;void window.conductor.desk.servers(scope,job).then(()=>setJobs(items=>items.filter(i=>i.pid!==job.pid))).catch(e=>fail(errorText(e)));}}/>
   </div>)}
   {error&&<button onClick={()=>fail('')} className="text-xs text-warning">{error}</button>}
   {related.length>0&&<details className="px-2.5 pt-1 text-xs text-muted-foreground"><summary className="cursor-pointer">Related threads · {related.length}</summary>{related.map(t=><button className="flex w-full items-center gap-1 py-1 hover:text-foreground" key={t.key} onClick={()=>void openThread(t.latest)}><CornerDownRight size={12}/><span className="truncate">{t.tasks.some(turn=>turn.id===parent)?'Parent · ':''}{threadTitle(t.root)}</span></button>)}</details>}
 </>;
}
