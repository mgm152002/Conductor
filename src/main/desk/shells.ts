import {listeners} from './servers';
import { childEnv } from '../catalog/search-path';
import { randomUUID } from 'node:crypto';
import { spawn, type IPty } from 'node-pty';
import type { ShellInfo, TerminalAction, TerminalReply } from '@shared/desk';

interface Session { scope:string; pty:IPty; info:ShellInfo; buffer:string; end:number }
export class Shells {
  private sessions=new Map<string,Session>();
  close(scope?:string){
    for(const [id,s] of this.sessions) if(!scope||s.scope===scope){
      this.sessions.delete(id);
      if(s.info.exit===undefined) s.pty.kill();
    }
  }
  /** `agents`: PIDs of the thread's running agent CLIs, whose descendants are scanned too. */
  async servers(scope:string,stop?:{session:string;pid:number;port:number},agents:readonly number[]=[]){
    const shells=[...this.sessions.values()].filter(s=>s.scope===scope&&s.info.exit===undefined).map(s=>({id:s.info.id,pid:s.pty.pid,links:s.info.links}));
    const rows=await listeners(shells,agents);
    if(stop){
      // Only a PID found by this fresh scan, as a descendant of this thread's
      // terminals or agents, is ever signalled.
      const row=rows.find(s=>s.session===stop.session&&s.port===stop.port&&s.pid===stop.pid);
      if(!row)throw new Error('That server is no longer running.');
      if(row.foreground)this.handle(scope,'',{op:'write',id:row.session,data:'\x03'});
      else process.kill(row.pid,'SIGTERM');
    }
    return rows;
  }
  handle(scope:string,cwd:string,action:TerminalAction):TerminalReply {
    const list=()=>[...this.sessions.values()].filter(s=>s.scope===scope).map(s=>s.info);
    if(action.op==='start'){
      if(this.sessions.size>=32) throw new Error('Close an unused terminal before starting another');
      const shell=action.shell==='default'?(process.env.SHELL||'/bin/sh'):'/bin/'+action.shell;
      const id=randomUUID();
      const pty=spawn(shell,['-l'],{cwd,cols:action.cols,rows:action.rows,name:'xterm-256color',env:{...childEnv(),TERM:'xterm-256color',COLORTERM:'truecolor'}});
      const s:Session={scope,pty,info:{id,name:shell.split('/').pop()||shell,links:[]},buffer:'',end:0};
      this.sessions.set(id,s);
      pty.onData(data=>{
        s.buffer=(s.buffer+data).slice(-1024*1024);
        s.end+=data.length;
        const links=s.buffer.slice(-2048).match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}\b/g);
        if(links) s.info.links=[...new Set([...s.info.links,...links])].slice(-5);
      });
      pty.onExit(({exitCode})=>{s.info.exit=exitCode;});
    } else if(action.op!=='list'){
      const s=this.sessions.get(action.id);
      if(!s||s.scope!==scope) throw new Error('Terminal closed');
      if(action.op==='read') return {sessions:list(),data:s.buffer.slice(Math.max(0,s.buffer.length+action.offset-s.end)),offset:s.end};
      if(action.op==='kill'){
        this.sessions.delete(action.id);
        if(s.info.exit===undefined) s.pty.kill();
      } else if(s.info.exit===undefined){
        if(action.op==='write') s.pty.write(action.data);
        else s.pty.resize(action.cols,action.rows);
      }
    }
    return {sessions:list()};
  }
}
