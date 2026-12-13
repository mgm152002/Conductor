import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readdir,realpath,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,join,sep} from 'node:path';
import type {SessionEntry} from '@shared/desk';
import {redact} from '../ipc/redaction';

type Source=SessionEntry['source'];
const maxBytes=6*1024*1024;
// Import only human dialogue and visible replies. Tool inputs, reasoning,
// environment context and provider session identifiers stay on disk.
export function dialogue(raw:string,source:Source){
  const turns:string[]=[];
  for(const line of raw.split('\n')){
    if(!line||line.length>1024*1024)continue;
    try{
      const row=JSON.parse(line);
      if(source==='Codex'&&(row.type!=='response_item'||row.payload?.type!=='message'))continue;
      if(source==='Claude'&&(!['user','assistant'].includes(row.type)||row.isMeta||row.isSidechain))continue;
      if(source==='Pi'&&row.type!=='message')continue;
      const message=source==='Codex'?row.payload:row.message;
      const role=message?.role;
      if(role!=='user'&&role!=='assistant')continue;
      const value=message.content;
      const text=typeof value==='string'?value:Array.isArray(value)?value.flatMap(part=>['input_text','output_text','text'].includes(part?.type)&&typeof part.text==='string'?[part.text]:[]).join('\n'):'';
      if(!text.trim()||/^\s*<(environment_context|permissions instructions|system-reminder|local-command-|command-name)/i.test(text)||text.startsWith('# AGENTS.md instructions'))continue;
      turns.push('## '+(role==='user'?'User':source)+'\n\n'+(redact(text.trim()) as string));
    }catch{continue;}
  }
  return turns.join('\n\n').slice(-40000);
}
export class SessionHistory{
 private files=new Map<string,{path:string;base:string;entry:SessionEntry}>();
 constructor(private home=homedir()){}
 async recent(){
   const found:{path:string;base:string;entry:SessionEntry}[]=[];
   async function scan(source:Source,base:string,dir:string,depth:number){
     const entries=await readdir(dir,{withFileTypes:true}).catch(()=>[]);
     for(const e of entries.sort((a,b)=>b.name.localeCompare(a.name)).slice(0,400)){
       const path=join(dir,e.name);
       if(depth>0&&e.isDirectory()){await scan(source,base,path,depth-1);continue;}
       if(!e.isFile()||!e.name.endsWith('.jsonl')||e.name.startsWith('agent-'))continue;
       const info=await stat(path).catch(()=>undefined);
       if(!info?.size)continue;
       const entry={id:randomUUID(),source,label:source==='Codex'?e.name.slice(8,27):basename(dir)+' · '+e.name.slice(0,12),updated:info.mtimeMs};
       found.push({path,base,entry});
     }
   }
   await Promise.all(([
     ['Codex','.codex/sessions',3],['Claude','.claude/projects',1],['Pi','.pi/agent/sessions',1]
   ] as const).map(async([source,folder,depth])=>{
     const base=await realpath(join(this.home,folder)).catch(()=>undefined);
     if(base)await scan(source,base,base,depth);
   }));
   const recent=found.sort((a,b)=>b.entry.updated-a.entry.updated).slice(0,80);
   this.files=new Map(recent.map(row=>[row.entry.id,row]));
   return recent.map(r=>r.entry);
 }
 async read(id:string){
   const file=this.files.get(id);
   if(!file||!file.path.startsWith(file.base+sep)||await realpath(file.path)!==file.path)throw new Error('Refresh the conversation list.');
   const handle=await open(file.path,constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK);
   try{
     const info=await handle.stat();
     if(!info.isFile())throw new Error('Session unavailable');
     const bytes=Buffer.alloc(Math.min(maxBytes,info.size));
     await handle.read(bytes,0,bytes.length,info.size-bytes.length);
     const text=dialogue(bytes.toString('utf8'),file.entry.source);
     if(!text)throw new Error('No readable messages in this session.');
     return text;
   }finally{await handle.close();}
 }
}
