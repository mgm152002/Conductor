import { existsSync,readFileSync,renameSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AgentProfile, type Profile } from '@shared/desk';
import { AcpAgentAdapter,ACP_AGENTS,type AcpAgentSpec } from '../adapters/acp-agent-adapter';
import { defaultCliEnvironment,discoverOnPath } from '../adapters/local-cli-adapter';
import type { ToolApprover,QuestionAsker } from '../adapters/tool-gate';
import type { Registry } from '../registry/registry';

// Profile commands are desktop-only. They are deliberately kept out of generic
// preferences (those can also be updated by a connected controller).
export class LocalProfiles {
  private profiles:Profile[]=[];
  private readonly file:string;
  constructor(folder:string,private registry:Registry,private approve:ToolApprover,private ask:QuestionAsker,private beforeStart:(id:string)=>void,enabled=true,private screenshots?:import('./screenshots').Screenshots){
    this.file=join(folder,'local-agents.json');
    if(!enabled||!existsSync(this.file))return;
    try{
      this.profiles=z.array(AgentProfile).parse(JSON.parse(readFileSync(this.file,'utf8')));
      for(const profile of this.profiles)this.register(profile);
    }catch{console.warn('Unable to load local ACP profiles');}
  }
  private register(profile:Profile){
    const {id,name,command,args,configDir}=profile;
    const openCode=profile.kind==='opencode';
    const spec:AcpAgentSpec={
      args,modelKey:id,loginHint:command+' login',
      env:(mode,sandbox)=>{
        if(sandbox)throw new Error('Custom ACP profiles are unavailable for sandbox-only runs');
        return {...(configDir?{XDG_CONFIG_HOME:configDir,XDG_DATA_HOME:join(configDir,'data'),XDG_STATE_HOME:join(configDir,'state'),XDG_CACHE_HOME:join(configDir,'cache')}:{}),
          ...(openCode?ACP_AGENTS.opencode!.env?.(mode,false):{})};
      }
    };
    // Selected explicitly by its pinned capability. Never a fallback target.
    this.registry.register(new AcpAgentAdapter({id,name,command,...(this.screenshots?{screenshots:this.screenshots}:{}),capabilities:[{
      id:'objective.fulfill.'+id,title:'Work with '+name,inputSchema:{type:'object'},outputSchema:{type:'object'},
      streaming:true,cancellable:true,resumable:false,toolApprovals:true,fallbackTarget:false,
      requiredPermissions:[{kind:'command_exec'},{kind:'filesystem_read'},{kind:'filesystem_write'}]
    }]},spec,this.approve,undefined,this.beforeStart,this.ask));
  }
  list(){return this.profiles;}
  private save(next:Profile[]){
    const temp=this.file+'.'+randomUUID();
    writeFileSync(temp,JSON.stringify(next,null,2),{mode:0o600,flag:'wx'});
    renameSync(temp,this.file);this.profiles=next;
  }
  add(data:Omit<Profile,'id'>){
    const command=discoverOnPath(data.command,defaultCliEnvironment());
    if(!command)throw new Error('Executable not found. Check the path and permissions.');
    const profile=AgentProfile.parse({...data,command,id:'acp-'+randomUUID()});
    this.register(profile);
    try{this.save([...this.profiles,profile]);}catch(e){this.registry.deregister(profile.id);throw e;}
    return this.list();
  }
  remove(id:string){
    if(!this.profiles.some(p=>p.id===id))throw new Error('Profile not found');
    this.save(this.profiles.filter(p=>p.id!==id));
    this.registry.deregister(id);
    return this.list();
  }
}
