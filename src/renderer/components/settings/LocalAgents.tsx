import {useEffect,useState} from 'react';
import type {Profile} from '@shared/desk';
import type {AgentAccount} from '@shared/agent-accounts';
import {MANAGED_SETTING_MESSAGE,providerBlockReason} from '@shared/policy';
import {useHostContextStore} from '../../stores/host-context-store';
import {useManagedPolicy} from '../../hooks/useManagedPolicy';
import {Button} from '../ui/primitives';
import {errorText} from '../desk/controls';
import {AgentAccountForm,AgentAccountList} from './AgentAccounts';
type Kind=Profile['kind']|AgentAccount['kind'];
export function LocalAgents(){
  const local=useHostContextStore(s=>s.active===null);
  const policy=useManagedPolicy();
  const [profiles,set]=useState<Profile[]>([]);
  const [accounts,setAccounts]=useState<AgentAccount[]>([]);
  const [editing,edit]=useState<AgentAccount|undefined>();
  const [name,label]=useState('');
  const [command,path]=useState('');
  const [args,argumentsText]=useState('');
  const [kind,choose]=useState<Kind>('acp');
  const [configDir,folder]=useState('');
  const [error,fail]=useState('');
  useEffect(()=>{
    if(!local||!window.conductor.desk)return;
    void window.conductor.desk.profiles({op:'list'}).then(set).catch(e=>fail(errorText(e)));
    void window.conductor.desk.accounts({op:'list'}).then(setAccounts).catch(e=>fail(errorText(e)));
  },[local]);
  if(!local)return null;
  const customDisabled=policy?.disableCustomAgents===true;
  const account=kind==='claude'||kind==='codex';
  const blocked=(id:string)=>policy?providerBlockReason(policy,id):undefined;
  return <details className="rounded-lg border border-border p-3 text-xs">
    <summary className="cursor-pointer font-medium">Local ACP agents, OpenCode profiles and agent accounts</summary>
    {profiles.map(p=><div key={p.id} className="my-2 flex items-center gap-2"><strong>{p.name}</strong><span className="flex-1 truncate">{p.command}</span>
      <Button size="xs" variant="ghost" onClick={()=>{if(confirm('Remove '+p.name+'? Its configuration folder will remain.'))void window.conductor.desk.profiles({op:'remove',id:p.id}).then(set).catch(e=>fail(errorText(e)));}}>Remove</Button></div>)}
    <AgentAccountList accounts={accounts} onChange={setAccounts} onEdit={a=>{edit(a);choose(a.kind);}} blocked={blocked}/>
    <div className="mt-3 flex flex-col gap-2">
      <select className="desk-input" value={kind} disabled={editing!==undefined} aria-label="Profile kind" onChange={e=>{
        const next=e.target.value as Kind;choose(next);
        if(next==='acp'||next==='opencode'){const open=next==='opencode';path(open?'opencode':'');argumentsText(open?'acp':'');}
      }}>
        <option value="acp" disabled={customDisabled}>ACP over standard input and output</option><option value="opencode" disabled={customDisabled}>OpenCode profile</option>
        <option value="claude">Claude Code account</option><option value="codex">Codex account</option>
      </select>
      {account?<AgentAccountForm key={editing?.id??kind} kind={kind==='codex'?'codex':'claude'} {...(editing?{editing,onCancel:()=>edit(undefined)}:{})} onSaved={list=>{setAccounts(list);edit(undefined);fail('');}}/>
      :customDisabled?<p className="text-muted-foreground">{MANAGED_SETTING_MESSAGE}: custom agents are turned off.</p>:<>
        <p className="text-muted-foreground">Use a trusted executable. It runs with your macOS account permissions. Conductor can review only the tool requests the agent reports. Keep secrets out of arguments.</p>
        <input className="desk-input" value={name} onChange={e=>label(e.target.value)} placeholder="Display name"/>
        <input className="desk-input" value={command} onChange={e=>path(e.target.value)} placeholder="Executable name or absolute path"/>
        <textarea className="desk-input" value={args} placeholder="One argument per line" onChange={e=>argumentsText(e.target.value)}/>
        <div className="flex items-center gap-2"><input className="desk-input flex-1" value={configDir} placeholder="Optional XDG profile folder" onChange={e=>folder(e.target.value)}/>
          <Button variant="outline" size="sm" onClick={()=>void window.conductor.system.pickDirectory({title:'Select profile folder'}).then(p=>{if(p)folder(p);}).catch(e=>fail(errorText(e)))}>Browse</Button></div>
        <Button variant="outline" disabled={!command.trim()||!name.trim()} onClick={()=>void window.conductor.desk.profiles({op:'add',profile:{name,command:command.trim(),kind:kind as Profile['kind'],args:args.split('\n').filter(Boolean),configDir}}).then(list=>{set(list);fail('');label('');folder('');}).catch(e=>fail(errorText(e)))}>Add profile</Button>
        <p className="text-muted-foreground">Allow the profile to receive context in Execution &amp; data. Select it in the composer after the agent list refreshes.</p>
      </>}
      {error&&<p role="alert" className="text-warning">{error}</p>}
    </div>
  </details>;
}
