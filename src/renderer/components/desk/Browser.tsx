import { useEffect,useRef,useState } from 'react';
import { Recorder } from './Recorder';
import { ImageMarkup } from '../attachments/ImageMarkup';
import { MousePointer2,Pencil,ArrowLeft,ArrowRight,Camera,Code,Plus,RefreshCw,RotateCw,Search,X } from 'lucide-react';
import type { PreviewAction } from '@shared/desk';
import { Tool,errorText,insertContext } from './controls';

const tab=()=>({id:crypto.randomUUID(),title:'New tab',url:''});
export default function Browser({taskId,active,request}:{taskId:string;active:boolean;request:{url:string}|null}){
  const [tabs,setTabs]=useState(()=>[tab()]);
  const [id,select]=useState(tabs[0]!.id);
  const [address,setAddress]=useState('');
  const [error,fail]=useState('');
  const [picking,pick]=useState(false);
  const [markup,annotate]=useState<{data:string;url:string}>();
  const [find,toggle]=useState(false);
  const [width,setWidth]=useState(0);
  const [height,setHeight]=useState(0);
  const [zoom,setZoom]=useState(100);
  const host=useRef<HTMLDivElement>(null);
  const open=tabs.find(t=>t.id===id)!;
  const live=!!open.url;
  const ids=useRef(new Set<string>());
  const epoch=useRef(0);
  useEffect(()=>{pick(false);const stamp=++epoch.current;return ()=>{epoch.current=stamp+1;};},[taskId,id,active]);
  const previous=useRef<typeof request>(null);
  async function run(action:PreviewAction,target:string=id){
    const stamp=epoch.current;
    const info=await window.conductor.desk.preview(taskId,target,action);
    if(info.image&&stamp!==epoch.current)return;
    if(info.url)setTabs(all=>all.map(t=>t.id===target?{...t,title:info.title||info.url,url:info.url}:t));
    if(info.image){
      const blob=Uint8Array.from(atob(info.image.split(',')[1]!),c=>c.charCodeAt(0));
      insertContext({kind:'browser',label:(info.title||info.url)+(info.selector?' · '+info.selector:''),payload:'Page: '+info.url+(info.selector?'\nElement: '+info.selector:''),source:{url:info.url}},new File([blob],'preview.png',{type:'image/png'}));
    }
  }
  function send(action:PreviewAction,target:string=id){
    fail('');
    void run(action,target).catch(e=>fail(errorText(e)));
  }
  function load(url:string){
    const value=url.trim();
    if(!value)return;
    ids.current.add(id);
    send({op:'load',url:/^https?:\/\//i.test(value)?value:(/^(localhost|127\.|0\.0\.0\.0)/.test(value)?'http://':'https://')+value});
  }
  useEffect(()=>{
    if(!request||request===previous.current)return;
    const timer=setTimeout(()=>{previous.current=request;load(request.url);},0);
    return ()=>clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[request]);
  useEffect(()=>setAddress(open.url),[open.url,id]);
  useEffect(()=>{
    const current=ids.current;
    return ()=>{for(const key of current)void window.conductor.desk.preview(taskId,key,{op:'close'}).catch(()=>{});};
  },[taskId]);
  useEffect(()=>{
    if(!live||!active)return;
    const el=host.current!;
    const invoke=(action:PreviewAction)=>window.conductor.desk.preview(taskId,id,action);
    let last='';
    function update(){
      const rect=el.getBoundingClientRect();
      const hidden=document.hidden||!rect.width||!rect.height||document.querySelector('[aria-modal="true"],dialog[open],[role="menu"],[role="listbox"]');
      const factor=Math.min(zoom/100,width?rect.width/width:3,height?rect.height/height:3);
      const w=width?width*factor:rect.width,h=height?height*factor:rect.height;
      const action:PreviewAction=hidden?{op:'hide'}:{op:'show',x:Math.max(0,Math.round(rect.x+(rect.width-w)/2)),y:Math.max(0,Math.round(rect.y)),width:Math.max(1,Math.floor(w)),height:Math.max(1,Math.floor(h)),zoom:Math.max(.25,factor)};
      const key=JSON.stringify(action);
      if(key!==last){last=key;void invoke(action).catch(e=>fail(errorText(e)));}
    }
    update();
    const resize=new ResizeObserver(update);resize.observe(el);
    const tick=setInterval(update,120);
    const info=setInterval(()=>{void invoke({op:'info'}).then(r=>{if(r.url)setTabs(all=>all.map(t=>t.id===id?{...t,url:r.url,title:r.title||r.url}:t));}).catch(()=>{});},1200);
    return ()=>{resize.disconnect();clearInterval(tick);clearInterval(info);void invoke({op:'hide'}).catch(()=>{});};
  },[id,live,active,taskId,width,height,zoom]);
  return <div className="flex h-full flex-col">
    <div className="desk-bar">
      {tabs.map(t=><button key={t.id} aria-pressed={t.id===id} className="max-w-32 truncate" onClick={()=>select(t.id)} title={t.title}>{t.title}</button>)}
      <Tool icon={Plus} label="New tab" click={()=>{const t=tab();setTabs([...tabs,t]);select(t.id);}}/>
      <Tool icon={X} label="Close tab" click={()=>{send({op:'close'});ids.current.delete(id);const next=tabs.length===1?[tab()]:tabs.filter(t=>t.id!==id);setTabs(next);select(next[0]!.id);}}/>
    </div>
    <form className="desk-bar" onSubmit={e=>{e.preventDefault();load(address);}}>
      <Tool icon={ArrowLeft} label="Back" click={()=>send({op:'back'})}/>
      <Tool icon={ArrowRight} label="Forward" click={()=>send({op:'forward'})}/>
      <Tool icon={RefreshCw} label="Reload page" click={()=>send({op:'reload'})}/>
      <input className="flex-1" aria-label="Address" placeholder="localhost:3000" value={address} onChange={e=>setAddress(e.target.value)}/>
      <button type="submit">Go</button>
      <Tool icon={Search} label="Find on page" click={()=>{if(find)send({op:'find',text:''});toggle(!find);}}/>
    </form>
    {find&&<div className="desk-bar"><input autoFocus className="flex-1" placeholder="Find and press Enter" onKeyDown={e=>{if(e.key==='Enter')send({op:'find',text:e.currentTarget.value});}}/></div>}
    <div className="desk-bar">
      <select aria-label="Viewport" value={width===0?0:Math.min(width,height)} onChange={e=>{const w=Number(e.target.value);setWidth(w);setHeight(w===390?844:w===768?1024:0);}}>
        <option value="0">Fit</option><option value="390">Phone</option><option value="768">Tablet</option>
      </select>
      <Tool icon={RotateCw} label="Rotate viewport" disabled={!width} click={()=>{setHeight(width);setWidth(height);}}/>
      <select aria-label="Zoom" value={zoom} onChange={e=>setZoom(Number(e.target.value))}>{[50,75,90,100,125,150].map(n=><option key={n} value={n}>{n}%</option>)}</select>
      <select aria-label="Page appearance" key={id} disabled={!live} onChange={e=>send({op:'scheme',value:e.target.value as 'system'|'dark'|'light'})}>
        <option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option>
      </select>
      <Tool icon={Code} label="Inspect page" click={()=>send({op:'inspect'})} disabled={!live}/>
      <Tool icon={MousePointer2} label="Pick page element" disabled={!live||picking} click={()=>{pick(true);void run({op:'pick'}).catch(e=>fail(errorText(e))).finally(()=>pick(false));}}/>
      <Tool icon={Pencil} label="Annotate page" disabled={!live} click={()=>void window.conductor.desk.preview(taskId,id,{op:'capture'}).then(r=>{if(r.image)annotate({data:r.image,url:r.url});}).catch(e=>fail(errorText(e)))}/>
      <Tool icon={Camera} label="Attach page screenshot" click={()=>send({op:'capture'})} disabled={!live}>Capture</Tool>
    </div>
    {picking&&<p role="status" className="p-2 text-xs">Select an element to attach its selector and screenshot. Escape cancels.</p>}
    {markup&&<ImageMarkup name="page.png" data={markup.data} attach={file=>insertContext('Page: '+markup.url,file)} close={()=>annotate(undefined)}/>}
    {live&&<Recorder taskId={taskId} id={id} active={active}/>}
    {error&&<div role="alert" className="p-2 text-xs text-warning">{error}</div>}
    <div ref={host} className="grid min-h-0 flex-1 place-items-center bg-muted/30 text-xs text-muted-foreground">{!live&&'Open a development server or website'}</div>
  </div>;
}
