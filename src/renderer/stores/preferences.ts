import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ThemeId } from './theme-store';
import type { TerminalAction } from '@shared/desk';

export const shortcuts={new:'Mod+n',palette:'Mod+k',sidebar:'Mod+b',settings:'Mod+,',terminal:'Ctrl+`',files:'Mod+Shift+e',git:'Mod+Shift+g',browser:'Mod+Shift+b',find:'Mod+f',theme:'Mod+Shift+l',focus:'F6'};
export type Command=keyof typeof shortcuts;
export interface ProjectAction {name:string;command:string;port:string;preview?:string}
interface Preferences {
  actions:Record<string,ProjectAction[]>;
  machine:boolean;quotas:boolean;turnUsage:boolean;servers:boolean;lineage:boolean;autoChanges:boolean;autoReview:boolean;
  /** Extra snooze presets, as durations in minutes (built-in presets always show). */
  snoozes:number[];
  /** Favorite (pinned) project ids; they sort first in every project picker. */
  favorites:string[];
  /** Interface language; `system` follows the OS language list. */
  language:import('../lib/i18n/core').LanguagePreference;
  /** Auto-settle finished threads after this many idle days; 0 is off. */
  autoSettleDays:number;
  /** Auto-settle a thread once its linked PR is merged or closed. */
  autoSettlePr:boolean;
  /** Thread keys excluded from auto-settle ("Never auto-settle"). */
  neverSettle:string[];
  overrides:Record<'dark'|'light',import('../lib/theme-import').Overrides>;
  notifications:Record<'completion'|'failure'|'question'|'approval',string>;
  shell:Extract<TerminalAction,{op:'start'}>['shell']; modifiedEnter:boolean;steer:boolean;
  /** Style Markdown in the composer as it is typed. */ liveMarkdown:boolean;
  /** Offer a suggested next prompt above the composer after a Work turn. */ suggestions:boolean;
  activity:'all'|'failures'|'hidden'|'zen';stream:boolean;minimap:boolean;announcements:boolean;
  title:boolean;keepAwake:boolean;wrap:boolean;contrast:boolean;reduceMotion:boolean;
  font:string;width:number;scale:number;time:'system'|'12'|'24';light:ThemeId|'';dark:ThemeId|'';
  bindings:typeof shortcuts;accent:string;showDetails:boolean;twoLines:boolean;previews:boolean;colors:boolean;
}
export const defaults:Preferences={favorites:[],snoozes:[],language:'system',autoSettleDays:0,autoSettlePr:false,neverSettle:[],actions:{},machine:false,quotas:false,turnUsage:true,servers:true,lineage:true,autoChanges:false,autoReview:false,overrides:{dark:{},light:{}},notifications:{completion:"off",failure:"off",question:"off",approval:"off"},shell:'default',modifiedEnter:false,steer:false,liveMarkdown:true,suggestions:true,activity:'all',stream:true,minimap:true,announcements:true,title:false,keepAwake:false,wrap:true,contrast:false,reduceMotion:false,font:'',width:736,scale:100,time:'system',light:'',dark:'',bindings:shortcuts,accent:'',showDetails:true,twoLines:false,previews:true,colors:false};
export const usePreferences=create<Preferences>()(persist(()=>defaults,{name:'conductor.workspace.preferences'}));
export function shortcut(event:KeyboardEvent):Command|undefined {
  const bindings=usePreferences.getState().bindings;
  return (Object.keys(bindings) as Command[]).find(command=>matchesBinding(bindings[command],event,command==='focus'));
}
/** Whether a key event matches a binding such as `Mod+Shift+t`. */
export function matchesBinding(binding:string,event:KeyboardEvent,anyShift=false){
  const keys=binding.toLowerCase().split('+');
  return keys.at(-1)===event.key.toLowerCase()&&
    (keys.includes('mod')?event.metaKey||event.ctrlKey:keys.includes('ctrl')===event.ctrlKey&&keys.includes('meta')===event.metaKey)
    &&keys.includes('alt')===event.altKey&&(keys.includes('shift')===event.shiftKey||anyShift);
}

export function alertUser(kind:keyof Preferences['notifications']){
  if(window.conductor?.desk?.detached)return;
  const mode=usePreferences.getState().notifications[kind];
  if(mode==='off'||typeof Notification==='undefined'||Notification.permission==='denied')return;
  const show=()=>{const n=new Notification('Conductor',{body:({completion:'Work completed',failure:'A task needs attention',approval:'Approval requested',question:'An agent has a question'})[kind],silent:mode==='silent'});n.onclick=()=>window.focus();};
  if(Notification.permission==='granted')show();
  else void Notification.requestPermission().then(p=>{if(p==='granted')show();});
}

if(typeof window!=='undefined')window.addEventListener('storage',event=>{
  if(event.key==='conductor.workspace.preferences')void usePreferences.persist.rehydrate();
});
