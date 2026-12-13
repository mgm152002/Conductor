import JSON5 from 'json5';
import {THEME_COLOR_ROLES,type ThemeColorRole} from '@shared/theme-palettes';
export type Overrides=Partial<Record<ThemeColorRole,string>>;
const vscode:Record<string,ThemeColorRole[]>={
  'editor.background':['canvas','codeBackground'],'editor.foreground':['text','codeForeground'],
  'sideBar.background':['sidebar'],'sideBar.foreground':['sidebarForeground'],'sideBar.border':['sidebarBorder'],
  'list.hoverBackground':['sidebarRowHover'],'list.activeSelectionBackground':['sidebarRowSelected','sidebarRowActive'],
  'panel.background':['surface','surfaceRaised'],'panel.border':['border'],'editorWidget.background':['surfaceOverlay'],
  'button.background':['messageAction','accent'],'button.foreground':['messageActionForeground','accentForeground'],
  'focusBorder':['focus'],'input.background':['input'],'descriptionForeground':['mutedForeground','sidebarMutedForeground'],
  'terminal.background':['terminalBackground'],'terminal.foreground':['terminalForeground'],'terminalCursor.foreground':['terminalCursor'],
  'terminal.selectionBackground':['terminalSelection'],'editor.findMatchBackground':['searchMatchActiveBackground'],
};
export function importColors(text:string):Overrides{
  const value:unknown=JSON5.parse(text);
  if(!value||typeof value!=='object')throw new Error('Expected theme JSON');
  const map='colors' in value?value.colors:value;
  if(!map||typeof map!=='object')throw new Error('Missing theme colors');
  const result:Overrides={};
  for(const [key,color] of Object.entries(map)){
    if(typeof color!=='string'||!/^#(?:[a-f0-9]{6}|[a-f0-9]{8})$/i.test(color))continue;
    if(THEME_COLOR_ROLES.includes(key as ThemeColorRole))result[key as ThemeColorRole]=color;
    if(Object.hasOwn(vscode,key))for(const role of vscode[key]!)result[role]=color;
  }
  if(!Object.keys(result).length)throw new Error('No supported hexadecimal colors in this theme.');
  return result;
}
