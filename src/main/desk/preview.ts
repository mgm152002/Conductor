import { screen,WebContentsView, type BrowserWindow } from 'electron';
import type { PreviewAction, PageInfo } from '@shared/desk';

function allowed(url:string) {
  try { return ['http:','https:'].includes(new URL(url).protocol); } catch { return false; }
}
export class Previews {
  private pages=new Map<string,WebContentsView>();
  constructor(private window:BrowserWindow){}
  close(key?:string){
    for(const [id,page] of this.pages) if(!key||id===key){
      this.pages.delete(id);
      if(!this.window.isDestroyed()) this.window.contentView.removeChildView(page);
      if(!page.webContents.isDestroyed()) page.webContents.close();
    }
  }
  async handle(key:string,action:PreviewAction):Promise<PageInfo>{
    let page=this.pages.get(key);
    const empty={url:'',title:''};
    if(action.op==='close'){this.close(key);return empty;}
    if(!page){
      if(action.op!=='load') return empty;
      if(!allowed(action.url)) throw new Error('Only HTTP and HTTPS pages are supported');
      if(this.pages.size>=16) throw new Error('Close a preview tab first');
      page=new WebContentsView({webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true,partition:'conductor-preview'}});
      page.setVisible(false);
      const contents=page.webContents;
      contents.session.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));
      contents.session.setPermissionCheckHandler(()=>false);
      contents.setWindowOpenHandler(()=>({action:'deny'}));
      contents.on('will-navigate',(event,url)=>{if(!allowed(url))event.preventDefault();});
      contents.on('will-redirect',(event,url)=>{if(!allowed(url))event.preventDefault();});
      this.window.contentView.addChildView(page);
      this.pages.set(key,page);
    }
    const wc=page.webContents;
    switch(action.op){
      case 'load':
        if(!allowed(action.url)) throw new Error('Only HTTP and HTTPS pages are supported');
        await wc.loadURL(action.url);break;
      case 'show':{
        const {width,height}=this.window.getContentBounds();
        const w=Math.min(action.width,width-action.x),h=Math.min(action.height,height-action.y);
        if(w<=0||h<=0){page.setVisible(false);break;}
        page.setBounds({x:action.x,y:action.y,width:w,height:h});
        wc.setZoomFactor(action.zoom);
        page.setVisible(true);break;
      }
      case 'hide':
        page.setVisible(false);
        void wc.executeJavaScriptInIsolatedWorld(1001,[{code:'globalThis.cancelConductorPick?.()'}]).catch(()=>{});
        break;
      case 'reload':wc.reload();break;
      case 'back':if(wc.navigationHistory.canGoBack())wc.navigationHistory.goBack();break;
      case 'forward':if(wc.navigationHistory.canGoForward())wc.navigationHistory.goForward();break;
      case 'find':if(action.text)wc.findInPage(action.text);else wc.stopFindInPage('clearSelection');break;
      case 'inspect':wc.openDevTools({mode:'detach'});break;
      case 'scheme':{
        if(!wc.debugger.isAttached())wc.debugger.attach();
        await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{features:action.value==='system'?[]:[{name:'prefers-color-scheme',value:action.value}]});
        break;
      }
      case 'frame':{
        if(!page.getVisible())throw new Error('Preview hidden. Recording stopped.');
        const cursor=screen.getCursorScreenPoint(),origin=this.window.getContentBounds(),rect=page.getBounds();
        const frame=await wc.capturePage();
        const image=frame.getSize().width>1440?frame.resize({width:1440}):frame;
        return {url:wc.getURL(),title:wc.getTitle(),image:'data:image/jpeg;base64,'+image.toJPEG(84).toString('base64'),cursor:{x:(cursor.x-origin.x-rect.x)/rect.width,y:(cursor.y-origin.y-rect.y)/rect.height}};
      }
      case 'pick':{
        // This fixed isolated-world script reads structure only. Page scripts
        // never receive the application preload or a channel back to the app.
        const selector:unknown=await wc.executeJavaScriptInIsolatedWorld(1001,[{code:`new Promise(resolve=>{
          const controller=new AbortController();
          const opts={capture:true,signal:controller.signal};
          globalThis.cancelConductorPick?.();
          const finish=value=>{delete globalThis.cancelConductorPick;controller.abort();clearTimeout(timer);resolve(value)};
          globalThis.cancelConductorPick=()=>finish('');
          const timer=setTimeout(()=>finish(''),30000);
          window.addEventListener('keydown',e=>{if(e.key==='Escape')finish('')},opts);
          window.addEventListener('click',e=>{
            if(!e.isTrusted)return;
            e.preventDefault();e.stopImmediatePropagation();
            const path=[];
            for(let el=e.target;el instanceof Element&&path.length<6;el=el.parentElement){
              if(el.id){path.unshift('#'+CSS.escape(el.id.slice(0,100)));break;}
              let i=1;
              for(let prev=el.previousElementSibling;prev;prev=prev.previousElementSibling)i++;
              path.unshift(el.localName+':nth-child('+i+')');
            }
            finish(path.join(' > '));
          },opts);
        })`}]);
        if(!selector||typeof selector!=='string')return empty;
        return {url:wc.getURL(),title:wc.getTitle(),selector:selector.slice(0,512),image:(await wc.capturePage()).toDataURL()};
      }
      case 'capture':return {url:wc.getURL(),title:wc.getTitle(),image:(await wc.capturePage()).toDataURL()};
    }
    return {url:wc.getURL(),title:wc.getTitle()};
  }
}
