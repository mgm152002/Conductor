import {useRef,useState,type PointerEvent} from 'react';
import {Button,Dialog} from '../ui/primitives';
type Point={x:number;y:number};
type Stroke={points:Point[];color:string;tool:'Pen'|'Arrow'|'Text';text:string};

function draw(ctx:CanvasRenderingContext2D,s:Stroke){
  const a=s.points[0]!,b=s.points.at(-1)!;
  const size=Math.max(2,ctx.canvas.width/360);
  ctx.lineWidth=size;ctx.lineCap='round';ctx.strokeStyle=ctx.fillStyle=s.color;
  if(s.tool==='Text'){ctx.font='bold '+Math.max(16,size*6)+'px sans-serif';ctx.fillText(s.text,a.x,a.y);return;}
  ctx.beginPath();ctx.moveTo(a.x,a.y);
  if(s.tool==='Arrow'){
    ctx.lineTo(b.x,b.y);
    const angle=Math.atan2(b.y-a.y,b.x-a.x);
    for(const offset of [-.55,.55]){ctx.moveTo(b.x,b.y);ctx.lineTo(b.x-size*5*Math.cos(angle+offset),b.y-size*5*Math.sin(angle+offset));}
  }else for(const p of s.points)ctx.lineTo(p.x,p.y);
  ctx.stroke();
}
export function ImageMarkup({data,name,close,attach}:{data:string;name:string;close:()=>void;attach:(file:File)=>void}){
  const canvas=useRef<HTMLCanvasElement>(null);
  const source=useRef<HTMLImageElement>(null);
  const [tool,set]=useState<Stroke['tool']>('Arrow');
  const [color,tint]=useState('#ee4747');
  const [text,write]=useState('');
  const [strokes,save]=useState<Stroke[]>([]);
  const active=useRef<Stroke|null>(null);
  function paint(all:Stroke[]){
    const ctx=canvas.current!.getContext('2d')!;
    ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);
    ctx.drawImage(source.current!,0,0,ctx.canvas.width,ctx.canvas.height);
    for(const line of all)draw(ctx,line);
  }
  function position(e:PointerEvent<HTMLCanvasElement>){
    const c=e.currentTarget,r=c.getBoundingClientRect();
    return {x:(e.clientX-r.left)*c.width/r.width,y:(e.clientY-r.top)*c.height/r.height};
  }
  return <Dialog open onClose={close} title="Mark up image" width="max-w-4xl" footer={<><Button variant="ghost" onClick={close}>Cancel</Button><Button disabled={!strokes.length} onClick={()=>canvas.current?.toBlob(blob=>{
    if(blob){attach(new File([blob],name.replace(/\.[^.]+$/,'')+'-annotated.png',{type:'image/png'}));close();}
  },'image/png')}>Attach annotated copy</Button></>}>
    <div className="desk-bar">{(['Pen','Arrow','Text'] as const).map(t=><button type="button" key={t} aria-pressed={t===tool} onClick={()=>set(t)}>{t}</button>)}
      <input aria-label="Markup color" type="color" value={color} onChange={e=>tint(e.target.value)}/>
      {tool==='Text'&&<input value={text} placeholder="Label" onChange={e=>write(e.target.value)}/>}
      <button type="button" disabled={!strokes.length} onClick={()=>{const next=strokes.slice(0,-1);save(next);paint(next);}}>Undo</button>
    </div>
    <img ref={source} hidden src={data} alt="" onLoad={e=>{const c=canvas.current!,img=e.currentTarget;const ratio=Math.min(1,4096/Math.max(img.naturalWidth,img.naturalHeight));c.width=img.naturalWidth*ratio;c.height=img.naturalHeight*ratio;paint([]);}}/>
    <canvas ref={canvas} className="mx-auto max-h-[56vh] max-w-full cursor-crosshair touch-none"
      onPointerDown={e=>{if(tool==='Text'&&!text.trim())return;e.currentTarget.setPointerCapture(e.pointerId);active.current={tool,color,text,points:[position(e)]};paint([...strokes,active.current]);}}
      onPointerMove={e=>{if(!active.current)return;active.current.points.push(position(e));paint([...strokes,active.current]);}}
      onPointerUp={e=>{if(!active.current)return;active.current.points.push(position(e));const next=[...strokes,active.current];save(next);paint(next);active.current=null;}}
      onPointerCancel={()=>{active.current=null;paint(strokes);}}/>
  </Dialog>;
}
