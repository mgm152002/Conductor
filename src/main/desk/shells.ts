import {listeners} from './servers';
import { childEnv } from '../catalog/search-path';
import { randomUUID } from 'node:crypto';
import { spawn, type IPty } from 'node-pty';
import type { ShellInfo, TerminalAction, TerminalReply } from '@shared/desk';

const MAX_BUFFER_CHARS = 1024 * 1024;
const PUSH_COALESCE_MS = 16;

export interface TerminalPushEvent {
  scope: string;
  id: string;
  data: string;
  offset: number;
  sessions: ShellInfo[];
  exit?: number;
}

interface Session {
  scope: string;
  pty: IPty;
  info: ShellInfo;
  chunks: string[];
  buffered: number;
  end: number;
  tail: string;
  pendingData: string;
  flushTimer: ReturnType<typeof setTimeout> | undefined;
}

export class Shells {
  private sessions=new Map<string,Session>();
  constructor(private readonly onEvent?: (event: TerminalPushEvent) => void) {}
  private listFor(scope: string): ShellInfo[] {
    return [...this.sessions.values()].filter(s=>s.scope===scope).map(s=>s.info);
  }
  private flushSession(id: string, s: Session, exit?: number): void {
    if (s.flushTimer !== undefined) {
      clearTimeout(s.flushTimer);
      s.flushTimer = undefined;
    }
    const data = s.pendingData;
    s.pendingData = '';
    if (!data && exit === undefined) return;
    this.onEvent?.({
      scope: s.scope,
      id,
      data,
      offset: s.end,
      sessions: this.listFor(s.scope),
      ...(exit !== undefined ? { exit } : {}),
    });
  }
  close(scope?:string){
    for(const [id,s] of this.sessions) if(!scope||s.scope===scope){
      if(s.flushTimer!==undefined) clearTimeout(s.flushTimer);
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
    const list=()=>this.listFor(scope);
    if(action.op==='start'){
      if(this.sessions.size>=32) throw new Error('Close an unused terminal before starting another');
      const shell=action.shell==='default'?(process.env.SHELL||'/bin/sh'):'/bin/'+action.shell;
      const id=randomUUID();
      const pty=spawn(shell,['-l'],{cwd,cols:action.cols,rows:action.rows,name:'xterm-256color',env:{...childEnv(),TERM:'xterm-256color',COLORTERM:'truecolor'}});
      const s:Session={scope,pty,info:{id,name:shell.split('/').pop()||shell,links:[]},chunks:[],buffered:0,end:0,tail:'',pendingData:'',flushTimer:undefined};
      this.sessions.set(id,s);
      pty.onData(data=>{
        // O(1) chunk ring buffer instead of copying a 1 MiB string on every chunk.
        s.chunks.push(data);
        s.buffered += data.length;
        s.end += data.length;
        while (s.buffered > MAX_BUFFER_CHARS && s.chunks.length > 1) {
          const dropped = s.chunks.shift()!;
          s.buffered -= dropped.length;
        }
        if (s.buffered > MAX_BUFFER_CHARS && s.chunks.length === 1) {
          s.chunks[0] = s.chunks[0]!.slice(-MAX_BUFFER_CHARS);
          s.buffered = s.chunks[0]!.length;
        }
        s.tail = (s.tail + data).slice(-2048);
        const links=s.tail.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}\b/g);
        if(links) s.info.links=[...new Set([...s.info.links,...links])].slice(-5);
        if (this.onEvent !== undefined) {
          s.pendingData += data;
          if (s.flushTimer === undefined) {
            s.flushTimer = setTimeout(() => { this.flushSession(id, s); }, PUSH_COALESCE_MS);
          }
        }
      });
      pty.onExit(({exitCode})=>{
        s.info.exit=exitCode;
        this.flushSession(id, s, exitCode);
      });
    } else if(action.op!=='list'){
      const s=this.sessions.get(action.id);
      if(!s||s.scope!==scope) throw new Error('Terminal closed');
      if(action.op==='read'){
        const startOffset = s.end - s.buffered;
        const from = Math.max(0, action.offset - startOffset);
        const data = from >= s.buffered ? '' : s.chunks.join('').slice(from);
        return {sessions:list(),data,offset:s.end};
      }
      if(action.op==='kill'){
        if(s.flushTimer!==undefined) clearTimeout(s.flushTimer);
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
