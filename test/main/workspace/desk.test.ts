import { afterEach,beforeEach,describe,it,expect } from 'vitest';
import { mkdtemp,rm,readFile,writeFile,symlink,stat } from 'node:fs/promises';
import { homedir,tmpdir } from 'node:os';
import { join,relative,resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadDocument,saveDocument,listFiles,within } from '@main/desk/files';
import { repository } from '@main/desk/git';
import { LocalProfiles } from '@main/desk/profiles';
import { Registry } from '@main/registry/registry';
import { DESK } from '@shared/desk';

let root:string;
const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'desk-'));});
afterEach(async()=>{await rm(root,{recursive:true,force:true});});
describe('thread tools',()=>{
  it('rejects symlinks, metadata paths and traversal',async()=>{
    await symlink(tmpdir(),join(root,'outside'));
    await expect(within(root,'../')).rejects.toThrow();
    await expect(within(root,'outside')).rejects.toThrow();
    await expect(within(root,'/etc')).rejects.toThrow();
    await expect(within(root,'.Git/config')).rejects.toThrow();
    expect(await listFiles(root,'')).toEqual([]);
  });
  it('preserves mode and refuses stale saves or binary files',async()=>{
    const path=join(root,'script');
    await writeFile(path,'original',{mode:0o755});
    const original=await loadDocument(root,'script');
    await saveDocument(root,'script',{...original,text:'edited'});
    expect((await stat(path)).mode&0o777).toEqual(0o755);
    await expect(saveDocument(root,'script',{...original,text:'stale'})).rejects.toThrow(/changed/);
    expect(await readFile(path,'utf8')).toBe('edited');
    await writeFile(path,new Uint8Array([0,1,2]));
    await expect(loadDocument(root,'script')).rejects.toThrow(/Binary/);
  });
  it('uses literal filenames and compares working, staged, branch and commit sources',async()=>{
    await repository(root,{op:'init'});
    git('config','user.name','QA');git('config','user.email','qa@example.com');
    await writeFile(join(root,'[ab]'),'before\n');await writeFile(join(root,'a'),'unchanged\n');
    git('add','.');git('commit','-qm','initial');
    const branch=git('branch','--show-current').trim();
    await repository(root,{op:'branch',ref:'demo'});
    await writeFile(join(root,'[ab]'),'after\n');await writeFile(join(root,'a'),'other\n');
    await repository(root,{op:'stage',path:'[ab]'});
    expect((await repository(root,{op:'diff',source:'working',ignoreSpace:false})).output).toContain('+other');
    const patch=await repository(root,{op:'diff',source:'staged',ignoreSpace:false});
    expect(patch.output).toContain('+after');expect(patch.output).not.toContain('+other');
    await repository(root,{op:'commit',message:'test'});
    expect((await repository(root,{op:'diff',source:'branch',ref:branch,ignoreSpace:true})).output).toContain('+after');
    expect((await repository(root,{op:'diff',source:'commit',ref:'HEAD',ignoreSpace:false})).output).toContain('+after');
  });
  it('validates desktop actions before dispatch',()=>{
    expect(DESK['desk.git'].safeParse({taskId:'1',command:{op:'branch',ref:'--help'}}).success).toBe(false);
    expect(DESK['desk.terminal'].safeParse({taskId:'1',action:{op:'start',shell:'other',cols:20,rows:50}}).success).toBe(false);
    expect(DESK['desk.project'].safeParse({op:'clone',folder:root,url:'file:///etc'}).success).toBe(false);
  });
  it('registers an ACP profile only as an explicit target and enforces the provider consent hook',async()=>{
    const registry=new Registry();
    const profiles=new LocalProfiles(root,registry,async()=>{throw Error();},async()=>{throw Error();},()=>{throw Error('needs consent');});
    const [profile]=profiles.add({name:'Test',command:process.execPath,kind:'acp',args:[],configDir:''});
    const adapter=registry.resolve(profile!.id);
    expect(registry.adaptersSupporting('objective.fulfill')).toHaveLength(0);
    await expect(adapter.start({objective:'test',rootPath:root})).rejects.toThrow('needs consent');
    const reloaded=new LocalProfiles(root,new Registry(),async()=>{throw Error();},async()=>{throw Error();},()=>{});
    expect(reloaded.list()).toEqual([profile]);
    profiles.remove(profile!.id);
    expect(registry.has(profile!.id)).toBe(false);
  });
});

import { mkdir } from 'node:fs/promises';
import { checkedTreePath,ensureWorktree } from '@main/domain/worktree';
import { Screenshots } from '@main/desk/screenshots';
import { SessionHistory,dialogue } from '@main/desk/history';
import { ModelPricingService } from '@main/usage/pricing';
import { detectDocumentFormat,formatDocument } from '@main/attachments/document-format';
import { childEnv } from '@main/catalog/search-path';
describe('desktop integration boundaries',()=>{
  it('strips host Electron and npm variables from child shell environments',()=>{
    const env=childEnv({
      HOME:'/Users/tester',
      ELECTRON_RUN_AS_NODE:'1',
      ELECTRON_RENDERER_URL:'http://localhost:5173',
      ELECTRON_NO_ASAR:'1',
      NODE_ENV:'production',
      INIT_CWD:'/tmp/conductor',
      npm_lifecycle_event:'dev',
      npm_execpath:'/usr/local/lib/node_modules/npm/bin/npm-cli.js',
    });
    expect(env['HOME']).toBe('/Users/tester');
    expect(env['PATH']).toBeTruthy();
    expect(env['ELECTRON_RUN_AS_NODE']).toBeUndefined();
    expect(env['ELECTRON_RENDERER_URL']).toBeUndefined();
    expect(env['ELECTRON_NO_ASAR']).toBeUndefined();
    expect(env['NODE_ENV']).toBeUndefined();
    expect(env['INIT_CWD']).toBeUndefined();
    expect(env['npm_lifecycle_event']).toBeUndefined();
    expect(env['npm_execpath']).toBeUndefined();
  });
  it('keeps identical files in different checkouts separate during a save',async()=>{
    const sibling=join(root,'other');
    await mkdir(sibling);
    for(const dir of [sibling,root])await writeFile(join(dir,'source'),'same');
    const original=await loadDocument(root,'source');
    await expect(saveDocument(sibling,'source',{...original,text:'changed'})).rejects.toThrow(/changed/);
    expect(await readFile(join(sibling,'source'),'utf8')).toBe('same');
  });
  it('rejects redirected checkout folders and reuses the selected branch',async()=>{
    const project=join(root,'project');
    await mkdir(project);
    const run=(...args:string[])=>git('-C',project,...args).trim();
    run('init','-q');run('config','user.name','Test');run('config','user.email','test@example.com');
    run('commit','--allow-empty','-qm','first');
    const first=run('rev-parse','HEAD');
    run('commit','--allow-empty','-qm','second');
    const tree=await ensureWorktree(project,'first-thread',first);
    expect(git('-C',tree.path,'rev-parse','HEAD').trim()).toBe(first);
    git('-C',tree.path,'switch','-qc','my-branch');
    expect((await ensureWorktree(project,'first-thread')).branch).toBe('my-branch');
    await symlink(project,checkedTreePath(project,'second-thread'));
    expect(()=>checkedTreePath(project,'second-thread')).toThrow(/replaced/);
  });
  it('retains image results across a restart, without embedding image data in activity logs',async()=>{
    const bytes=await readFile('assets/brand/icon-256.png');
    const data=bytes.toString('base64');
    const folder=join(root,'cache');
    const store=new Screenshots(folder);
    const result=store.capture([{type:'image',data},{type:'content',content:{type:'image',data}},{type:'image',source:{data}}]);
    expect(result.screenshots).toHaveLength(1);
    expect(JSON.stringify(result).length).toBeLessThan(120);
    const hash=result.screenshots![0]!;
    expect(new Screenshots(folder).read({hash})).toBe('data:image/png;base64,'+data);
    await writeFile(join(root,'result.png'),bytes);
    expect(store.capture([],root,'result.png')).toEqual(result);
    expect(store.read({path:join(root,'result.png')})).toBe('data:image/png;base64,'+data);
    expect(store.read({path:'file://'+join(root,'result.png')})).toBe('data:image/png;base64,'+data);
    expect(store.read({path:join(root,'result.png')},join(root,'nonexistent-root'))).toBe('data:image/png;base64,'+data);
    const repoIcon=resolve('assets/brand/icon-256.png');
    const relHome=relative(homedir(),repoIcon);
    if(!relHome.startsWith('..')){
      expect(store.read({path:repoIcon},root)).toBe('data:image/png;base64,'+data);
      expect(store.read({path:'~/'+relHome},root)).toBe('data:image/png;base64,'+data);
    }
    expect(store.capture([{type:'image',data:'not an image'}])).toEqual({});
    expect(()=>store.read({hash:'../../etc/passwd'})).toThrow();
    expect(()=>store.read({path:'result.ts'},root)).toThrow();
    expect(()=>store.read({path:'/etc/passwd.png'})).toThrow();
    expect(DESK['desk.screenshot'].safeParse({hash:'../../etc/passwd'}).success).toBe(false);
  });
  it('imports visible conversation turns, excluding secrets, reasoning and tool results',async()=>{
    const sessions=join(root,'.codex','sessions','2026','12','12');
    await mkdir(sessions,{recursive:true});
    const messages=[{type:'function_call',role:'assistant',content:'hidden'},{type:'message',role:'user',content:[{type:'input_text',text:'API_KEY=example'}]},{type:'message',role:'assistant',content:[{type:'output_text',text:'Visible reply'}]}];
    await writeFile(join(sessions,'session.jsonl'),messages.map(payload=>JSON.stringify({type:'response_item',payload})).join('\n'));
    const service=new SessionHistory(root);
    const [row]=await service.recent();
    const result=await service.read(row!.id);
    expect(result).toContain('Visible reply');
    expect(result).not.toMatch(/hidden|example/);
    await expect(service.read('../invalid')).rejects.toThrow();
    expect(dialogue(JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'thinking',text:'hidden'},{type:'text',text:'public'}]}}),'Claude')).toBe('## Claude\n\npublic');
    expect(dialogue(JSON.stringify({type:'message',message:{role:'assistant',content:'ok'}}),'Pi')).toContain('ok');
  });
  it('persists custom price rules, resolves aliases and rejects collisions',()=>{
    const opts={rulesFile:join(root,'prices.json')};
    const price={inputPerMillion:2,outputPerMillion:4,cacheReadPerMillion:0};
    const rules=[{model:'Example',price,aliases:['one'],excluded:false},{model:'skip',aliases:[],excluded:true}];
    new ModelPricingService(opts).setRules(rules);
    const service=new ModelPricingService(opts);
    expect(service.summaryModel('ONE')).toBe('Example');
    expect(service.summaryModel('skip')).toBeNull();
    expect(service.priceFor('one')).toEqual(price);
    expect(()=>service.setRules([...rules,{model:'One',aliases:[],excluded:false}])).toThrow();
  });
  it('detects actual WebM bytes and makes a playable attachment preview',async()=>{
    const bytes=Buffer.concat([Buffer.from('1a45dfa3','hex'),Buffer.from('webm')]);
    const format=detectDocumentFormat('recording.webm',bytes);
    expect(format.kind).toBe('media');
    const result=await formatDocument(bytes,{id:'test',name:'recording.webm',sizeBytes:bytes.length,...format});
    expect(result).toMatchObject({format:'media',mimeType:'video/webm',dataBase64:bytes.toString('base64')});
  });
});

import {authorizeCheckout,checkouts,resolveShared,existingCheckout} from '@main/domain/checkout';
import {descendants} from '@main/desk/servers';
import {SqliteStore} from '@main/db/store';
import {realpathSync} from 'node:fs';
describe('local project tools',()=>{
 it('resolves shared folders only by registered identity and refuses a missing isolated checkout',async()=>{
   const project=join(root,'repo');
   await mkdir(project);
   const run=(...args:string[])=>git('-C',project,...args);
   run('init','-q');run('-c','user.name=Test','-c','user.email=test@example.com','commit','--allow-empty','-qm','first');
   const tree=await ensureWorktree(project,'isolated');
   const options=await checkouts(project);
   expect(options).toHaveLength(2);
   const other=options.find(c=>!c.primary)!;
   expect((await resolveShared(project,other.id)).path).toBe(realpathSync(tree.path));
   expect((await resolveShared(project,options.find(c=>c.primary)!.id)).primary).toBe(true);
   expect(()=>authorizeCheckout({} as Electron.IpcMainInvokeEvent,'repo',other.id)).toThrow();
   const store=new SqliteStore(':memory:');await store.migrate();
   try{
     expect((await existingCheckout(store,project,'isolated')).primary).toBe(false);
     run('worktree','remove',tree.path);
     await expect(resolveShared(project,other.id)).rejects.toThrow(/missing/);
     await expect(existingCheckout(store,project,'isolated')).rejects.toThrow(/no available worktree/);
   }finally{store.close();}
 });
 it('distinguishes foreground servers from background and unrelated jobs',()=>{
   expect([...descendants(10,'10 1 10 22\n11 10 11 22\n22 10 22 22\n23 22 22 22\n24 1 24 24')]).toEqual([[11,false],[22,true],[23,true]]);
 });
});
