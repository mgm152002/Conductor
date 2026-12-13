import {useState} from 'react';
import type {QueuedMessage} from '@shared/message-queue';
import {AttachmentTray,useAttachmentDraft} from '../attachments';
import {Button,Dialog} from '../ui/primitives';
export function EditQueuedMessage({item,close}:{item:QueuedMessage;close:()=>void}){
 const [text,write]=useState(item.objective);
 const files=useAttachmentDraft(item.attachments);
 const [error,fail]=useState('');
 const [saving,wait]=useState(false);
 const busy=files.busy||saving;
 const original=new Set(item.attachments?.map(a=>a.id));
 function cancel(){
   if(busy)return;
   for(const id of files.attachmentIds)if(!original.has(id))void window.conductor.attachment.discard(id).catch(()=>{});
   close();
 }
 async function save(){
   if(!text.trim()||busy)return;
   wait(true);
   try{
     await window.conductor.task.queueEdit(item.id,text,false,files.attachmentIds);
     close();
   }catch(e){fail(String(e));wait(false);}
 }
 return <Dialog title="Edit queued message" open onClose={cancel} footer={<>
   <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
   <Button disabled={busy||!text.trim()||!!files.errors.length} onClick={()=>void save()}>Save message</Button>
 </>}>
   <div className="space-y-3" onDragOver={files.onDragOver} onDrop={files.onDrop}>
     <textarea className="desk-input min-h-28 w-full text-sm" aria-label="Edit queued message" value={text} maxLength={10000} onChange={e=>write(e.target.value)} onPaste={files.onPaste}/>
     <AttachmentTray attachments={files.attachments} busy={busy} errors={files.errors} progress={files.progress} onPick={()=>void files.pick()} onClearErrors={files.clearErrors}
       onRemove={id=>{if(original.has(id))files.restore(files.attachments.filter(a=>a.id!==id));else void files.remove(id);}}/>
     {error&&<p role="alert" className="text-xs text-destructive-foreground">{error}</p>}
   </div>
 </Dialog>;
}
