import {useEffect,useState} from 'react';
import {ChevronRight,FolderInput,RotateCcw} from 'lucide-react';
import type {Task} from '@shared/domain';
import {isWorkingState} from '../../lib/thread-status';
import {Button,Dialog} from '../ui/primitives';
import {MenuSelect} from '../ui/MenuSelect';
import {errorText} from './controls';
import { usePickerProjects } from '../../hooks/useProjectPicker';

// Thread details rows for the thread's checkout: recreate an isolated
// worktree whose folder was deleted, and move the thread to another project.

const ROW='flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/80 transition-colors hover:bg-black/[0.035] disabled:opacity-50 dark:hover:bg-white/[0.08]';

export function ThreadCheckout({task}:{task:Task}){
  const [status,setStatus]=useState<{missing:boolean;branch?:string}>();
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
  const [moving,setMoving]=useState(false);
  const [target,setTarget]=useState('');
  const pickerProjects=usePickerProjects();
  const working=isWorkingState(task.state);
  useEffect(()=>{
    let alive=true;
    void window.conductor.desk.worktree(task.id,'status').then(s=>{if(alive)setStatus(s);}).catch(()=>{if(alive)setStatus(undefined);});
    return ()=>{alive=false;};
  },[task.id,task.state,task.workspaceId]);
  async function recreate(){
    setBusy(true);fail('');
    try{setStatus(await window.conductor.desk.worktree(task.id,'recreate'));}
    catch(e){fail(errorText(e));}finally{setBusy(false);}
  }
  async function move(){
    if(!target)return;
    setBusy(true);fail('');
    try{
      const first=await window.conductor.desk.move(task.id,target,false);
      if(!first.moved){
        if(!confirm(first.confirm))return;
        await window.conductor.desk.move(task.id,target,true);
      }
      setMoving(false);setTarget('');
    }catch(e){fail(errorText(e));}finally{setBusy(false);}
  }
  const others=pickerProjects.filter(w=>w.id!==task.workspaceId);
  return <>
    {status?.missing&&<button type="button" disabled={busy||working} onClick={()=>void recreate()} className={ROW+' cursor-pointer text-warning'} title={'The worktree folder is missing. Recreate it'+(status.branch?' on '+status.branch:'')+'.'}>
      <RotateCcw size={16} className="shrink-0"/><span className="min-w-0 flex-1 truncate">Recreate worktree</span>
    </button>}
    {others.length>0&&<button type="button" disabled={busy||working} onClick={()=>setMoving(true)} className={ROW+' cursor-pointer'} title={working?'Stop the running task first':'Move this thread to another project'}>
      <FolderInput size={16} className="shrink-0 text-muted-foreground"/><span className="min-w-0 flex-1 truncate">Move to project</span><ChevronRight size={13} className="text-muted-foreground"/>
    </button>}
    {error&&<button type="button" onClick={()=>fail('')} className="px-2.5 text-left text-xs text-destructive-foreground">{error}</button>}
    {moving&&<Dialog open title="Move thread to project" description="Every turn of this thread moves, with its pull request link. Its current checkout stays with the current repository." onClose={()=>setMoving(false)} footer={<>
      <Button variant="ghost" onClick={()=>setMoving(false)}>Cancel</Button><Button disabled={!target||busy} onClick={()=>void move()}>Move</Button>
    </>}>
      <MenuSelect label="Target project" variant="box" searchable={others.length>6} value={target} onChange={setTarget} options={[{value:'',label:'Choose a project…',disabled:true},...others.map(w=>({value:w.id,label:w.name}))]}/>
      {error&&<p role="alert" className="mt-2 text-xs text-destructive-foreground">{error}</p>}
    </Dialog>}
  </>;
}
