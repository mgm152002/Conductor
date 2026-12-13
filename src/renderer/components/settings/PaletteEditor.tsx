import {useRef,useState} from 'react';
import { THEME_COLOR_ROLES } from '@shared/theme-palettes';
import {importColors,type Overrides} from '../../lib/theme-import';
import {usePreferences} from '../../stores/preferences';
import {useThemeStore} from '../../stores/theme-store';
import {roleVariable} from '../../hooks/useSystemAppearance';
import {Button} from '../ui/primitives';
import {SettingsGroup,SettingsSection} from './SettingsLayout';
function effective(role:typeof THEME_COLOR_ROLES[number]){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue(roleVariable(role)).trim();
  ctx.fillRect(0,0,1,1);
  return '#'+Array.from(ctx.getImageData(0,0,1,1).data,x=>x.toString(16).padStart(2,'0')).join('');
}
export function PaletteEditor(){
  const mode=useThemeStore(s=>s.appearance);
  const overrides=usePreferences(s=>s.overrides);
  const colors=overrides[mode];
  const [error,fail]=useState('');
  const [open,toggle]=useState(false);
  const [search,filter]=useState('');
  const picker=useRef<HTMLInputElement>(null);
  function set(next:Overrides){usePreferences.setState({overrides:{...overrides,[mode]:next}});}
  function download(){
    const colors=Object.fromEntries(THEME_COLOR_ROLES.map(role=>[role,effective(role)]));
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({mode,colors},null,2)],{type:'application/json'}));
    a.download='conductor-'+mode+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  }
  return <SettingsSection title={'Customize '+mode+' colors'} action={<>
    <input hidden type="file" accept=".json,.jsonc" ref={picker} onChange={async e=>{
      const f=e.target.files?.[0];e.target.value='';if(!f)return;
      try{if(f.size>1024*1024)throw new Error('Choose a theme under 1 MB');set(importColors(await f.text()));fail('');toggle(true);}
      catch(e){fail(String(e));}
    }}/>
    <Button size="xs" variant="ghost" onClick={()=>picker.current?.click()}>Import JSON</Button>
    <Button size="xs" variant="ghost" onClick={download}>Export</Button>
    <Button size="xs" variant="outline" onClick={()=>set({})}>Reset colors</Button>
  </>}>
    {error&&<p role="alert" className="text-xs">{error}</p>}
    <SettingsGroup><details onToggle={e=>toggle(e.currentTarget.open)} open={open} className="p-3 text-xs">
      <summary className="cursor-pointer">Palette editor · {Object.keys(colors).length} overrides</summary>
      <p className="my-2 text-muted-foreground">Imports Conductor palettes and VS Code interface colors. Overrides apply to the current appearance.</p>
      <input placeholder="Filter colors" className="desk-input w-full" value={search} onChange={e=>filter(e.target.value)}/>
      {open&&<div className="mt-2 grid max-h-80 grid-cols-2 gap-2 overflow-auto">
      {THEME_COLOR_ROLES.filter(r=>r.toLowerCase().includes(search.toLowerCase())).map(role=><label className="flex items-center gap-2 rounded border border-border px-2 py-1" key={role}>
        <input type="color" value={(colors[role]??effective(role)).slice(0,7)} onChange={e=>set({...colors,[role]:e.target.value})}/>
        <span className="min-w-0 flex-1 truncate capitalize">{role.replace(/[A-Z]/g,c=>' '+c.toLowerCase())}</span>
        {colors[role]&&<button onClick={()=>{const next={...colors};delete next[role];set(next);}}>Reset</button>}
      </label>)}</div>}
    </details></SettingsGroup>
  </SettingsSection>;
}
