import { useState,useEffect } from 'react';
import type { Task } from '@shared/domain';
import { useThreadNavigation } from '../../hooks/useThreadNavigation';
import { useTaskStore } from '../../stores';
import { threadTitle,isWorkingState } from '../../lib/thread-status';
import { groupThreads,threadKey } from '../../lib/threads';
import { Markdown } from '../chat/Markdown';
import { insertContext,errorText } from './controls';
export function SideThread({parent,draft}:{parent:Task;draft:{text:string}|null}){
  const tasks=useTaskStore(s=>s.tasks);
  const threads=groupThreads(Object.values(tasks)).filter(t=>t.key!==threadKey(parent));
  const [key,select]=useState('');
  const side=threads.find(t=>t.key===key);
  const [content,setContent]=useState('');
  const [text,setText]=useState('');
  const [error,fail]=useState('');
  const [busy,setBusy]=useState(false);
  const {openThread}=useThreadNavigation();
  useEffect(()=>{if(draft){select('');setText(draft.text);}},[draft]);
  const updated=side?.latest.updatedAt;
  useEffect(()=>{
    setContent('');
    if(!key)return;
    let active=true;
    void window.conductor.task.transcript(key).then(r=>{if(active)setContent(r.markdown);}).catch(e=>fail(errorText(e)));
    return ()=>{active=false;};
  },[key,updated]);
  async function send(){
    if(!text.trim()||busy)return;
    setBusy(true);fail('');
    try{
      const task=await window.conductor.task.create({objective:text.trim(),workspaceId:side?.latest.workspaceId??parent.workspaceId,...(side?{parentTaskId:side.latest.id}:{forkFromTaskId:parent.id})});
      useTaskStore.getState().upsert(task);select(threadKey(task));setText('');
    }catch(e){fail(errorText(e));}finally{setBusy(false);}
  }
  return <div className="flex h-full flex-col text-xs">
    <div className="desk-bar"><select aria-label="Adjacent conversation" className="min-w-0 flex-1 truncate" value={key} onChange={e=>select(e.target.value)}>
      <option value="">New side thread</option>{threads.map(t=><option key={t.key} value={t.key}>{threadTitle(t.root)}</option>)}</select>
      {side&&<button onClick={()=>void openThread(side.latest)}>Open full</button>}
    </div>
    <div className="min-h-0 flex-1 overflow-auto p-3">{side?<Markdown text={content}/>:<p className="text-muted-foreground">Ask a question in a separate thread with the current conversation as context.</p>}</div>
    {side&&<div className="desk-bar"><span>{side.latest.state}</span><button onMouseDown={e=>e.preventDefault()} onClick={()=>insertContext({kind:'thread',label:'From '+threadTitle(side.root),payload:'From '+threadTitle(side.root)+':\n'+(window.getSelection()?.toString()||content.slice(-4000)),source:{thread:side.root.id}})}>Quote selection or latest text</button></div>}
    {error&&<span role="alert">{error}</span>}
    <div className="desk-bar"><input placeholder="Ask in side thread…" className="flex-1" value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing)void send();}}/><button disabled={busy||!text.trim()||!!side&&isWorkingState(side.latest.state)} onClick={()=>void send()}>Send</button></div>
  </div>;
}
