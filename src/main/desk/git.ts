import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadDocument } from './files';
import type { GitAction, Repository } from '@shared/desk';
const run=promisify(execFile);
/** `turns`: this thread's turn snapshots in this checkout (see turns.ts), for the `turn` diff source. */
export async function repository(root:string,cmd:GitAction,turns:readonly {id:string;label:string;base:string}[]=[]):Promise<Repository> {
  const git=async (...args:string[])=>{
    const {stdout,stderr}=await run('git',['--literal-pathspecs',...args],{cwd:root,timeout:60000,maxBuffer:4*1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
    return stdout||stderr;
  };
  if(cmd.op==='init') return {output:await git('init')};
  const scripts=await loadDocument(root,'package.json').then(({text})=>Object.keys((JSON.parse(text) as {scripts?:object}).scripts??{}).filter(s=>/^[a-zA-Z0-9_:.-]+$/.test(s)&&!s.startsWith('-'))).catch(()=>[]);
  const prefix=await git('rev-parse','--show-prefix').catch(()=>null);
  if(prefix===null && cmd.op==='info') return {output:'No Git repository',scripts};
  if(prefix===null||prefix.trim()) throw new Error('Open the repository root for Git actions');
  if(cmd.op==='info'){
    const [branch,refs,log,status,remotes]=await Promise.all([git('status','--short','--branch','--untracked-files=no'),git('branch','-a','--format=%(refname:short)'),git('log','-50','--oneline').catch(()=>''),git('status','--porcelain=v1','-z','--no-renames','-uall'),git('remote').catch(()=>'')]);
    return {output:'',scripts,remotes:remotes.split('\n').map(r=>r.trim()).filter(Boolean),branch:branch.split('\n')[0]!.slice(3),branches:refs.split('\n').filter(Boolean),commits:log.split('\n').filter(Boolean),files:status.split('\0').filter(Boolean).map(s=>({status:s.slice(0,2),path:s.slice(3)})),turns:turns.map(({id,label})=>({id,label}))};
  }
  if(cmd.op==='stage'||cmd.op==='unstage'){
    if(cmd.path.startsWith('/')||cmd.path.split('/').includes('..')) throw new Error('Invalid path');
    return {output:await git(...(cmd.op==='stage'?['add']:['reset','-q']),'--',cmd.path)};
  }
  if(cmd.op==='diff'){
    const flags=['--no-ext-diff','--no-textconv','--no-color',...(cmd.ignoreSpace?['-w']:[])];
    if(cmd.source==='commit'||cmd.source==='branch'){
      if(!cmd.ref) throw new Error('Select a reference');
      const hash=(await git('rev-parse','--verify','--end-of-options',cmd.ref+'^{commit}')).trim();
      return {output:await git(...(cmd.source==='commit'?['show','--format=']:['diff']),...flags,cmd.source==='branch'?hash+'...HEAD':hash,'--')};
    }
    if(cmd.source==='turn'){
      // Latest turn unless one is chosen; the base is a recorded commit, not renderer input.
      const turn=cmd.ref?turns.find(t=>t.id===cmd.ref):turns.at(-1);
      if(!turn) throw new Error('No turn snapshot in this checkout yet');
      const hash=(await git('rev-parse','--verify','--end-of-options',turn.base+'^{commit}')).trim();
      return {output:await git('diff',...flags,hash,'--')};
    }
    return {output:await git('diff',...flags,...(cmd.source==='staged'?['--cached']:[]),'--')};
  }
  if(cmd.op==='commit') return {output:await git('commit','-m',cmd.message)};
  if(cmd.op==='branch'||cmd.op==='switch') return {output:await git('switch',...(cmd.op==='branch'?['-c']:[]),cmd.ref)};
  if(cmd.op==='push') return {output:await git('push','--set-upstream','origin','HEAD')};
  if(cmd.op==='pull') return {output:await git('pull','--ff-only')};
  return {output:await git('fetch')};
}
