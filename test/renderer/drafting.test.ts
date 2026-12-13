import {describe,expect,it} from 'vitest';
import { editMarkdown } from '../../src/renderer/components/chat/drafting';
import { activeToken } from '../../src/renderer/lib/mentions';
describe('composer editing',()=>{
  it('continues nested lists and ends an empty list',()=>{
    expect(editMarkdown('  4. hello',10,10,'Enter',false,true)?.text).toEqual('  4. hello\n  5. ');
    expect(editMarkdown('> - [x] done',12,12,'Enter',false,true)?.text).toEqual('> - [x] done\n> - [ ] ');
    expect(editMarkdown('- ',2,2,'Enter',false,true)?.text).toEqual('');
  });
  it('wraps a selection and selects its contents',()=>{
    expect(editMarkdown('hi bob',3,6,'b',true,false)).toEqual({text:'hi **bob**',start:5,end:8});
  });
  it('indents blocks, preserving tab for focus when empty',()=>{
    expect(editMarkdown('a\nb',0,3,'Tab',false,false)?.text).toBe('  a\n  b');
    expect(editMarkdown('',0,0,'Tab',false,false)).toBeUndefined();
  });
  it('recognizes skill and PR references at word boundaries',()=>{
    expect(activeToken('see #123',8)?.trigger).toBe('#');
    expect(activeToken('$audit',6)?.trigger).toBe('$');
    expect(activeToken('a#b',3)).toBeNull();
  });
});

import {importColors} from '../../src/renderer/lib/theme-import';
import {imageRuns,workImages} from '../../src/renderer/lib/screenshots';
describe('workspace display',()=>{
  it('groups adjacent local screenshots without rewriting code or web links',()=>{
    const text='Review\n\n![A](a.png)\n![B](<b c.jpg>)\n\nDone';
    expect(imageRuns(text)).toEqual(['Review',[{name:'A',path:'a.png'},{name:'B',path:'b c.jpg'}],'\nDone']);
    for(const s of ['~~~\n![A](a.png)\n~~~','![A](https://example.test/a.png)','inline ![A](a.png)','![A](data:image/png;base64,abc)'])expect(imageRuns(s)).toEqual([s]);
  });
  it('deduplicates image views by snapshot while retaining successive versions',()=>{
    const entry={id:'1',at:'',tone:'neutral' as const,icon:'read' as const,label:'Viewed',imagePath:'screen.png',screenshots:['first']};
    expect(workImages([entry,entry,{...entry,screenshots:['next']}]).map(s=>s.hash)).toEqual(['first','next']);
  });
  it('imports supported theme tokens from commented JSON and rejects CSS',()=>{
    expect(importColors('{colors:{"editor.background":"#121212", "sideBar.foreground":"#ffffff",},}')).toMatchObject({canvas:'#121212',sidebarForeground:'#ffffff'});
    expect(()=>importColors('{"text":"url(file:///bad)"}')).toThrow();
  });
});
