import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,Download,ZoomIn,ZoomOut,Copy,Paperclip} from 'lucide-react';
import type {Shot} from '../../lib/screenshots';
import {useHostContextStore} from '../../stores/host-context-store';
import {Dialog} from '../ui/primitives';
import {Tool,insertContext} from '../desk/controls';
import {cn} from '../../lib/cn';

async function load(shot:Shot,taskId?:string){
 if(shot.artifactId&&taskId){
    const f=await window.conductor.task.artifactFile({taskId,artifactId:shot.artifactId});
    if(!/^image\/(png|jpe?g|gif|webp)$/i.test(f.mimeType))throw new Error();
    return 'data:'+f.mimeType+';base64,'+f.dataBase64;
 }
 if(shot.hash){
    try{return await window.conductor.desk.screenshot({hash:shot.hash});}catch{if(!shot.path)throw new Error();}
 }
 if(shot.path)return window.conductor.desk.screenshot({path:shot.path,...(taskId?{taskId}:{})});
 throw new Error();
}

function Picture({shot,taskId,open,single}:{shot:Shot;taskId?:string|undefined;open:()=>void;single:boolean}){
 const [src,show]=useState('');
 const [failed,fail]=useState(false);
 const button=useRef<HTMLButtonElement>(null);
 const {name,path,hash,artifactId}=shot;
 useEffect(()=>{
    let current=true;
    fail(false);show('');
    const target=button.current!;
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return;
      observer.disconnect();
      void load(shot,taskId).then(data=>{if(current)show(data);}).catch(()=>{if(current)fail(true);});
    },{rootMargin:'320px'});
    observer.observe(target);
    return ()=>{current=false;observer.disconnect();};
    // Refetch only when the underlying asset changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
 },[taskId,path,hash,artifactId]);
 return <button type="button" ref={button} aria-label={'View '+name} title={name} onClick={open} disabled={!src||failed}
    className={cn('group/image relative flex min-w-0 cursor-zoom-in items-center justify-center overflow-hidden rounded-lg bg-muted/50 ring-1 ring-inset ring-border/60 focus-visible:outline-2 focus-visible:outline-ring',single?'min-h-24 max-w-full':src&&!failed?'w-full self-center':'aspect-[3/2] w-full')}>
   {failed?<span className="truncate px-3 text-xs text-muted-foreground">{name} unavailable</span>:src?
    <><img alt={name} src={src} onError={()=>fail(true)} className={cn('block object-contain',single?'max-h-96 max-w-full':'h-auto max-h-80 w-full')}/>
     <ZoomIn aria-hidden size={24} className="absolute right-2 bottom-2 rounded-md bg-black/60 p-1 text-white opacity-0 transition-opacity group-hover/image:opacity-100 group-focus-visible/image:opacity-100"/></>:
    <span className="size-4 animate-spin rounded-full border-2 border-border border-t-foreground"/>}
 </button>;
}
function Viewer({shots,taskId,index,select}:{shots:Shot[];taskId?:string|undefined;index:number;select:(n:number)=>void}){
 const shot=shots[index]!;
 const [src,show]=useState('');
 const [zoom,enlarge]=useState(false);
 const [status,report]=useState('');
 const image=useRef<HTMLImageElement>(null);
 const {hash,path,artifactId}=shot;
 useEffect(()=>{
   let current=true;enlarge(false);report('');show('');
   void load(shot,taskId).then(data=>{if(current)show(data);}).catch(()=>{if(current)report('Image unavailable');});
   return ()=>{current=false;};
   // eslint-disable-next-line react-hooks/exhaustive-deps
 },[taskId,hash,path,artifactId]);
 const count=shots.length;
 const move=(n:number)=>select((index+count+n)%count);
 useEffect(()=>{
   function key(e:KeyboardEvent){
     if(e.key==='ArrowLeft')select((index+count-1)%count);
     if(e.key==='ArrowRight')select((index+1)%count);
   }
   document.addEventListener('keydown',key);return ()=>document.removeEventListener('keydown',key);
 },[index,count,select]);
 async function copy(attach:boolean){
   try{
     const img=image.current!;
     const canvas=document.createElement('canvas');
     canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
     canvas.getContext('2d')!.drawImage(img,0,0);
     const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(),'image/png'));
     if(attach){insertContext('',new File([blob],'screenshot.png',{type:'image/png'}));select(-1);}
     else{await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);report('Copied');}
   }catch{report('Could not copy image');}
 }
 return <Dialog open onClose={()=>select(-1)} title={shot.name} width="max-w-[94vw]" footer={<>
   <span role="status" className="mr-auto text-xs text-muted-foreground">{status}</span>
   <Tool label="Copy image" icon={Copy} disabled={!src} click={()=>void copy(false)}/>
   {document.querySelector('#task-objective,#casual-message')&&<Tool label="Attach to draft" icon={Paperclip} disabled={!src} click={()=>void copy(true)}/>}
   <Tool label="Save image" icon={Download} disabled={!src} click={()=>{const a=document.createElement('a');a.href=src;a.download='screenshot-'+(index+1)+'.'+src.slice(11,src.indexOf(';'));a.click();}}/>
   <Tool label={zoom?'Fit image':'Actual size'} icon={zoom?ZoomOut:ZoomIn} click={()=>enlarge(!zoom)}/>
   {count>1&&<><Tool label="Previous screenshot" icon={ArrowLeft} click={()=>move(-1)}/><span aria-live="polite" className="text-xs">{index+1} / {count}</span><Tool label="Next screenshot" icon={ArrowRight} click={()=>move(1)}/></>}
 </>}>
   {src&&<img ref={image} src={src} alt={shot.name} onClick={()=>enlarge(!zoom)} className={cn('mx-auto rounded-md',zoom?'max-w-none cursor-zoom-out':'max-h-[68vh] max-w-full cursor-zoom-in object-contain')}/>}
 </Dialog>;
}
export function ScreenshotGallery({shots,taskId}:{shots:Shot[];taskId?:string|undefined}){
 const [index,select]=useState(-1);
 const local=useHostContextStore(s=>s.active===null);
 if(!shots.length||(!local&&!shots.every(s=>s.artifactId)))return null;
 return <div role="group" aria-label="Screenshots" className={cn('min-w-0 gap-2',shots.length===1?'flex':'grid grid-cols-2')}>
   {shots.map((shot,i)=><Picture key={(shot.hash??shot.path??shot.artifactId??'')+i} shot={shot} taskId={taskId} open={()=>select(i)} single={shots.length===1}/>)}
   {shots[index]&&<Viewer shots={shots} taskId={taskId} index={index} select={select}/>}
 </div>;
}
