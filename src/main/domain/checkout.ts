import { createHash } from 'node:crypto';
import { existsSync,realpathSync } from 'node:fs';
import { basename,dirname,join } from 'node:path';
import type { IpcMainInvokeEvent,WebContents } from 'electron';
import type { Store } from '../db/types';
import { checkedTreePath,git,registeredBranch,worktreeBranch,type WorktreeInfo } from './worktree';
import { recreateThreadRepositories,repositoriesForRoot,threadRepositoriesStatus } from './multi-repo';

export const checkoutId=(path:string)=>createHash('sha256').update(realpathSync(path)).digest('hex');
export async function checkouts(root:string){
  const list=await git(root,['worktree','list','--porcelain','-z']);
  if(list.code!==0)throw new Error('Cannot list this repository’s worktrees');
  const primary=realpathSync(root);
  return list.stdout.split('\0\0').flatMap(record=>{
    const fields=record.split('\0');
    const path=fields[0]?.slice('worktree '.length);
    if(!path||fields.includes('bare')||!existsSync(path)||realpathSync(path)!==path)return [];
    const branch=fields.find(f=>f.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length)??'Detached HEAD';
    return [{id:checkoutId(path),path,branch,primary:path===primary}];
  });
}

// A renderer can choose only a checkout previously listed for this project by
// its own trusted desktop window. In-process bridge calls have no sender.
const offers=new WeakMap<WebContents,Map<string,Set<string>>>();
export async function offerCheckouts(sender:WebContents,workspace:string,root:string){
  const rows=await checkouts(root);
  const projects=offers.get(sender)??new Map<string,Set<string>>();
  projects.set(workspace,new Set(rows.map(row=>row.id)));
  offers.set(sender,projects);
  return rows;
}
export function authorizeCheckout(event:IpcMainInvokeEvent,workspace:string,id:string){
  if(!event.sender||event.senderFrame!==event.sender.mainFrame||!offers.get(event.sender)?.get(workspace)?.has(id))throw new Error('Choose a checkout in the local project first.');
}
export function sharedCheckout(store:Store,key:string){
  const row=store.db.prepare("SELECT json_extract(run_options,'$.sharedCheckout') AS choice FROM tasks WHERE id=?").get(key) as {choice:string|null}|undefined;
  return row?.choice??undefined;
}
export async function resolveShared(root:string,id:string){
  const match=(await checkouts(root)).find(c=>c.id===id);
  if(!match)throw new Error('The chosen checkout is missing. Restore the registered worktree before continuing.');
  return {path:match.path,branch:await registeredBranch(root,match.path),shared:true,primary:match.primary};
}
export async function existingCheckout(store:Store,root:string,key:string){
  const choice=sharedCheckout(store,key);
  if(choice)return resolveShared(root,choice);
  if(repositoriesForRoot(store,root).length){
    // Multi-repository project: the thread folder holds one worktree per
    // repository. Threads from before the repositories were listed ran in place.
    const folder=checkedTreePath(root,key);
    return existsSync(folder)?{path:folder,branch:worktreeBranch(key),shared:false,primary:false}:{path:root,branch:undefined,shared:false,primary:true};
  }
  const path=checkedTreePath(root,key);
  if(existsSync(path))return {path,branch:await registeredBranch(root,path),shared:false,primary:false};
  // Only unversioned folders and repositories with no commits run in place.
  const head=await git(root,['rev-parse','--verify','--quiet','HEAD']);
  if(head.code===0||head.code!==1&&!head.stderr.includes('not a git repository'))throw new Error('This thread has no available worktree. Restore it or retry the task before opening its files.');
  return {path:root,branch:undefined,shared:false,primary:true};
}

// Recovery for a thread whose isolated worktree folder was deleted outside
// Conductor. Git still lists the folder as a (prunable) worktree with the
// branch it had, so the folder can be recreated on that branch.
async function staleRecord(root:string,path:string){
  const list=await git(root,['worktree','list','--porcelain','-z']);
  if(list.code!==0)return undefined;
  const parent=existsSync(dirname(root))?join(realpathSync(dirname(root)),'.conductor-worktrees',basename(path)):path;
  for(const record of list.stdout.split('\0\0')){
    const fields=record.split('\0');
    const at=fields[0]?.slice('worktree '.length);
    if(at!==path&&at!==parent)continue;
    return {branch:fields.find(f=>f.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length),head:fields.find(f=>f.startsWith('HEAD '))?.slice(5)};
  }
  return undefined;
}
const hasBranch=async(root:string,branch:string)=>(await git(root,['rev-parse','--verify','--quiet','refs/heads/'+branch])).code===0;

export interface WorktreeStatus {isolated:boolean;missing:boolean;branch?:string}
/** Whether the thread's own worktree should exist but its folder is gone. */
export async function worktreeStatus(store:Store,root:string,key:string):Promise<WorktreeStatus>{
  if(sharedCheckout(store,key))return {isolated:false,missing:false};
  const repos=repositoriesForRoot(store,root);
  if(repos.length)return threadRepositoriesStatus(root,key,repos);
  const head=await git(root,['rev-parse','--verify','--quiet','HEAD']).catch(()=>null);
  if(!head||head.code!==0)return {isolated:false,missing:false};
  const path=checkedTreePath(root,key);
  if(existsSync(path))return {isolated:true,missing:false};
  const record=await staleRecord(root,path);
  const branch=record?.branch??worktreeBranch(key);
  // Before the first turn there is no branch yet: nothing is missing.
  return {isolated:true,missing:!!record||await hasBranch(root,branch),branch};
}

/**
 * Recreate a missing thread worktree at the same place: on the branch it had
 * (or the thread branch) when that branch still exists, otherwise on a new
 * thread branch from the commit it was at, the thread's starting commit, or HEAD.
 */
export async function recreateWorktree(store:Store,root:string,key:string,startCommit?:string):Promise<WorktreeInfo>{
  if(sharedCheckout(store,key))throw new Error('This thread uses a shared checkout. Restore that checkout instead.');
  const repos=repositoriesForRoot(store,root);
  if(repos.length)return recreateThreadRepositories(root,key,repos);
  const path=checkedTreePath(root,key);
  if(existsSync(path))throw new Error('The thread worktree already exists.');
  const record=await staleRecord(root,path);
  const pruned=await git(root,['worktree','prune']);
  if(pruned.code!==0)throw new Error(pruned.stderr.trim()||'Could not clean up the missing worktree');
  const own=worktreeBranch(key);
  const commit=/^[a-f0-9]{40}$|^[a-f0-9]{64}$/;
  const base=[record?.head,startCommit].find((c):c is string=>c!==undefined&&commit.test(c))??'HEAD';
  const existing=record?.branch&&await hasBranch(root,record.branch)?record.branch:await hasBranch(root,own)?own:undefined;
  const verified=base==='HEAD'||(await git(root,['rev-parse','--verify','--quiet',base+'^{commit}'])).code===0?base:'HEAD';
  const added=existing?await git(root,['worktree','add',path,existing]):await git(root,['worktree','add','-b',own,path,verified]);
  if(added.code!==0)throw new Error(added.stderr.trim()||'Could not recreate the thread worktree');
  return {path,branch:existing??own,isRepository:true,created:true};
}
