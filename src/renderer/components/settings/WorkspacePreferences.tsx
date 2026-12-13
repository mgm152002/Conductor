import {PaletteEditor} from './PaletteEditor';
import {LocalDiagnostics} from './LocalDiagnostics';
import { useState } from 'react';
import { SettingsGroup,SettingsRow,SettingsSection } from './SettingsLayout';
import { shortcuts,usePreferences,type Command } from '../../stores/preferences';
import { THEMES,type ThemeId } from '../../stores/theme-store';
import { Button } from '../ui/primitives';
import { ThreadSettings } from './ThreadSettings';
import { LOCALES, LOCALE_NAMES, isLanguagePreference, useT } from '../../lib/i18n';
const names:Record<Command,string>={new:'New conversation',palette:'Command palette',sidebar:'Toggle sidebar',settings:'Settings',terminal:'Terminal',files:'Files',git:'Source control',browser:'Browser',find:'Find in thread',focus:'Cycle focus',theme:'Toggle light and dark'};
const options={
  machine:'Details · Machine load and memory',quotas:'Details · Agent quotas',turnUsage:'Details · Turn tokens and cost',servers:'Details · Local servers',lineage:'Details · Related threads',
  autoChanges:'Open changes when work finishes',autoReview:'Open reviews when a PR is linked',
  twoLines:'Two-line thread rows',previews:'Hover previews',showDetails:'Thread details card',minimap:'Turn navigation',
  modifiedEnter:'Require ⌘ / Ctrl + Enter to send',steer:'Steer by default when busy',liveMarkdown:'Style Markdown while typing',suggestions:'Suggest a next prompt after each turn',stream:'Show answers while streaming',
  wrap:'Wrap editor lines',colors:'Blue and orange diffs',contrast:'Higher contrast',reduceMotion:'Reduce motion',
  title:'Show thread status in window title',announcements:'Announce timeline updates',keepAwake:'Keep this Mac awake while working',
} as const;
export function WorkspacePreferences(){
  const settings=usePreferences();
  const t=useT();
  const set=usePreferences.setState;
  const [error,report]=useState('');
  function bind(command:Command,value:string){
    const taken=Object.entries(settings.bindings).find(([k,v])=>k!==command&&value&&v.toLowerCase()===value.toLowerCase());
    if(taken){report('Already assigned to '+names[taken[0] as Command]);return;}
    report('');set({bindings:{...settings.bindings,[command]:value}});
  }
  return <>
    <SettingsSection title={t('settings.section.workspace')}><SettingsGroup>
      <SettingsRow title={t('settings.language')} control={<select aria-label={t('settings.language')} value={settings.language} onChange={e=>{if(isLanguagePreference(e.target.value))set({language:e.target.value});}}><option value="system">{t('settings.language.system')}</option>{LOCALES.map(l=><option key={l} value={l} lang={l}>{LOCALE_NAMES[l]}</option>)}</select>}/>
      {(['light','dark'] as const).map(mode=><SettingsRow key={mode} title={mode==='light'?'Light theme':'Dark theme'} control={<select aria-label={mode+' palette'} value={settings[mode]} onChange={e=>set({[mode]:e.target.value as ThemeId})}><option value="">Use selected theme</option>{THEMES.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select>}/>)}
      <SettingsRow title="Action color" control={<><input type="color" aria-label="Action color" value={settings.accent||'#3557db'} onChange={e=>set({accent:e.target.value})}/><Button size="xs" variant="ghost" onClick={()=>set({accent:''})}>Reset</Button></>}/>
      <SettingsRow title="Conversation width" control={<><input aria-label="Conversation width" type="range" value={settings.width} min="520" max="1440" step="8" onChange={e=>set({width:Number(e.target.value)})}/>{settings.width}px</>}/>
      <SettingsRow title="Interface size" control={<><input type="range" aria-label="Interface size" value={settings.scale} min="85" max="130" step="5" onChange={e=>set({scale:Number(e.target.value)})}/>{settings.scale}%</>}/>
      <SettingsRow title="Font" control={<select aria-label="Font" value={settings.font} onChange={e=>set({font:e.target.value})}><option value="">System</option>{['Inter Variable','Helvetica Neue','Georgia','Menlo'].map(f=><option key={f}>{f}</option>)}</select>}/>
      <SettingsRow title={t('settings.timeFormat')} control={<select aria-label={t('settings.timeFormat')} value={settings.time} onChange={e=>set({time:e.target.value as typeof settings.time})}><option value="system">System</option><option value="12">12-hour</option><option value="24">24-hour</option></select>}/>
      <SettingsRow title="Terminal shell" control={<select value={settings.shell} onChange={e=>set({shell:e.target.value as typeof settings.shell})}>{['default','zsh','bash','sh'].map(s=><option key={s}>{s}</option>)}</select>}/>
      <SettingsRow title="Agent activity" control={<select value={settings.activity} onChange={e=>set({activity:e.target.value as typeof settings.activity})}><option value="all">All tools</option><option value="failures">Failures after completion</option><option value="hidden">Hide tools</option><option value="zen">Final answer only</option></select>}/>
      {(Object.keys(options) as (keyof typeof options)[]).map(key=><SettingsRow key={key} title={options[key]} control={<input type="checkbox" aria-label={options[key]} checked={settings[key]} onChange={()=>set({[key]:!settings[key]})}/>}/>)}
    </SettingsGroup></SettingsSection>
    <ThreadSettings/>
    <PaletteEditor/>
    <SettingsSection title={t('settings.section.shortcuts')}  action={<Button size="xs" variant="ghost" onClick={()=>{set({bindings:shortcuts});report('');}}>Restore defaults</Button>}>
      <p className="px-3 text-xs text-muted-foreground">Focus a shortcut and press its replacement. Backspace clears it. Mod is ⌘ or Ctrl.</p>
      {error&&<p role="alert" className="text-xs text-warning">{error}</p>}
      <SettingsGroup>{(Object.keys(names) as Command[]).map(key=><SettingsRow key={key} title={names[key]} control={<input className="desk-input w-40 text-center font-mono text-xs" aria-label={'Shortcut for '+names[key]} readOnly value={settings.bindings[key]||'Unassigned'} onKeyDown={e=>{
        if(e.key==='Tab')return;
        e.preventDefault();e.stopPropagation();
        if(e.key==='Backspace'||e.key==='Delete'){bind(key,'');return;}
        if(e.key==='Escape'){e.currentTarget.blur();return;}
        if(['Control','Meta','Shift','Alt'].includes(e.key)||(!e.metaKey&&!e.ctrlKey&&!e.altKey&&!/^F\d+$/.test(e.key)))return;
        bind(key,[e.metaKey?'Mod':e.ctrlKey?'Ctrl':'',e.altKey?'Alt':'',e.shiftKey?'Shift':'',e.key.toLowerCase()].filter(Boolean).join('+'));
      }}/>}/>)}</SettingsGroup>
    </SettingsSection>
    <SettingsSection title={t('settings.section.notifications')}><SettingsGroup>{(['completion','failure','question','approval'] as const).map(key=><SettingsRow key={key} title={key[0]!.toUpperCase()+key.slice(1)} control={<select aria-label={key+' alerts'} value={settings.notifications[key]} onChange={e=>set({notifications:{...settings.notifications,[key]:e.target.value}})}><option value="off">In app</option><option value="silent">Desktop · silent</option><option value="sound">Desktop · sound</option></select>}/>)}</SettingsGroup></SettingsSection>
    <LocalDiagnostics title={t('settings.section.diagnostics')}/>
  </>;
}
