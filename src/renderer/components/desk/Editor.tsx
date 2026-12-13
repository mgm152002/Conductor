import { useEffect,useRef,useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { ArrowUp,File,Folder,ExternalLink,RefreshCw,Save,TextQuote,X } from 'lucide-react';
import type { FileEntry, DocumentFile, Input } from '@shared/desk';
import { useThemeStore } from '../../stores/theme-store';
import { usePreferences } from '../../stores/preferences';
import { errorText,Tool,insertContext } from './controls';

type External=Input<'desk.open'>['editor'];
type BufferFile=DocumentFile&{original:string};
const buffers=new Map<string,Record<string,BufferFile>>();
export default function Editor({taskId,review,reveal}:{taskId:string;review:(line:string)=>void;/** A file to show, e.g. from a context chip. */reveal?:{path:string}|null}){
  const [dir,setDir]=useState('');
  const [file,setFile]=useState('');
  const [entries,setEntries]=useState<FileEntry[]>([]);
  const [query,setQuery]=useState('');
  const [docs,setDocs]=useState<Record<string,BufferFile>>(()=>buffers.get(taskId)??{});
  const [error,fail]=useState('');
  const [language,setLanguage]=useState<LanguageSupport>();
  const [external,setExternal]=useState<External>(()=>localStorage.getItem('conductor.editor') as External||'Finder');
  const [revision,reload]=useState(0);
  const [saving,setSaving]=useState(false);
  const view=useRef<EditorView|null>(null);
  const theme=useThemeStore(s=>s.appearance);
  const wrap=usePreferences(s=>s.wrap);
  const current=docs[file];
  const dirty=current&&current.text!==current.original;
  useEffect(()=>{
    let alive=true;
    void window.conductor.desk.files(taskId,dir).then(list=>{if(alive){setEntries(list);fail('');}}).catch(e=>{if(alive)fail(errorText(e));});
    return ()=>{alive=false;};
  },[taskId,dir,revision]);
  useEffect(()=>{
    let alive=true;
    setLanguage(undefined);
    void LanguageDescription.matchFilename(languages,file)?.load().then(lang=>{if(alive)setLanguage(lang);}).catch(()=>{});
    return ()=>{alive=false;};
  },[file]);
  useEffect(()=>{
    const changed=Object.entries(docs).filter(([,d])=>d.text!==d.original);
    if(changed.length)buffers.set(taskId,Object.fromEntries(changed));else buffers.delete(taskId);
  },[docs,taskId]);
  useEffect(()=>{
    if(reveal)void open(reveal.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  },[reveal]);
  async function open(path:string,refresh=false){
    if(!refresh&&docs[path]){setFile(path);return;}
    if(refresh&&dirty&&!confirm('Discard unsaved edits and reload?'))return;
    try{
      const data=await window.conductor.desk.read(taskId,path);
      setDocs(old=>({...old,[path]:{...data,original:data.text}}));setFile(path);fail('');
    }catch(e){fail(errorText(e));}
  }
  async function save(){
    if(!dirty||saving)return;
    setSaving(true);
    try{
      const data=await window.conductor.desk.save({taskId,path:file,text:current.text,revision:current.revision});
      setDocs(old=>({...old,[file]:{...data,text:old[file]?.text??data.text,original:data.text}}));fail('');
    }catch(e){fail(errorText(e));}finally{setSaving(false);}
  }
  function quote(){
    const state=view.current?.state;
    if(!state)return;
    const {from,to}=state.selection.main;
    const a=state.doc.lineAt(from),b=state.doc.lineAt(Math.max(from,to-1));
    review(file+':'+a.number+(b.number!==a.number?'-'+b.number:'')+'\n'+(from===to?a.text:state.sliceDoc(from,to)));
  }
  return <div className="flex h-full min-h-0 flex-col text-xs" onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='s'){e.preventDefault();void save();}}}>
    <div className="desk-bar">
      <button onClick={()=>setFile('')} aria-pressed={!file}>Explorer</button>
      {Object.entries(docs).map(([path,d])=><button key={path} title={path} aria-pressed={path===file} onClick={()=>setFile(path)}>{d.text!==d.original?'● ':''}{path.split('/').pop()}</button>)}
      {file&&<Tool icon={X} label="Close file" disabled={saving} click={()=>{
        if(dirty&&!confirm('Discard unsaved edits?'))return;
        const next={...docs};delete next[file];setDocs(next);setFile('');
      }}/>}
    </div>
    <div className="desk-bar">
      {file?<><Tool icon={Save} label="Save file" disabled={!dirty||saving} click={()=>void save()}>Save</Tool>
        <Tool icon={TextQuote} label="Review selection or current line" click={quote}>Review</Tool>
        <button onClick={()=>insertContext({kind:'file',label:file,payload:'@'+file,source:{path:file}})}>Mention</button></>:<>
        <Tool icon={ArrowUp} label="Parent folder" disabled={!dir} click={()=>{setDir(dir.split('/').slice(0,-1).join('/'));setQuery('');}}/>
        <input className="flex-1" placeholder="Filter files" value={query} onChange={e=>setQuery(e.target.value)}/></>}
      <Tool icon={RefreshCw} label="Reload" click={()=>file?void open(file,true):reload(v=>v+1)}/>
      <select aria-label="External editor" className="max-w-32" value={external} onChange={e=>{setExternal(e.target.value as External);localStorage.setItem('conductor.editor',e.target.value);}}>
        {['Finder','Visual Studio Code','Cursor','Zed','Sublime Text'].map(s=><option key={s}>{s}</option>)}
      </select>
      <Tool icon={ExternalLink} label={'Open in '+external} click={()=>void window.conductor.desk.open({taskId,path:file||dir,editor:external}).catch(e=>fail(errorText(e)))}/>
    </div>
    <div className="truncate border-b border-border px-3 py-2 text-muted-foreground" title={file||dir}>{file||dir||'Workspace'}</div>
    {error&&<div role="alert" className="p-2 text-warning">{error}</div>}
    {current?<CodeMirror key={file} className="desk-editor min-h-0 flex-1 overflow-hidden" theme={theme} value={current.text}
      onCreateEditor={editor=>{view.current=editor;}} extensions={[...(language?[language]:[]),...(wrap?[EditorView.lineWrapping]:[])]}
      onChange={text=>setDocs(old=>({...old,[file]:{...old[file]!,text}}))}/>:
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {entries.filter(e=>e.name.toLowerCase().includes(query.toLowerCase())).map(e=>{
          const path=dir?dir+'/'+e.name:e.name;
          return <button key={path} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent"
            onClick={()=>{if(e.directory){setDir(path);setQuery('');}else void open(path);}}>
            {e.directory?<Folder size={14} className="shrink-0 text-primary"/>:<File size={14} className="shrink-0 text-muted-foreground"/>}<span className="truncate">{e.name}</span></button>;
        })}
      </div>}
  </div>;
}
