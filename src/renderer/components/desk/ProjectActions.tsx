import {useState} from 'react';
import {Copy,Play,Plus,Trash2} from 'lucide-react';
import {REPO_CONFIG_PATH} from '@shared/repo-config';
import {usePreferences,type ProjectAction} from '../../stores/preferences';
import {Button,Dialog} from '../ui/primitives';
import {MenuSelect} from '../ui/MenuSelect';
import {Tool} from './controls';
import {fromRepo,useProjectActions,useRepoConfig} from './repo-actions';

const EMPTY_ACTIONS: ProjectAction[] = [];
const hint=(i:number,hotkey?:string)=>hotkey?' · '+hotkey.replace(/Mod\+/g,'⌘').replace(/Shift\+/g,'⇧').replace(/Alt\+/g,'⌥').replace(/Ctrl\+/g,'⌃').replace(/Meta\+/g,'⌘'):i<9?' · ⌘⇧'+(i+1):'';

export function ProjectActions({project,inline=false}:{project:string;inline?:boolean}){
 const actions=useProjectActions(project);
 const launch=(index:number)=>document.dispatchEvent(new CustomEvent('conductor:action',{detail:index}));
 const repo=useRepoConfig(project);
 const local=usePreferences(s=>s.actions[project])??EMPTY_ACTIONS;
 const [rows,edit]=useState<ProjectAction[]|null>(null);
 function save(){
   if(!rows)return;
   usePreferences.setState(s=>({actions:{...s.actions,[project]:rows.map(a=>({...a,name:a.name.trim(),command:a.command.trim()}))}}));
   edit(null);
 }
 const valid=rows?.every(a=>a.name.trim()&&a.command.trim()&&!/[\r\n\0]/.test(a.command)&&(!a.port||(/^\d+$/.test(a.port)&&Number(a.port)>0&&Number(a.port)<65536)));
 const overridden=new Set((rows??[]).map(r=>r.name.trim().toLowerCase()));
 return <>
 {inline ? <>
   <hr className="my-1 border-border" />
   {actions.map((action, index) => (
     <Tool key={index} label={action.name + hint(index,action.hotkey)} icon={Play} click={() => launch(index)}>
       <span className="truncate">{action.name}</span>
     </Tool>
   ))}
   <Tool icon={Plus} label="Configure project actions" click={() => edit(local)}>Configure scripts…</Tool>
 </> : !actions.length ? (
   <Tool icon={Plus} label="Add project script" className="h-8 w-full justify-start gap-2.5 px-2.5 text-[13px] font-normal text-foreground/85" click={() => edit([{name:'',command:'',port:'',preview:''}])}>
     Add project script
   </Tool>
 ) : <MenuSelect
   label="Project actions"
   className="h-8 w-full justify-start rounded-lg px-2.5 text-[13px] text-foreground/80 [&>span:nth-child(2)]:flex-1 [&>span:nth-child(2)]:text-left"
   value=""
   onChange={v=>{
     if(v==='edit')edit(local);
     else if(v)launch(Number(v));
   }}
   options={[
     {value:'',label:'Run project script',mark:<Play size={15}/>,disabled:true},
     ...actions.map((a,i)=>{const h=hint(i,a.hotkey).replace(/^ · /,'');return {value:String(i),label:`${a.name}${a.repo?' (repo)':a.overridden?' (local override)':''}`,...(h?{hint:h}:{})};}),
     {value:'edit',label:'Configure actions…'},
   ]}
 />}
 {rows&&<Dialog open title="Project actions" width="max-w-2xl" description="Commands run in a new terminal in this thread’s checkout. A preview opens when the command starts listening on the specified port." onClose={()=>edit(null)} footer={<>
   <Button variant="ghost" onClick={()=>edit(null)}>Cancel</Button><Button disabled={!valid} onClick={save}>Save actions</Button>
 </>}>
   <div className="space-y-2">
     {(repo?.actions.length||repo?.error)&&<section aria-label="Repository actions" className="space-y-1 text-xs">
       <p className="text-muted-foreground">From <code>{REPO_CONFIG_PATH}</code> in the repository. A local action with the same name replaces one of these.</p>
       {repo.error&&<p role="alert" className="text-destructive-foreground">{repo.error}</p>}
       {repo.actions.map(a=><div key={a.name} className={'flex items-center gap-1 '+(overridden.has(a.name.trim().toLowerCase())?'line-through opacity-60':'')}>
         <span className="w-9 rounded bg-accent px-1 text-center text-2xs text-muted-foreground">repo</span>
         <span className="w-32 truncate">{a.name}</span><code className="min-w-0 flex-1 truncate" title={a.command}>{a.command}</code>
         <span className="w-20 truncate text-muted-foreground" title={a.preview}>{a.preview?new URL(a.preview).port:''}</span>
         <Tool icon={Copy} label={'Override '+a.name+' locally'} disabled={overridden.has(a.name.trim().toLowerCase())} click={()=>{const {name,command,port}=fromRepo(a);edit([...rows,{name,command,port}]);}}/>
       </div>)}
     </section>}
     {rows.map((action,i)=><div key={i} className="flex items-center gap-1 text-xs">
       <span className="w-9 text-muted-foreground">local</span>
       {(['name','command','port'] as const).map((field,index)=><input key={field} className={'desk-input min-w-0 '+['w-32','flex-1 font-mono','w-20'][index]} aria-label={'Action '+(i+1)+' '+field} maxLength={[50,2000,5][index]} placeholder={['Name','npm run dev','Port'][index]} value={action[field]} onChange={e=>edit(rows.map((r,j)=>i===j?{...r,[field]:e.target.value}:r))}/>)}
       <Tool icon={Trash2} label="Delete action" click={()=>edit(rows.filter((_,j)=>i!==j))}/>
     </div>)}
     <Button size="sm" variant="ghost" onClick={()=>edit([...rows,{name:'',command:'',port:''}])}><Plus size={14}/> Add action</Button>
   </div>
 </Dialog>}
 </>;
}
