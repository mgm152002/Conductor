import { useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, X, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { ContextItem, ContextKind, ContextSource } from '../chat/drafting';

export const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
/**
 * Add context to the focused composer. A plain string is inserted into the
 * text as before; a structured item becomes a removable chip that reopens
 * its source (file, terminal, browser) and is written into the message when sent.
 */
export function insertContext(text:string|InsertedContext,file?:File){
  const detail=typeof text==='string'?{text,file}:{text:'',file,item:text};
  document.dispatchEvent(new CustomEvent('conductor:insert',{detail}));
}
export type InsertedContext={kind:ContextKind;label:string;payload:string;source?:ContextSource};
/** Ask the desk to show where a context chip came from. */
export function openContextSource(item:Pick<ContextItem,'kind'|'source'>){
  document.dispatchEvent(new CustomEvent('conductor:open-context',{detail:item}));
}
export function Tool({icon:Icon,label,active,click,children,disabled,className}:{icon:LucideIcon;label:string;active?:boolean;click:()=>void;children?:ReactNode;disabled?:boolean;className?:string}){
  return <button type="button" aria-label={label} title={label} aria-pressed={active} disabled={disabled} onClick={click}
    className={cn('inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40',active&&'bg-accent text-foreground',className)}>
    <Icon size={13.5} className="shrink-0"/>{children}</button>;
}
export function DeskEmptyState({icon:Icon,title,description,action}:{icon:LucideIcon;title:string;description?:ReactNode;action?:ReactNode}){
  return <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2.5 p-6 text-center text-xs text-muted-foreground">
    <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border/80 bg-muted/40 text-muted-foreground/80">
      <Icon size={18}/>
    </div>
    <p className="font-medium text-foreground/90">{title}</p>
    {description&&<p className="max-w-xs leading-relaxed text-muted-foreground">{description}</p>}
    {action&&<div className="mt-1">{action}</div>}
  </div>;
}
export function DeskAlert({message,onDismiss,tone='warning'}:{message:string;onDismiss?:()=>void;tone?:'warning'|'info'}){
  return <div role={tone==='warning'?'alert':'status'} className={cn('mx-2.5 my-2 flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs leading-relaxed',tone==='warning'?'border-warning/30 bg-warning/10 text-foreground':'border-border bg-muted/50 text-muted-foreground')}>
    {tone==='warning'&&<AlertTriangle size={13} className="mt-0.5 shrink-0 text-warning"/>}
    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message}</span>
    {onDismiss&&<button type="button" aria-label="Dismiss message" onClick={onDismiss} className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"><X size={12}/></button>}
  </div>;
}
export function useDimension(name:string,initial:number,min:number,max:number,side:'left'|'right'|'bottom'){
  const [value,set]=useState(()=>Math.max(min,Math.min(max,Number(localStorage.getItem('conductor.size.'+name))||initial)));
  const origin=useRef(0);
  const vertical=side!=='bottom';
  const sign=side==='left'?1:-1;
  function change(n:number){
    const next=Math.max(min,Math.min(max,Math.round(n)));
    set(next);localStorage.setItem('conductor.size.'+name,String(next));
  }
  const handle=<div role="separator" tabIndex={0} aria-label={'Resize '+name} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
    aria-orientation={vertical?'vertical':'horizontal'} title="Drag to resize · Double-click to reset"
    className={cn('relative z-30 shrink-0 touch-none hover:bg-primary/50 focus-visible:bg-primary/50 [-webkit-app-region:no-drag]',vertical?'w-1 cursor-col-resize -mx-0.5':'h-1 cursor-row-resize -my-0.5')}
    onDoubleClick={()=>change(initial)}
    onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);origin.current=value-sign*(vertical?e.clientX:e.clientY);}}
    onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))change(origin.current+sign*(vertical?e.clientX:e.clientY));}}
    onKeyDown={e=>{if([vertical?'ArrowLeft':'ArrowUp',vertical?'ArrowRight':'ArrowDown'].includes(e.key)){
      e.preventDefault();change(value+sign*(['ArrowUp','ArrowLeft'].includes(e.key)?-16:16));
    }}}/>;
  return {value,handle};
}
