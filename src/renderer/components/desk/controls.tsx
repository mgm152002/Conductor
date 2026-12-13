import { useRef, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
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
export function Tool({icon:Icon,label,active,click,children,disabled}:{icon:LucideIcon;label:string;active?:boolean;click:()=>void;children?:ReactNode;disabled?:boolean}){
  return <button type="button" aria-label={label} title={label} aria-pressed={active} disabled={disabled} onClick={click}
    className={cn('inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40',active&&'bg-accent text-foreground')}>
    <Icon size={14}/>{children}</button>;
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
