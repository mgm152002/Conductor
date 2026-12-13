import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import { Plus, Trash2, TextQuote, Search, Globe, Play } from 'lucide-react';
import type { ShellInfo, TerminalAction } from '@shared/desk';
import { errorText, insertContext, Tool } from './controls';
import { MenuSelect } from '../ui/MenuSelect';
import { usePreferences } from '../../stores/preferences';

export default function TerminalDrawer({taskId,preview,preferred}:{preferred:string;taskId:string;preview:(url:string)=>void}){
  const node=useRef<HTMLDivElement>(null);
  const [sessions,setSessions]=useState<ShellInfo[]>([]);
  const [id,choose]=useState('');
  const [error,fail]=useState('');
  const [scripts,setScripts]=useState<string[]>([]);
  const [search,setSearch]=useState(false);
  const terminal=useRef<Terminal|null>(null);
  const finder=useRef<SearchAddon|null>(null);
  const shell=usePreferences(s=>s.shell);
  const palette=usePreferences(s=>s.overrides);
  const active=sessions.find(s=>s.id===id);
  const starting=useRef(false);
  async function start(script?:string){
    if(starting.current)return;
    starting.current=true;
    try{
      const r=await window.conductor.desk.terminal(taskId,{op:'start',shell,cols:80,rows:24});
      const next=r.sessions.at(-1)!.id;
      setSessions(r.sessions);choose(next);fail('');
      if(script)await window.conductor.desk.terminal(taskId,{op:'write',id:next,data:'npm run '+script+'\r'});
    }catch(e){fail(errorText(e));}finally{starting.current=false;}
  }
  useEffect(()=>{
    let alive=true;
    void window.conductor.desk.git(taskId,{op:'info'}).then(r=>setScripts(r.scripts??[])).catch(()=>{});
    void window.conductor.desk.terminal(taskId,{op:'list'}).then(r=>{
      if(!alive)return;
      if(!r.sessions.length)void start();
      else {setSessions(r.sessions);choose(r.sessions.find(s=>s.id===preferred)?.id??r.sessions[0]!.id);}
    }).catch(e=>fail(errorText(e)));
    return ()=>{alive=false;};
    // A shell change is used only for new sessions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[taskId,preferred]);
  useEffect(()=>{
    if(!node.current||!id)return;
    const term=new Terminal({fontSize:12,fontFamily:'Menlo, monospace',cursorBlink:true,scrollback:10000,theme:{background:'#111216',foreground:'#e2e4e9'}});
    terminal.current=term;
    const fit=new FitAddon(),find=new SearchAddon();
    term.loadAddon(fit);term.loadAddon(find);finder.current=find;
    term.open(node.current);
    let alive=true,offset=0,timer=0,previous='';
    const send=(action:TerminalAction)=>window.conductor.desk.terminal(taskId,action);
    term.onData(data=>{void send({op:'write',id,data}).catch(e=>fail(errorText(e)));});
    term.onResize(({cols,rows})=>{void send({op:'size',id,cols,rows}).catch(e=>fail(errorText(e)));});
    const observer=new ResizeObserver(()=>{if(node.current?.clientWidth)fit.fit();});
    observer.observe(node.current);
    fit.fit();term.focus();
    async function read(){
      try{
        const r=await send({op:'read',id,offset});
        if(!alive)return;
        if(r.data)term.write(r.data);
        offset=r.offset??offset;
        const fingerprint=JSON.stringify(r.sessions);
        if(previous!==fingerprint){previous=fingerprint;setSessions(r.sessions);}
        const exit=r.sessions.find(s=>s.id===id)?.exit;
        if(exit!==undefined){term.writeln('\r\n[Process exited '+exit+']');return;}
        timer=window.setTimeout(read,r.data?24:100);
      }catch(e){if(alive)fail(errorText(e));}
    }
    void read();
    return ()=>{alive=false;clearTimeout(timer);observer.disconnect();term.dispose();terminal.current=null;finder.current=null;};
  },[taskId,id]);
  useEffect(()=>{
    function paint(){
      if(!terminal.current)return;
      const css=getComputedStyle(document.documentElement);
      const value=(name:string)=>css.getPropertyValue('--app-theme-terminal-'+name).trim();
      terminal.current.options.theme={background:value('background'),foreground:value('foreground'),cursor:value('cursor'),selectionBackground:value('selection-background')};
    }
    const observer=new MutationObserver(paint);observer.observe(document.documentElement,{attributes:true,attributeFilter:['style','class']});paint();
    return ()=>observer.disconnect();
  },[id,palette]);
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="desk-bar">
      {sessions.map((s,i)=><button type="button" key={s.id} aria-pressed={s.id===id} onClick={()=>choose(s.id)}>{s.name} {i+1}{s.exit!==undefined?' · exited':''}</button>)}
      <Tool label="New shell" icon={Plus} click={()=>void start()}/>
      <Tool label="End shell" icon={Trash2} disabled={!id} click={()=>void window.conductor.desk.terminal(taskId,{op:'kill',id}).then(r=>{setSessions(r.sessions);choose(r.sessions.at(-1)?.id??'');}).catch(e=>fail(errorText(e)))}/>
      {scripts.length>0&&<MenuSelect label="Run project script in new shell" value="" onChange={v=>{if(v)void start(v);}} options={[{value:'',label:'Run script',mark:<Play size={11.5}/>,disabled:true},...scripts.map(s=>({value:s,label:s}))]}/>}
      {active?.links.map(url=><Tool key={url} icon={Globe} label={url} click={()=>preview(url)}>:{url.split(':').at(-1)}</Tool>)}
      <span className="flex-1"/>
      {search&&<input autoFocus className="w-40" placeholder="Find output…" onKeyDown={e=>{if(e.key==='Enter')finder.current?.findNext(e.currentTarget.value);if(e.key==='Escape')setSearch(false);}}/>}
      <Tool label="Find in terminal" icon={Search} active={search} click={()=>setSearch(!search)}/>
      <Tool label="Quote terminal selection" icon={TextQuote} click={()=>{const text=terminal.current?.getSelection(); if(text){insertContext({kind:'terminal',label:'Terminal · '+(active?.name??'shell'),payload:'Terminal output:\n~~~\n'+text+'\n~~~',source:{terminal:id}});fail('');}else fail('Select terminal output to quote it.');}}/>
    </div>
    {error&&<button type="button" role="alert" className="border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-left text-xs text-foreground" onClick={()=>fail('')}>{error}</button>}
    <div ref={node} className="min-h-0 flex-1 overflow-hidden bg-(--app-theme-terminal-background) px-2 py-1"/>
  </div>;
}
