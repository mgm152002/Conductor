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
 // Single `ps` snapshot + single `lsof` scan across all shells and agents.
 const psOut=(await run('ps',['-axo','pid=,ppid=,pgid=,tpgid=,command='],{timeout:2000,maxBuffer:16*1024*1024})).stdout;
 const byParent=new Map<number,{pid:number;pgid:number}[]>();
 const tpgidByPid=new Map<number,number>();
 const table:ReturnType<typeof parsePs>=[];
 for(const line of psOut.split('\n')){
   const match=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/.exec(line);
   if(!match)continue;
   const pid=Number(match[1]),ppid=Number(match[2]),pgid=Number(match[3]),tpgid=Number(match[4]),command=match[5]!.trim();
   tpgidByPid.set(pid,tpgid);
   const kids=byParent.get(ppid);
   if(kids)kids.push({pid,pgid});else byParent.set(ppid,[{pid,pgid}]);
   if(agents.length)table.push({pid,ppid,pgid,command});
 }
 const shellOwners=new Map<number,{shell:{id:string;pid:number;links:string[]};foreground:boolean}>();
 const allPids=new Set<number>();
 for(const shell of shells){
   const group=tpgidByPid.get(shell.pid);
   const visited=new Set<number>();
   const stack=[shell.pid];
   while(stack.length){
     const cur=stack.pop()!;
     for(const {pid,pgid} of byParent.get(cur)??[]){
       if(!pid||pid===shell.pid||visited.has(pid))continue;
       visited.add(pid);
       stack.push(pid);
       allPids.add(pid);
       if(!shellOwners.has(pid))shellOwners.set(pid,{shell,foreground:!!group&&group>0&&pgid===group});
     }
   }
 }
 const agentFamily=new Set<number>();
 if(agents.length){
   const command=new Map(table.map(row=>[row.pid,row.command]));
   for(const root of agents)if(command.has(root))for(const pid of processFamily(root,table))if(!HELPER.test(command.get(pid)??'')){agentFamily.add(pid);allPids.add(pid);}
 }
 const servers:DevelopmentServer[]=[];
 const listening=await sockets(allPids);
 for(const [pid,name,port] of listening){
   const owned=shellOwners.get(pid);
   if(owned){
     if(servers.some(s=>s.port===port&&s.session===owned.shell.id))continue;
     const secure=owned.shell.links.some(link=>link.startsWith('https:')&&link.endsWith(':'+port));
     servers.push({port,pid,name,url:(secure?'https':'http')+'://localhost:'+port,session:owned.shell.id,foreground:owned.foreground});
   }
 }
 for(const [pid,name,port] of listening){
   if(!agentFamily.has(pid)||servers.some(s=>s.port===port))continue;
   servers.push({port,pid,name,url:'http://localhost:'+port,session:'agent',foreground:false,agent:true});
 }
 return servers;
}
