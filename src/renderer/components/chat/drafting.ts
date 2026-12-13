import type { AttachmentSummary } from '@shared/attachments';

/** A draft as stored per composer scope. `context` is absent in drafts saved before context chips. */
export interface SavedDraft { text:string; files:AttachmentSummary[]; context?:ContextItem[] }

// Inline context: what insertContext adds from the desk tools (terminal output,
// a file mention, a browser page) is kept as removable chips above the box and
// written into the message, ahead of the typed text, when it is sent.
export type ContextKind='file'|'terminal'|'browser'|'thread'|'review'|'selection';
export interface ContextSource { path?:string; url?:string; terminal?:string; thread?:string }
export interface ContextItem { id:string; kind:ContextKind; label:string; payload:string; source?:ContextSource }
const KINDS:readonly ContextKind[]=['file','terminal','browser','thread','review','selection'];
const LABEL_MAX=80;
/** Normalise an inserted item; null when it has nothing to add. */
export function contextItem(input:{kind:ContextKind;label:string;payload:string;source?:ContextSource|undefined},id:string=crypto.randomUUID()):ContextItem|null{
  if(!KINDS.includes(input.kind))return null;
  const payload=input.payload.trim();
  if(!payload)return null;
  const label=(input.label.replace(/\s+/g,' ').trim()||input.kind).slice(0,LABEL_MAX);
  const source=Object.fromEntries(Object.entries(input.source??{}).filter(([,v])=>typeof v==='string'&&v!==''&&v.length<=4096)) as ContextSource;
  return {id,kind:input.kind,label,payload,...(Object.keys(source).length?{source}:{})};
}
/** Stored drafts are untrusted (another window, an older version): keep only well-formed items. */
export function savedContext(value:unknown):ContextItem[]{
  if(!Array.isArray(value))return [];
  return value.flatMap(v=>{
    if(!v||typeof v!=='object')return [];
    const r=v as Record<string,unknown>;
    if(typeof r.id!=='string'||typeof r.kind!=='string'||typeof r.label!=='string'||typeof r.payload!=='string')return [];
    const item=contextItem({kind:r.kind as ContextKind,label:r.label,payload:r.payload,source:r.source as ContextSource|undefined},r.id);
    return item?[item]:[];
  });
}
/** The message as sent: each context item's text, then what the user typed. */
export function expandContext(text:string,items:readonly ContextItem[]):string{
  return [...items.map(item=>item.payload),text.trim()].filter(Boolean).join('\n\n');
}
/** Add an item; the same text added twice is kept once. */
export function addContext(items:readonly ContextItem[],item:ContextItem):ContextItem[]{
  return items.some(i=>i.kind===item.kind&&i.payload===item.payload)?[...items]:[...items,item];
}
export function readLocal<T>(key:string,empty:T):T{
  try{return JSON.parse(localStorage.getItem(key)??'null')??empty;}catch{return empty;}
}
export function saveLocal(key:string,value:unknown){
  try{if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}
}

export function editMarkdown(text:string,start:number,end:number,key:string,mod:boolean,shift:boolean){
  const selected=text.slice(start,end);
  const replace=(content:string,from=start,to=end,cursor=from+content.length,until=cursor)=>({text:text.slice(0,from)+content+text.slice(to),start:cursor,end:until});
  const marker=mod?({b:'**',i:'_',e:'`'} as Record<string,string>)[key]:undefined;
  if(marker)return replace(marker+selected+marker,start,end,start+marker.length,end+marker.length);
  const line=text.lastIndexOf('\n',start-1)+1;
  if(key==='Tab'&&!mod&&(selected||text.slice(line,start).match(/^\s*(?:[-*+]|\d+\.)\s/))){
    const result=text.slice(line,end).split('\n').map(s=>shift?s.replace(/^( {1,2}|\t)/,''):'  '+s).join('\n');
    return replace(result,line,end,selected?line:line+result.length,line+result.length);
  }
  if(key==='Enter'&&!mod&&start===end){
    const prefix=text.slice(line,start);
    const match=/^(\s*(?:> ?)*)([-*+] |(\d+)\. )?(\[[ xX]\] )?/.exec(prefix);
    if(!match||(!match[2]&&!match[1]?.includes('>')))return;
    if(prefix===match[0])return replace('',line,start);
    return replace('\n'+match[1]+(match[3]?String(Number(match[3])+1)+'. ':match[2]??'')+(match[4]?'[ ] ':''));
  }
}
export const droppedFiles=new Map<string,File[]>();
/** Insert dictated text at the selection, with a space on either side when needed. */
export function insertSpoken(value:string,start:number,end:number,spoken:string){
  const before=value.slice(0,start),after=value.slice(end);
  const lead=before&&!/\s$/.test(before)?' ':'';
  const trail=after&&!/^\s/.test(after)?' ':'';
  const head=before+lead+spoken;
  return {text:head+trail+after,cursor:head.length};
}
