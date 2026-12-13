import {useAgents} from '../../hooks/useAgents';
import { useTaskStore, useApprovalStore } from '../../stores';
import { useEffect, useState } from 'react';
import { reportMemoryCleanup } from '../../lib/memory-cleanup';
import type { DataControlSettings, DataDeletionTarget, ExternalFlowConsent, PermissionProfile } from '@shared/domain';
import { Button, Dialog, Switch, inputClassName } from '../ui/primitives';
import { cn } from '../../lib/cn';
import { SettingsGroup, SettingsRow, SettingsSection } from './SettingsLayout';
import { MenuSelect } from '../ui/MenuSelect';
import { useManagedPolicy } from '../../hooks/useManagedPolicy';
import { MANAGED_SETTING_MESSAGE, profileAllowed, providerBlockReason } from '@shared/policy';

const builtins = [{id:'codex',label:'Codex CLI'},{id:'claude-code',label:'Claude Code'},{id:'opencode',label:'OpenCode'},{id:'antigravity',label:'Antigravity CLI'},{id:'kiro',label:'Kiro CLI'}];
export function ExecutionSettings():React.JSX.Element {
  const providers=[...builtins,...useAgents().filter(a=>a.id.startsWith('acp-')||/^(?:claude-code|codex):/.test(a.id)).map(a=>({id:a.id,label:a.name}))];
  const policy=useManagedPolicy();
  // Settings the organization policy forces: shown, but not editable here.
  const managed=(key:string):boolean=>policy!==null&&Object.prototype.hasOwnProperty.call(policy.lockedSettings,key);
  const note=(key:string,text:string):string=>managed(key)?`${text} ${MANAGED_SETTING_MESSAGE}.`:text;
  const [profile,setProfile]=useState<PermissionProfile>('read_only');
  const [autoApprove,setAutoApprove]=useState(false);
  // Resume a thread when its agent's usage limit resets (default on).
  const [limitAutoResume,setLimitAutoResume]=useState(true);
  // Continue threads a restart interrupted (default off).
  const [autoContinue,setAutoContinue]=useState(false);
  const [settings,setSettings]=useState<DataControlSettings|null>(null);
  const [consents,setConsents]=useState<ExternalFlowConsent[]>([]);
  const [error,setError]=useState<string|null>(null);
  const [status,setStatus]=useState('');
  const [busy,setBusy]=useState(false);
  const [target,setTarget]=useState<DataDeletionTarget>('tasks');
  const [confirmDelete,setConfirmDelete]=useState(false);
  async function refresh():Promise<void> {
    setError(null);
    try { const [p,s,c,a]=await Promise.all([window.conductor.permissions.getProfile(),window.conductor.dataControl.getSettings(),window.conductor.dataControl.listConsents(),window.conductor.settings.get('execution.autoApprove')]);setProfile(p);setSettings(s);setConsents(c);setAutoApprove(a === true); }
    catch(err){setError(err instanceof Error?err.message:'Could not load settings');}
    try { const [l,r]=await Promise.all([window.conductor.settings.get('execution.limitAutoResume'),window.conductor.settings.get('execution.autoContinueAfterRestart')]);setLimitAutoResume(l !== false);setAutoContinue(r === true); }
    catch { /* the other settings above still load */ }
  }
  useEffect(()=>{void refresh();},[]);
  async function perform(action:()=>Promise<unknown>,message:string):Promise<void> {
    setBusy(true);setError(null);setStatus('');
    try{reportMemoryCleanup(await action());setStatus(message);await refresh();}catch(err){setError(err instanceof Error?err.message:'Could not update settings');}finally{setBusy(false);}
  }
  const labelOf=(t:DataDeletionTarget):string=>t==='tasks'?'task history':t==='context_items'?'context items':'ingested source items';
  // Settings shape: titled sections of grouped rows, control on the right.
  return <section className="flex flex-col gap-8" aria-label="Execution and data settings">
    {policy?.error!==undefined?<p role="alert" className="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive-foreground">Your organization's Conductor policy ({policy.source}) is invalid, so agents are blocked and permissions are limited to read-only. {policy.error}</p>
      :policy?.active?<p role="note" className="px-3 text-xs text-muted-foreground sm:px-4">Some settings are managed by your organization ({policy.source}).</p>:null}
    <SettingsSection title="Execution permissions">
      <SettingsGroup>
        <SettingsRow title="Permission profile" description={policy?.maxPermissionProfile!==undefined?`How much agents may do on this Mac without asking. ${MANAGED_SETTING_MESSAGE}: higher profiles are unavailable.`:'How much agents may do on this Mac without asking.'}
          control={<MenuSelect variant="box" className="w-full sm:w-56" label="Permission profile" value={profile} disabled={busy} onChange={(next)=>{void perform(()=>window.conductor.permissions.setProfile(next as PermissionProfile),'Permission profile saved.');}} options={([
            { value: 'read_only', label: 'Read-only' },
            { value: 'assisted_execution', label: 'Assisted execution' },
            { value: 'trusted_automation', label: 'Trusted automation' },
          ] as const).map((o)=>({...o,disabled:!profileAllowed(o.value,policy?.maxPermissionProfile)}))} />} />
        <SettingsRow title="Auto-approve everything" description={note('execution.autoApprove',"Approve every agent request without asking. Use with care.")}
          control={<Switch label="Auto-approve everything" checked={autoApprove} disabled={busy||managed('execution.autoApprove')} onChange={(next)=>{void perform(()=>window.conductor.settings.set({key:'execution.autoApprove',value:next,scope:'global'}),next?'Auto-approve enabled.':'Auto-approve disabled.');}} />} />
        <SettingsRow title="Resume when a usage limit resets" description={note('execution.limitAutoResume',"When an agent runs out of quota and no other agent can take over, continue the thread automatically at the reset time while Conductor is open.")}
          control={<Switch label="Resume when a usage limit resets" checked={limitAutoResume} disabled={busy||managed('execution.limitAutoResume')} onChange={(next)=>{void perform(()=>window.conductor.settings.set({key:'execution.limitAutoResume',value:next,scope:'global'}),next?'Threads resume at the limit reset.':'Threads wait for you after a usage limit.');}} />} />
        <SettingsRow title="Automatically continue interrupted threads after restart" description={note('execution.autoContinueAfterRestart',"When Conductor starts, re-run the unfinished steps of threads that quitting interrupted. This may repeat commands or file edits that already ran.")}
          control={<Switch label="Automatically continue interrupted threads after restart" checked={autoContinue} disabled={busy||managed('execution.autoContinueAfterRestart')} onChange={(next)=>{void perform(()=>window.conductor.settings.set({key:'execution.autoContinueAfterRestart',value:next,scope:'global'}),next?'Interrupted threads continue after a restart.':'Interrupted threads wait in the Resume Center.');}} />} />
      </SettingsGroup>
    </SettingsSection>

    <SettingsSection title="External provider consent">
      <SettingsGroup>
        {providers.map((provider)=>{
          const allowed=consents.some((c)=>c.provider===provider.id);
          const blocked=policy!==null?providerBlockReason(policy,provider.id):undefined;
          return <SettingsRow key={provider.id} title={provider.label} description={blocked??(allowed?'Allowed to receive task context.':'Blocked from receiving task context.')}
            control={<Switch label={`Allow ${provider.label}`} checked={allowed} disabled={busy||blocked!==undefined} onChange={()=>{void perform(()=>allowed?window.conductor.dataControl.revokeConsent(provider.id):window.conductor.dataControl.grantConsent(provider.id),allowed?'Provider consent revoked.':'Provider consent granted.');}} />} />;
        })}
      </SettingsGroup>
    </SettingsSection>

    <SettingsSection title="Data preferences"
      action={settings ? <Button size="sm" variant="outline" disabled={busy} onClick={()=>{void perform(()=>window.conductor.dataControl.setSettings(settings),'Data preferences saved.');}}>Save preferences</Button> : undefined}>
      {settings ? <SettingsGroup>
        <SettingsRow title="Retention" description="Days to keep task history. 0 keeps it forever."
          control={<input aria-label="Retention in days" className={cn(inputClassName,'w-24 text-right tabular-nums')} type="number" min="0" step="1" value={settings.retentionDays} onChange={(e)=>setSettings({...settings,retentionDays:Number(e.target.value)})}/>} />
        <SettingsRow title="Use saved context for new tasks" description="Give new tasks the context Conductor has indexed."
          control={<Switch label="Use saved context for new tasks" checked={settings.indexingEnabled} onChange={(v)=>setSettings({...settings,indexingEnabled:v})} />} />
        <SettingsRow title="Sync indexed folders automatically" description="Keep indexed folders up to date in the background."
          control={<Switch label="Sync indexed folders automatically" checked={settings.syncEnabled} onChange={(v)=>setSettings({...settings,syncEnabled:v})} />} />
      </SettingsGroup> : <SettingsGroup><SettingsRow title="Could not load preferences" control={<Button size="sm" variant="outline" onClick={()=>{void refresh();}}>Reload settings</Button>} /></SettingsGroup>}
    </SettingsSection>

    <SettingsSection title="Delete stored data">
      <SettingsGroup>
        <SettingsRow title="Delete" description="Permanently remove the chosen data from this Mac."
          control={<>
            <MenuSelect variant="box" className="w-44" label="Data to delete" value={target} disabled={busy} onChange={(next)=>{setTarget(next as DataDeletionTarget);setConfirmDelete(false);}} options={[
              { value: 'tasks', label: 'Task history' },
              { value: 'context_items', label: 'Context items' },
              { value: 'ingested_items', label: 'Ingested source items' },
            ]} />
            <Button size="sm" variant="destructive-outline" disabled={busy} onClick={()=>setConfirmDelete(true)}>Delete…</Button>
          </>} />
      </SettingsGroup>
    </SettingsSection>
    <Dialog open={confirmDelete} onClose={()=>{ if(!busy) setConfirmDelete(false); }} title={`Delete ${labelOf(target)}?`} description="This permanently deletes it from this Mac. It can't be undone."
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={()=>setConfirmDelete(false)}>Keep data</Button>
        <Button variant="destructive" disabled={busy} onClick={()=>{void perform(async()=>{const result=await window.conductor.dataControl.delete(target);setConfirmDelete(false);if(target==='tasks'){useTaskStore.getState().clear();useApprovalStore.getState().clear();}return result;},'Stored data deleted.');}}>Confirm deletion</Button>
      </>} />
    {error?<p role="alert" className="px-3 text-sm text-destructive-foreground sm:px-4">{error}</p>:null}{status?<p role="status" className="px-3 text-sm text-success sm:px-4">{status}</p>:null}
  </section>;
}
