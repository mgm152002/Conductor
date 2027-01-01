import {mkdtemp,mkdir,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {desktopCapturer,shell,systemPreferences} from 'electron';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { freemem, totalmem, loadavg } from 'node:os';
import { app, dialog, powerSaveBlocker, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { writeFile } from 'node:fs/promises';
import { accountAdapterId } from '@shared/agent-accounts';
import { runMaintenance } from '../diagnostics/maintenance';
import { createZip } from '../diagnostics/zip';
import { diagnosticsEntries } from '../diagnostics/bundle';
import { collectDiagnostics } from '../diagnostics/collect';
import { DESK } from '@shared/desk';
import type { AppServices } from '../bootstrap';
import {existingCheckout,offerCheckouts} from '../domain/checkout';
import {recreateWorktree,worktreeStatus} from '../domain/checkout';
import {loadRepoConfig,runWorktreeSetup} from '../domain/repo-config';
import {moveThread} from '../domain/thread-move';
import {turnSnapshots} from './turns';
import { listFiles, loadDocument, saveDocument, within } from './files';
import { repository } from './git';
import { CloneJobs } from './clone-jobs';
import { addRepository,projectRepositories,removeRepository,repositoriesForRoot,syncDetectedRepositories,threadRepoPath } from '../domain/multi-repo';
import { Previews } from './preview';
import { SessionHistory } from './history';
import { Shells } from './shells';
import {
  SCREEN_RECORDING_SETTINGS_URL,
  formatScreenRecordingDeniedError,
  readBundleIdentifier,
  resetScreenCapturePermission,
} from './screen-permission';

export function registerDesk(services:AppServices,getWindows:()=>BrowserWindow[],switchWindow:(source:BrowserWindow,taskId:string)=>void) {
  const {router,orchestrator,workspaces,store}=services;
  const windows=new Map<BrowserWindow,{previews:Previews;shells:Shells;history:SessionHistory;blocker?:number}>();
  const local={localOnly:true};
  const check=(event:IpcMainInvokeEvent)=>{
    const win=getWindows().find(w=>!w.isDestroyed()&&w.webContents===event.sender);
    if(!win||event.senderFrame!==win.webContents.mainFrame)throw new Error('Local desktop required');
    let tools=windows.get(win);
    if(!tools){
      const state={history:new SessionHistory(),previews:new Previews(win),shells:new Shells((event)=>{
        if(!win.isDestroyed())router.emit(win.webContents,'desk.terminal.data',event);
      })};
      tools=state;
      windows.set(win,state);
      win.webContents.on('did-start-loading',()=>state.previews.close());
      win.once('closed',()=>{
        state.previews.close();state.shells.close();
        const blocker=windows.get(win)?.blocker;
        if(blocker!==undefined)powerSaveBlocker.stop(blocker);
        windows.delete(win);
      });
    }
    return {win,tools};
  };
  router.handle('desk.screenshot',DESK['desk.screenshot'],async(e,i)=>{
    check(e);
    let root:string|undefined;
    if('taskId' in i&&i.taskId){
      try{root=(await context(e,i.taskId)).root;}catch{/* Absolute paths under allowed roots do not require a task checkout. */}
    }
    return services.screenshots.read(i,root);
  },local);
  router.handle('desk.sessions',DESK['desk.sessions'],e=>check(e).tools.history.recent(),local);
  router.handle('desk.transcript',DESK['desk.transcript'],(e,i)=>check(e).tools.history.read(i.id),local);
  router.handle('desk.prices',DESK['desk.prices'],(e,i)=>{
    check(e);
    if(i.rules)services.modelPricing.setRules(i.rules);
    return services.modelPricing.rules;
  },local);
  router.handle('desk.window',DESK['desk.window'],(e,i)=>{
    const {win}=check(e);
    if(!orchestrator.getTask(i.taskId))throw new Error('Thread unavailable');
    switchWindow(win,i.taskId);
  },local);
  async function context(event:IpcMainInvokeEvent,id:string){
    const {tools}=check(event);
    const task=orchestrator.getTask(id);
    const project=task&&workspaces.get(task.workspaceId);
    if(!task||!project) throw new Error('Workspace unavailable');
    const scope=task.threadId??task.id;
    const tree=await existingCheckout(store,project.rootPath,scope);
    return {scope,tools,root:tree.path};
  }
  router.handle('desk.profiles',DESK['desk.profiles'],(e,i)=>{
    check(e);
    if(i.op==='add'){
      if(services.policy.customAgentsDisabled)throw new Error('Custom agents are disabled by your organization.');
      return services.localProfiles.add(i.profile);
    }
    if(i.op==='remove'){
      if(store.db.prepare("SELECT 1 FROM task_steps WHERE assigned_adapter_id=? AND status='running'").get(i.id))throw new Error('Wait for the agent to finish first.');
      const result=services.localProfiles.remove(i.id);
      services.dataControl.revokeConsent(i.id);return result;
    }
    return services.localProfiles.list();
  },local);
  router.handle('desk.project',DESK['desk.project'],async(e,i)=>{
    check(e);
    if(i.op==='scratch'){
      const parent=join(app.getPath('userData'),'scratch');
      await mkdir(parent,{recursive:true});
      return mkdtemp(join(parent,'project-'));
    }
    const folder=await realpath(i.folder);
    if(i.op==='init'){await repository(folder,{op:'init'});return folder;}
    const url=new URL(i.url);
    if(url.username||url.password)throw new Error('Use a repository URL without credentials');
    const name=url.pathname.split('/').filter(Boolean).at(-1)?.replace(/\.git$/,'');
    if(!name||!/^\w[\w.-]*$/.test(name))throw new Error('Enter a repository URL');
    const target=join(folder,name);
    if(existsSync(target))throw new Error('That destination already exists');
    await promisify(execFile)('git',['clone','--',url.href,target],{timeout:180000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
    return target;
  },local);
  const clones=new CloneJobs({
    register:input=>workspaces.create(input),
    emit:job=>{for(const w of getWindows())if(!w.isDestroyed())router.emit(w.webContents,'desk.clone',job);},
  });
  app.once('will-quit',()=>{void clones.close();});
  router.handle('desk.clone',DESK['desk.clone'],async(e,i)=>{
    check(e);
    if(i.op!=='start'){
      if(i.op!=='list'){if(i.op==='cancel')clones.cancel(i.id);else clones.dismiss(i.id);}
      return clones.list();
    }
    const url=new URL(i.url);
    if(url.username||url.password)throw new Error('Use a repository URL without credentials');
    const folder=await realpath(i.folder);
    return [clones.start({folder,url:url.href,index:i.index,...(i.name?{name:i.name}:{})})];
  },local);
  router.handle('desk.repos',DESK['desk.repos'],async(e,i)=>{
    check(e);
    const project=workspaces.get(i.workspaceId);
    if(!project)throw new Error('Project unavailable');
    if(i.op==='detect')return syncDetectedRepositories(store,project.id,project.rootPath);
    if(i.op==='add')return addRepository(store,project.id,project.rootPath,i.path,i.name);
    if(i.op==='remove')return removeRepository(store,project.id,i.name);
    return projectRepositories(store,project.id);
  },local);
  const screenStatus=()=>process.platform==='darwin'?systemPreferences.getMediaAccessStatus('screen'):'granted';
  const screenBundleId=()=>process.platform==='darwin'?readBundleIdentifier(process.execPath,app.isPackaged?'com.conductor.app':undefined):undefined;
  router.handle('desk.screenPermission',DESK['desk.screenPermission'],async(e,i)=>{
    check(e);
    const bundleId=screenBundleId();
    if(i.op==='relaunch'){
      app.relaunch();
      setImmediate(()=>app.exit(0));
      return {platform:process.platform,status:screenStatus(),...(bundleId?{bundleId}:{})};
    }
    if(i.op==='openSettings'){
      if(process.platform==='darwin')await shell.openExternal(SCREEN_RECORDING_SETTINGS_URL);
      return {platform:process.platform,status:screenStatus(),...(bundleId?{bundleId}:{})};
    }
    if(i.op==='resetAndOpenSettings'){
      if(process.platform!=='darwin')return {platform:process.platform,status:'granted'};
      const outcome=await resetScreenCapturePermission(bundleId);
      await shell.openExternal(SCREEN_RECORDING_SETTINGS_URL);
      return {
        platform:process.platform,
        status:screenStatus(),
        ...(outcome.bundleId?{bundleId:outcome.bundleId}:bundleId?{bundleId}:{}),
        reset:outcome.reset,
        ...(outcome.error?{error:outcome.error}:{}),
      };
    }
    return {platform:process.platform,status:screenStatus(),...(bundleId?{bundleId}:{})};
  },local);
  router.handle('desk.windows',DESK['desk.windows'],async(e,i)=>{
    check(e);
    const size=i.id?1920:0;
    let sources:Electron.DesktopCapturerSource[];
    try{
      sources=await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:size,height:size}});
    }catch(err){
      const detail=err instanceof Error?err.message:typeof err==='string'&&err.trim()?err.trim():String(err);
      const status=screenStatus();
      if(status!=='granted'){
        throw new Error(formatScreenRecordingDeniedError(status,detail));
      }
      throw new Error(detail||'Failed to capture windows.');
    }
    if(sources.length===0){
      const status=screenStatus();
      if(status!=='granted'){
        throw new Error(formatScreenRecordingDeniedError(status));
      }
    }
    return sources.filter(s=>!i.id||s.id===i.id).map(s=>({id:s.id,name:s.name,image:i.id&&!s.thumbnail.isEmpty()?s.thumbnail.toDataURL():''}));
  },local);
  router.handle('desk.title',DESK['desk.title'],async(e,i)=>{
    check(e);
    const task=orchestrator.getTask(i.taskId);
    if(!task)throw new Error('Thread unavailable');
    const title=await services.threadTitles.suggest(task);
    if(!title)throw new Error('No title was returned. Check the agent connection.');
    return title;
  },local);
  router.handle('desk.checkouts',DESK['desk.checkouts'],(e,i)=>{
    check(e);
    const project=workspaces.get(i.workspaceId);
    if(!project)throw new Error('Project unavailable');
    return offerCheckouts(e.sender,i.workspaceId,project.rootPath);
  },local);
  router.handle('desk.refs',DESK['desk.refs'],async(e,i)=>{
    check(e);
    const workspace=workspaces.get(i.workspaceId);
    if(!workspace)throw new Error('Project not found');
    const {stdout}=await promisify(execFile)('git',['for-each-ref','--format=%(refname:short) %(objectname)','refs/heads/','refs/remotes/'],{cwd:workspace.rootPath,timeout:10000});
    return stdout.trim().split('\n').filter(Boolean).map(line=>{const [name,commit]=line.split(' ');return {name,commit};});
  },local);
  router.handle('desk.files',DESK['desk.files'],async(e,i)=>listFiles((await context(e,i.taskId)).root,i.path),local);
  router.handle('desk.read',DESK['desk.read'],async(e,i)=>loadDocument((await context(e,i.taskId)).root,i.path),local);
  router.handle('desk.save',DESK['desk.save'],async(e,i)=>saveDocument((await context(e,i.taskId)).root,i.path,i),local);
  router.handle('desk.open',DESK['desk.open'],async(e,i)=>{
    const target=await within((await context(e,i.taskId)).root,i.path);
    await promisify(execFile)('/usr/bin/open',i.editor==='Finder'?['-R',target]:['-a',i.editor,target]);
  },local);
  router.handle('desk.git',DESK['desk.git'],async(e,i)=>{
    const {scope,root:folder}=await context(e,i.taskId);
    let root=folder;
    if(i.repo!==undefined){
      // One repository of a multi-repository thread folder (or, for a thread
      // that ran in place, the repository itself).
      const project=workspaces.get(orchestrator.getTask(i.taskId)!.workspaceId)!;
      const repo=repositoriesForRoot(store,project.rootPath).find(r=>r.name===i.repo);
      if(!repo)throw new Error('That repository is not part of this project');
      root=folder===project.rootPath?repo.path:threadRepoPath(project.rootPath,scope,repo);
      if(!existsSync(root))throw new Error('This thread has no worktree for '+repo.name+' yet.');
    }
    return repository(root,i.command,i.repo!==undefined?[]:i.command.op==='info'||i.command.op==='diff'&&i.command.source==='turn'?turnSnapshots(store,scope,root):[]);
  },local);
  // PIDs of this thread's live local agent CLIs (remote refs are not numeric).
  const agentPids=(scope:string)=>(store.db.prepare(`SELECT s.external_ref AS ref FROM agent_sessions s JOIN tasks t ON t.id=s.task_id
    WHERE (t.thread_id=? OR t.id=?) AND s.status IN ('starting','live')`).all(scope,scope) as {ref:string|null}[])
    .flatMap(r=>r.ref&&/^\d{1,10}$/.test(r.ref)&&Number(r.ref)>1?[Number(r.ref)]:[]);
  router.handle('desk.servers',DESK['desk.servers'],(e,i)=>check(e).tools.shells.servers(i.taskId,i.stop,agentPids(i.taskId)),local);
  router.handle('desk.repoConfig',DESK['desk.repoConfig'],async(e,i)=>{
    check(e);
    const project=workspaces.get(i.workspaceId);
    if(!project)throw new Error('Project unavailable');
    const c=await loadRepoConfig(project.rootPath);
    return {found:c.found,actions:c.actions,setup:c.setup,cleanup:c.cleanup,...(c.error!==undefined?{error:c.error}:{})};
  },local);
  router.handle('desk.worktree',DESK['desk.worktree'],async(e,i)=>{
    check(e);
    const task=orchestrator.getTask(i.taskId);
    const project=task&&workspaces.get(task.workspaceId);
    if(!task||!project)throw new Error('Workspace unavailable');
    const scope=task.threadId??task.id;
    if(i.op==='status')return worktreeStatus(store,project.rootPath,scope);
    const row=store.db.prepare("SELECT json_extract(run_options,'$.startCommit') AS commit_id FROM tasks WHERE id=?").get(scope) as {commit_id:string|null}|undefined;
    const info=await recreateWorktree(store,project.rootPath,scope,row?.commit_id??undefined);
    void runWorktreeSetup({store,notify:id=>{const t=orchestrator.getTask(id);if(t)services.taskEvents.emit('task.updated',t);}},task.id,project.rootPath,info.path).catch(()=>undefined);
    return worktreeStatus(store,project.rootPath,scope);
  },local);
  router.handle('desk.move',DESK['desk.move'],(e,i)=>{
    check(e);
    const task=orchestrator.getTask(i.taskId);
    if(!task)throw new Error('Thread unavailable');
    const result=moveThread({store,audit:services.audit},task.threadId??task.id,i.workspaceId,i.keepWorktree);
    if(result.moved)for(const id of result.taskIds){const t=orchestrator.getTask(id);if(t)services.taskEvents.emit('task.updated',t);}
    return result;
  },local);
  router.handle('desk.terminal',DESK['desk.terminal'],async(e,i)=>{
    const {tools}=check(e);
    if(i.action.op!=='list'&&i.action.op!=='start')return tools.shells.handle(i.taskId,'',i.action);
    const root=i.action.op==='list'?'':(await context(e,i.taskId)).root;
    return tools.shells.handle(i.taskId,root,i.action);
  },local);
  router.handle('desk.preview',DESK['desk.preview'],(e,i)=>{
    const {tools}=check(e);
    return tools.previews.handle(i.taskId+':'+i.id,i.action);
  },local);
  router.handle('desk.search',DESK['desk.search'],(e,i)=>{
    check(e);
    const trimmed=i.phrase.trim();
    if(!trimmed)return {tasks:[],chats:[]};
    // Build a safe FTS5 prefix query from alphanumeric tokens; fall back to
    // indexed/bounded LIKE/instr when punctuation-only (e.g. "#42").
    const tokens=trimmed.match(/[\p{L}\p{N}_]+/gu)??[];
    const ftsQuery=tokens.length>0?tokens.map(tok=>`"${tok.replace(/"/g,'""')}"*`).join(' AND '):null;
    let taskIds:string[];
    let chatIds:string[];
    if(ftsQuery!==null){
      try{
        const ftsTasks=store.db.prepare(`SELECT t.id FROM tasks t WHERE t.id IN (SELECT task_id FROM tasks_fts WHERE tasks_fts MATCH ?)
          OR t.id IN (SELECT root_task_id FROM github_pull_requests WHERE instr(lower(branch||' #'||number||' '||title),lower(?)))
          ORDER BY t.created_at DESC LIMIT 40`).all(ftsQuery,trimmed) as {id:string}[];
        const ftsChats=store.db.prepare('SELECT DISTINCT thread_id FROM chat_messages_fts WHERE chat_messages_fts MATCH ? LIMIT 40').all(ftsQuery) as {thread_id:string}[];
        taskIds=ftsTasks.map(r=>r.id);
        chatIds=ftsChats.map(c=>c.thread_id);
      }catch{
        const rows=store.db.prepare(`SELECT id FROM tasks WHERE instr(lower(objective),lower(?)) OR instr(lower(title),lower(?))
          OR id IN (SELECT root_task_id FROM github_pull_requests WHERE instr(lower(branch||' #'||number||' '||title),lower(?)))
          ORDER BY created_at DESC LIMIT 40`).all(trimmed,trimmed,trimmed) as {id:string}[];
        const chats=store.db.prepare('SELECT DISTINCT thread_id FROM chat_messages WHERE instr(lower(content),lower(?)) LIMIT 40').all(trimmed) as {thread_id:string}[];
        taskIds=rows.map(r=>r.id);
        chatIds=chats.map(c=>c.thread_id);
      }
    }else{
      const rows=store.db.prepare(`SELECT id FROM tasks WHERE instr(lower(objective),lower(?)) OR instr(lower(title),lower(?))
        OR id IN (SELECT root_task_id FROM github_pull_requests WHERE instr(lower(branch||' #'||number||' '||title),lower(?)))
        ORDER BY created_at DESC LIMIT 40`).all(trimmed,trimmed,trimmed) as {id:string}[];
      const chats=store.db.prepare('SELECT DISTINCT thread_id FROM chat_messages WHERE instr(lower(content),lower(?)) LIMIT 40').all(trimmed) as {thread_id:string}[];
      taskIds=rows.map(r=>r.id);
      chatIds=chats.map(c=>c.thread_id);
    }
    return {tasks:taskIds.map(id=>orchestrator.getTask(id)).filter(Boolean),chats:chatIds};
  },local);
  const health=():Record<string,string>=>{
    const mb=(n:number)=>Math.round(n/1048576)+' MB';
    const scalar=(sql:string)=>Number(Object.values(store.db.prepare(sql).get() as Record<string,number>)[0]);
    return {Conductor:globalThis.conductorRuntime?.version ?? app.getVersion(),Electron:process.versions.electron,Platform:process.platform+' '+process.arch,
      'Free memory':mb(freemem())+' / '+mb(totalmem()),'Load averages':loadavg().map(x=>x.toFixed(2)).join(', '),
      Processes:String(app.getAppMetrics().length),'Database size':mb(scalar('PRAGMA page_size')*scalar('PRAGMA page_count')),
      Threads:String(scalar('SELECT count(DISTINCT coalesce(thread_id,id)) FROM tasks'))};
  };
  router.handle('desk.health',DESK['desk.health'],e=>{check(e);return health();},local);
  router.handle('desk.power',DESK['desk.power'],(e,i)=>{
    const {tools}=check(e);
    if(i.enabled&&tools.blocker===undefined)tools.blocker=powerSaveBlocker.start('prevent-app-suspension');
    if(!i.enabled&&tools.blocker!==undefined){powerSaveBlocker.stop(tools.blocker);delete tools.blocker;}
  },local);
  router.handle('desk.policy',DESK['desk.policy'],e=>{check(e);return services.policy.view();},local);
  router.handle('desk.maintenance',DESK['desk.maintenance'],(e,i)=>{
    check(e);
    const report=runMaintenance(store.db,join(services.dataDir,'conductor.db'),i);
    services.audit.append({actor:'user',action:'desk.maintenance',redactedPayload:{vacuum:i.vacuum,ok:report.ok}});
    return report;
  },local);
  router.handle('desk.exportDiagnostics',DESK['desk.exportDiagnostics'],async e=>{
    const {win}=check(e);
    const stamp=new Date().toISOString().replace(/[:.]/g,'-');
    const choice=await dialog.showSaveDialog(win,{title:'Export diagnostics',defaultPath:join(app.getPath('downloads'),`conductor-diagnostics-${stamp}.zip`),filters:[{name:'Zip archive',extensions:['zip']}]});
    if(choice.canceled||!choice.filePath)return null;
    const entries=diagnosticsEntries(await collectDiagnostics(services,health()));
    await writeFile(choice.filePath,createZip(entries),{mode:0o600});
    services.audit.append({actor:'user',action:'desk.exportDiagnostics',redactedPayload:{files:entries.length}});
    return choice.filePath;
  },local);
  router.handle('desk.accounts',DESK['desk.accounts'],async(e,i)=>{
    check(e);
    const accounts=services.agentAccounts;
    if(i.op==='list')return accounts.list();
    if(i.op==='login')return accounts.login(i.id);
    if(i.op==='add'){
      const blocked=services.policy.providerBlocked(accountAdapterId({id:'00000000',kind:i.account.kind}));
      if(blocked)throw new Error(blocked);
      return accounts.add(i.account);
    }
    const adapterId=accountAdapterId(accounts.get(i.id));
    if(store.db.prepare("SELECT 1 FROM task_steps WHERE assigned_adapter_id=? AND status='running'").get(adapterId))throw new Error('Wait for the agent to finish first.');
    if(i.op==='update')return accounts.update(i.id,i.account);
    const result=accounts.remove(i.id);
    services.dataControl.revokeConsent(adapterId);
    return result;
  },local);
}
