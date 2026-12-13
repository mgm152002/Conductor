import { useEffect,useState } from 'react';
import type { AttachmentPreview } from '@shared/attachments';
export function MediaPlayer({preview}:{preview:Extract<AttachmentPreview,{format:'media'}>}){
  const [src,setSrc]=useState('');
  const [error,fail]=useState(false);
  useEffect(()=>{
    const data=Uint8Array.from(atob(preview.dataBase64),c=>c.charCodeAt(0));
    const url=URL.createObjectURL(new Blob([data],{type:preview.mimeType}));
    setSrc(url);fail(false);
    return ()=>URL.revokeObjectURL(url);
  },[preview]);
  if(error)return <p role="alert">This media format could not be played.</p>;
  if(!src)return null;
  return preview.mimeType.startsWith('audio/')?<audio className="w-full" controls src={src} onError={()=>fail(true)}/>:<video className="mx-auto max-h-[55vh] max-w-full" controls src={src} onError={()=>fail(true)}/>;
}
