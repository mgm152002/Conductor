import { useState } from 'react';
import { Columns2,Plus,X } from 'lucide-react';
import type { RunChoice } from '@shared/agent-models';
import { useTaskStore,useUiStore } from '../../stores';
import { Dialog,Button } from '../ui/primitives';
import { MenuSelect } from '../ui/MenuSelect';
import { ProviderAvatar, agentBrand } from '../ui/BrandMarks';
import { Tool,errorText } from '../desk/controls';
import { ModelEffortPicker } from './ModelEffortPicker';

interface Candidate { id:string; agent:string; choice:RunChoice }
export function CompareModels({agents,projectId,objective,done,startCommit}:{startCommit:string|undefined;agents:{id:string;name:string}[];projectId:string;objective:string;done:()=>void}){
  const [open,setOpen]=useState(false);
  const [rows,setRows]=useState<Candidate[]>([]);
  const [busy,working]=useState(false);
  const [error,fail]=useState('');
  const candidate=(index:number)=>({id:crypto.randomUUID(),agent:(agents[index]??agents[0])!.id,choice:{}});
  function update(id:string,patch:Partial<Candidate>){setRows(all=>all.map(r=>r.id===id?{...r,...patch}:r));}
  async function launch(){
    if(busy)return;
    working(true);fail('');
    try{
      const results=await Promise.allSettled(rows.map(r=>window.conductor.task.create({workspaceId:projectId,objective,agentId:r.agent,runOptions:{main:r.choice,...(startCommit?{startCommit}:{})}})));
      const failures:string[]=[];
      let first='';
      results.forEach(result=>{
        if(result.status==='rejected')failures.push(errorText(result.reason));
        else{useTaskStore.getState().upsert(result.value);first ||= result.value.id;}
      });
      if(failures.length){
        setRows(rows.filter((_,i)=>results[i]?.status==='rejected'));
        fail((rows.length-failures.length)+' started. '+failures.join(' '));return;
      }
      done();setOpen(false);useTaskStore.getState().focus(first);useUiStore.getState().setDraft(false);
    }finally{working(false);}
  }
  return <><Tool label="Compare models" icon={Columns2} disabled={!agents.length} click={()=>{setRows([candidate(0),candidate(1)]);setOpen(true);fail('');}}>Compare</Tool>
    <Dialog open={open} onClose={()=>{if(!busy)setOpen(false);}} title="Compare models" description="Run this prompt in separate Work threads. Git projects with a commit get one worktree per thread. Other folders share files."
      footer={<><Button variant="ghost" disabled={busy} onClick={()=>setOpen(false)}>Cancel</Button><Button disabled={busy||!rows.length||!objective} onClick={()=>void launch()}>Start {rows.length} threads</Button></>}>
      <p className="mb-3 line-clamp-3 text-sm">{objective||'Enter a prompt before starting.'}</p>
      {rows.map(row=><div key={row.id} className="flex items-center gap-2 py-2 text-xs"><MenuSelect variant="box" className="w-40 shrink-0" label="Provider" value={row.agent} onChange={v=>update(row.id,{agent:v,choice:{}})} options={agents.map(a=>({value:a.id,label:a.name,mark:<ProviderAvatar brand={agentBrand(a.id)} label={a.name} size={14}/>}))}/>
        <ModelEffortPicker variant="box" agentId={row.agent} value={row.choice} onChange={choice=>update(row.id,{choice})}/>
        <Tool icon={X} label="Remove model" disabled={busy||rows.length<2} click={()=>setRows(rows.filter(r=>r.id!==row.id))}/></div>)}
      <Tool icon={Plus} label="Add model" disabled={busy||rows.length>=6} click={()=>setRows([...rows,candidate(rows.length)])}>Add model</Tool>
      {error&&<p role="alert">{error}</p>}
    </Dialog></>;
}
