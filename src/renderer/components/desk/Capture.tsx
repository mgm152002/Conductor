import {useState} from 'react';
import {ScanLine} from 'lucide-react';
import {Tool,insertContext,errorText} from './controls';
import {Dialog} from '../ui/primitives';

export function Capture(){
  const [open,show]=useState(false);
  const [choices,list]=useState<{id:string;name:string}[]>([]);
  const [error,fail]=useState('');
  async function pick(){
    show(true);fail('');list([]);
    try{
      const sources=await window.conductor.desk.windows();
      list(sources);
      if(!sources.length)fail('No windows available. Check macOS Screen Recording permissions.');
    }catch(e){fail(errorText(e));}
  }
  async function attach(id:string){
    try{
      const [source]=await window.conductor.desk.windows(id);
      if(!source?.image)throw new Error('Window unavailable. Check macOS Screen Recording permissions.');
      const bytes=Uint8Array.from(atob(source.image.split(',')[1]!),c=>c.charCodeAt(0));
      insertContext('Window: '+source.name,new File([bytes],'window.png',{type:'image/png'}));
      show(false);
    }catch(e){fail(errorText(e));}
  }
  return <><Tool icon={ScanLine} label="Capture a window" click={()=>void pick()}/>
    <Dialog open={open} title="Capture a window" description="Select a window to add its title and screenshot to your draft." onClose={()=>show(false)}>
      {error&&<p role="alert">{error}</p>}
      <div className="max-h-80 overflow-auto">{choices.map(s=><button type="button" className="block w-full truncate rounded-md px-3 py-2 text-left text-sm hover:bg-accent" key={s.id} onClick={()=>void attach(s.id)}>{s.name||s.id}</button>)}</div>
    </Dialog></>;
}
