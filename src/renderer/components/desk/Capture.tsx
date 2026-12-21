import {useState} from 'react';
import {ScanLine} from 'lucide-react';
import {Tool,insertContext,errorText} from './controls';
import {Alert,Button,Dialog} from '../ui/primitives';

export function Capture(){
  const [open,show]=useState(false);
  const [choices,list]=useState<{id:string;name:string}[]>([]);
  const [error,fail]=useState('');
  const [notice,setNotice]=useState('');
  const [needsPermission,setNeedsPermission]=useState(false);
  const [busy,setBusy]=useState(false);
  async function checkPermissionStatus():Promise<boolean>{
    try{
      const perm=await window.conductor.desk.screenPermission('status');
      const denied=perm.platform==='darwin'&&perm.status!=='granted';
      setNeedsPermission(denied);
      return denied;
    }catch{
      return false;
    }
  }
  async function pick(){
    show(true);fail('');setNotice('');setNeedsPermission(false);list([]);
    try{
      const sources=await window.conductor.desk.windows();
      list(sources);
      if(!sources.length){
        await checkPermissionStatus();
        fail('No windows available. Check macOS Screen Recording permissions.');
      }
    }catch(e){
      const msg=errorText(e);
      fail(msg);
      const denied=await checkPermissionStatus();
      if(!denied&&/Screen Recording permission/i.test(msg))setNeedsPermission(true);
    }
  }
  async function runPermissionOp(op:'resetAndOpenSettings'|'openSettings'|'relaunch'){
    setBusy(true);setNotice('');
    try{
      const reply=await window.conductor.desk.screenPermission(op);
      if(op==='resetAndOpenSettings'){
        if(reply.reset){
          setNotice('Cleared the stale macOS permission entry and opened System Settings. Enable Conductor in Screen & System Audio Recording, then click Relaunch Conductor.');
        }else{
          setNotice(`Opened System Settings. Remove Conductor with "−", add it back with "+", then click Relaunch Conductor.${reply.error?` (${reply.error})`:''}`);
        }
      }else if(op==='openSettings'){
        setNotice('Opened System Settings. Enable Conductor in Screen & System Audio Recording, then click Relaunch Conductor.');
      }
    }catch(e){
      fail(errorText(e));
    }finally{
      setBusy(false);
    }
  }
  async function attach(id:string){
    try{
      const [source]=await window.conductor.desk.windows(id);
      if(!source?.image)throw new Error('Window unavailable. Check macOS Screen Recording permissions.');
      const bytes=Uint8Array.from(atob(source.image.split(',')[1]!),c=>c.charCodeAt(0));
      insertContext('Window: '+source.name,new File([bytes],'window.png',{type:'image/png'}));
      show(false);
    }catch(e){
      fail(errorText(e));
      await checkPermissionStatus();
    }
  }
  return <><Tool icon={ScanLine} label="Capture a window" click={()=>void pick()}/>
    <Dialog open={open} title="Capture a window" description="Select a window to add its title and screenshot to your draft." onClose={()=>show(false)}>
      {error&&<Alert tone="destructive" className="mb-3">{error}</Alert>}
      {notice&&<Alert tone="info" className="mb-3">{notice}</Alert>}
      {needsPermission&&<div className="mb-3 flex flex-wrap gap-2">
        <Button variant="primary" size="sm" disabled={busy} onClick={()=>void runPermissionOp('resetAndOpenSettings')}>Reset &amp; open System Settings</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={()=>void runPermissionOp('openSettings')}>Open System Settings</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={()=>void runPermissionOp('relaunch')}>Relaunch Conductor</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={()=>void pick()}>Try again</Button>
      </div>}
      <div className="max-h-80 overflow-auto">{choices.map(s=><button type="button" className="block w-full truncate rounded-md px-3 py-2 text-left text-sm hover:bg-accent" key={s.id} onClick={()=>void attach(s.id)}>{s.name||s.id}</button>)}</div>
    </Dialog></>;
}
