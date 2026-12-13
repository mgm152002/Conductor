import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {DevelopmentServer} from '@shared/desk';
import {HELPER,parsePs,processFamily} from '../adapters/background-jobs';

const run=promisify(execFile);
export function descendants(parent:number,processes:string){
 const rows=processes.trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number));
 const found=new Map<number,boolean>();
 const group=rows.find(([pid])=>pid===parent)?.[3];
 const pending=[parent];
 while(pending.length){
   const pid=pending.pop()!;
   for(const [child,ppid,pgid] of rows){
     if(!child||ppid!==pid||found.has(child)||child===parent)continue;
     found.set(child,!!group&&group>0&&pgid===group);
     pending.push(child);
   }
 }
 return found;
}

/** Listening TCP sockets owned by any of `pids`: [pid, command name, port]. */
async function sockets(pids:Iterable<number>){
 const list=[...pids];
 if(!list.length)return [];
 const out=await run('lsof',['-nP','-a','-p',list.join(','),'-iTCP','-sTCP:LISTEN','-Fpcn'],{timeout:2500}).catch(()=>undefined);
 const rows:[number,string,number][]=[];
 let pid=0,name='';
 for(const line of out?.stdout.split('\n')??[]){
   if(line.startsWith('p'))pid=Number(line.slice(1));
   if(line.startsWith('c'))name=line.slice(1);
   const port=/^n(?:\*|127\.0\.0\.1|\[::1\]|\[::\]):(\d+)$/.exec(line)?.[1];
   if(port)rows.push([pid,name,Number(port)]);
 }
 return rows;
}

/**
 * Servers started in this thread: from its terminals (foreground or not) and,
 * with `agents`, from descendants of the thread's running agent CLIs (their
 * own MCP and language-server helpers excluded). Only PIDs found here may be
 * stopped, so callers rescan before stopping.
 */
export async function listeners(shells:{id:string;pid:number;links:string[]}[],agents:readonly number[]=[]){
 if(!shells.length&&!agents.length)return [];
 // Query only sockets owned by descendants of this thread's own PTYs and agents.
 const servers:DevelopmentServer[]=[];
 if(shells.length){
   const ps=await run('ps',['-ax','-o','pid=,ppid=,pgid=,tpgid='],{timeout:2000});
   for(const shell of shells){
     const children=descendants(shell.pid,ps.stdout);
     for(const [pid,name,port] of await sockets(children.keys())){
       if(!children.has(pid)||servers.some(s=>s.port===port&&s.session===shell.id))continue;
       const secure=shell.links.some(link=>link.startsWith('https:')&&link.endsWith(':'+port));
       servers.push({port,pid,name,url:(secure?'https':'http')+'://localhost:'+port,session:shell.id,foreground:children.get(pid)!});
     }
   }
 }
 if(agents.length){
   const table=parsePs((await run('ps',['-axo','pid=,ppid=,pgid=,command='],{timeout:2000,maxBuffer:16*1024*1024})).stdout);
   const command=new Map(table.map(row=>[row.pid,row.command]));
   const family=new Set<number>();
   for(const root of agents)if(command.has(root))for(const pid of processFamily(root,table))if(!HELPER.test(command.get(pid)??''))family.add(pid);
   for(const [pid,name,port] of await sockets(family)){
     if(!family.has(pid)||servers.some(s=>s.port===port))continue;
     servers.push({port,pid,name,url:'http://localhost:'+port,session:'agent',foreground:false,agent:true});
   }
 }
 return servers;
}
