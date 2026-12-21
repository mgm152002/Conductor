import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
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
  const labeled = children !== undefined && children !== null && children !== false && children !== '';
  return <button type="button" aria-label={label} title={label} aria-pressed={active} data-labeled={labeled || undefined} disabled={disabled} onClick={click}
    className={cn('inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40',active&&'bg-accent text-foreground',className)}>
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

type PanelSide = 'left' | 'right' | 'bottom';

/** Reserve room for the thread and a usable workspace panel on small windows. */
export function panelLimit(side: PanelSide, available: number): number {
  if (side === 'left') return available - 680;
  if (side === 'right') return Math.min(available * 0.65, available - 370);
  return Math.min(available * 0.65, available - 310);
}

export function useDimension(name: string, initial: number, min: number, max: number, side: PanelSide) {
  const key = 'conductor.size.' + name;
  const [preferred, setPreferred] = useState(() => Number(localStorage.getItem(key)) || initial);
  const [available, setAvailable] = useState(Infinity);
  const vertical = side !== 'bottom';
  const sign = side === 'left' ? 1 : -1;
  const limit = Math.max(min, Math.min(max, Math.floor(panelLimit(side, available))));
  const clamp = (size: number) => Math.max(min, Math.min(limit, Math.round(size)));
  const value = clamp(preferred);
  const drag = useRef<{ origin: number; start: number; size: number; frame?: number } | null>(null);

  // Resize the visible pane without overwriting the user's wider-window preference.
  const observe = useCallback((handle: HTMLDivElement | null) => {
    const parent = handle?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const measure = () => setAvailable(vertical ? parent.clientWidth : parent.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [vertical]);

  useEffect(() => () => {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame);
  }, []);

  function commit(size: number) {
    setPreferred(size);
    localStorage.setItem(key, String(size));
  }

  const handle = <div ref={observe} role="separator" tabIndex={0} aria-label={'Resize ' + name}
    aria-valuenow={value} aria-valuemin={min} aria-valuemax={limit}
    aria-orientation={vertical ? 'vertical' : 'horizontal'} title="Drag to resize · Double-click to reset"
    className={cn('relative z-30 shrink-0 touch-none select-none after:absolute after:bg-transparent hover:after:bg-primary/50 active:after:bg-primary focus-visible:after:bg-primary [-webkit-app-region:no-drag]',
      vertical ? '-mx-1 w-2 cursor-col-resize after:inset-y-0 after:left-[3px] after:w-0.5' : '-my-1 h-2 cursor-row-resize after:inset-x-0 after:top-[3px] after:h-0.5')}
    onDoubleClick={() => commit(initial)}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { origin: value - sign * (vertical ? event.clientX : event.clientY), start: value, size: value };
    }}
    onPointerMove={(event) => {
      const current = drag.current;
      if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const next = clamp(current.origin + sign * (vertical ? event.clientX : event.clientY));
      if (next === current.size) return;
      current.size = next;
      if (current.frame !== undefined) return;
      current.frame = requestAnimationFrame(() => {
        delete current.frame;
        setPreferred(current.size);
      });
    }}
    onLostPointerCapture={() => {
      const current = drag.current;
      drag.current = null;
      if (!current) return;
      if (current.frame !== undefined) cancelAnimationFrame(current.frame);
      if (current.size !== current.start) commit(current.size);
      else setPreferred(Number(localStorage.getItem(key)) || initial);
    }}
    onKeyDown={(event) => {
      const decrease = vertical ? 'ArrowLeft' : 'ArrowUp';
      const increase = vertical ? 'ArrowRight' : 'ArrowDown';
      if (![decrease, increase, 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      commit(event.key === 'Home' ? min : event.key === 'End' ? limit :
        clamp(value + sign * (event.key === decrease ? -16 : 16)));
    }} />;
  return { value, handle };
}
