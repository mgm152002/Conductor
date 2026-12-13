import {useEffect,useState} from 'react';
import {Video,Square} from 'lucide-react';
import {Tool,errorText,insertContext} from './controls';
import {MenuSelect} from '../ui/MenuSelect';
import {MAX_ATTACHMENT_BYTES} from '@shared/attachments';

export function Recorder({taskId,id,active}:{taskId:string;id:string;active:boolean}){
 const [recording,set]=useState(false);
 const [fps,speed]=useState(10);
 const [pointer,toggle]=useState(true);
 const [clip,save]=useState<File>();
 const [error,fail]=useState('');
 useEffect(()=>{
  if(!recording||!active){set(false);return;}
  let cancelled=false,timer=0,recorder:MediaRecorder|undefined;
  const chunks:Blob[]=[];
  const start=performance.now();
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d')!;
  async function frame(){
    const then=performance.now();
    try{
      const info=await window.conductor.desk.preview(taskId,id,{op:'frame'});
      if(!info.image)throw new Error('Page unavailable');
      const image=new Image();image.src=info.image;await image.decode();
      if(cancelled)return;
      if(!recorder){
        canvas.width=image.width;canvas.height=image.height;
        const stream=canvas.captureStream(fps);
        recorder=new MediaRecorder(stream,{mimeType:'video/webm',videoBitsPerSecond:1200000});
        recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
        recorder.onstop=()=>{
          stream.getTracks().forEach(track=>track.stop());
          if(chunks.length)save(new File(chunks,'browser-flow.webm',{type:'video/webm'}));
        };
        recorder.start(1000);
      }
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      if(pointer&&info.cursor){
        ctx.fillStyle='#f44843ce';ctx.strokeStyle='white';ctx.lineWidth=2;ctx.beginPath();
        ctx.arc(info.cursor.x*canvas.width,info.cursor.y*canvas.height,8,0,Math.PI*2);ctx.fill();ctx.stroke();
      }
      if(then-start>=120000){set(false);return;}
      timer=window.setTimeout(frame,Math.max(0,1000/fps-performance.now()+then));
    }catch(e){if(!cancelled){fail(errorText(e));set(false);}}
  }
  void frame();
  return ()=>{cancelled=true;clearTimeout(timer);if(recorder?.state==='recording')recorder.stop();};
 },[recording,active,id,taskId,fps,pointer]);
 return <div className="desk-bar">
   <Tool label={recording?'Stop recording':'Record page'} icon={recording?Square:Video} active={recording} click={()=>{fail('');set(!recording);}}>{recording?'Stop':'Record'}</Tool>
   {recording?<span role="status" className="inline-flex items-center gap-1.5 text-red-500"><span className="h-2 w-2 animate-pulse rounded-full bg-red-500"/>Recording · 2 min max</span>:<>
     <MenuSelect label="Frame rate" value={String(fps)} onChange={v=>speed(Number(v))} options={[5,10,15,24].map(n=>({value:String(n),label:`${n} fps`}))}/>
     <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-muted-foreground hover:text-foreground"><input type="checkbox" checked={pointer} onChange={()=>toggle(!pointer)}/>Pointer</label>
     {clip&&<>
       <span className="flex-1"/>
       <button type="button" className="desk-btn-primary" disabled={clip.size>MAX_ATTACHMENT_BYTES} onClick={()=>insertContext('Browser recording',clip)}>Attach clip</button>
       <button type="button" className="desk-btn-outline" onClick={()=>{const a=document.createElement('a');a.href=URL.createObjectURL(clip);a.download=clip.name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);}}>Save WebM</button>
       <button type="button" onClick={()=>save(undefined)}>Discard</button>
     </>}
   </>}
   {error&&<span role="alert" className="text-warning">{error}</span>}
 </div>;
}
