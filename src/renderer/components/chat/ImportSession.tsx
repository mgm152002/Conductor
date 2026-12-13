import {useState} from 'react';
import {History} from 'lucide-react';
import type {SessionEntry} from '@shared/desk';
import {insertContext,errorText,Tool} from '../desk/controls';
import {Button,Dialog} from '../ui/primitives';
import {useHostContextStore} from '../../stores/host-context-store';

export function ImportSession(){
 const [open,show]=useState(false);
 const [sessions,list]=useState<SessionEntry[]>([]);
 const [loading,wait]=useState(false);
 const [error,fail]=useState('');
 const [query,filter]=useState('');
 const [preview,edit]=useState('');
 const [entry,select]=useState<SessionEntry>();
 const local=useHostContextStore(s=>s.active===null);
 if(!local)return null;
 async function browse(){
   wait(true);show(true);fail('');select(undefined);edit('');
   try{list(await window.conductor.desk.sessions());}catch(e){fail(errorText(e));}finally{wait(false);}
 }
 async function load(item:SessionEntry){
   wait(true);fail('');
   try{edit(await window.conductor.desk.transcript(item.id));select(item);}catch(e){fail(errorText(e));}finally{wait(false);}
 }
 return <>
  <Tool label="Import a local CLI conversation" icon={History} click={()=>void browse()}>Import session</Tool>
  <Dialog open={open} title="Continue a local conversation" onClose={()=>show(false)} width="max-w-2xl"
    description="Recent Codex, Claude Code and Pi conversations. Review the last 40,000 characters and remove sensitive text before attaching it to a new draft."
    footer={entry?<><Button variant="ghost" onClick={()=>select(undefined)}>Back</Button>
      <Button disabled={!preview.trim()} onClick={()=>{
        insertContext('Continue from the attached '+entry.source+' conversation.',new File([preview],'conversation.md',{type:'text/markdown'}));show(false);edit('');select(undefined);
      }}>Attach to draft</Button></>:<Button variant="ghost" onClick={()=>show(false)}>Cancel</Button>}>
    {loading?<p role="status">Reading local sessions…</p>:entry?
      <textarea aria-label="Transcript to attach" className="desk-input h-80 w-full text-sm" value={preview} onChange={e=>edit(e.target.value)}/>:
      <><input aria-label="Filter conversations" className="desk-input mb-2 w-full" value={query} onChange={e=>filter(e.target.value)} placeholder="Filter by provider, date or folder"/>
      <div className="max-h-80 overflow-y-auto">
        {!sessions.length&&<p className="p-3 text-sm text-muted-foreground">No local CLI conversations found.</p>}
        {sessions.filter(s=>(s.source+s.label+new Date(s.updated).toLocaleString()).toLowerCase().includes(query.toLowerCase())).map(item=>
          <button key={item.id} className="flex w-full gap-3 rounded-md p-2 text-left text-xs hover:bg-accent" onClick={()=>void load(item)}>
            <strong>{item.source}</strong><span className="min-w-0 flex-1 truncate">{item.label}</span><time>{new Date(item.updated).toLocaleString()}</time>
          </button>)}
      </div></>}
    {error&&<p role="alert">{error}</p>}
  </Dialog>
 </>;
}
