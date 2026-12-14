import {createHash} from 'node:crypto';
import {closeSync,constants,existsSync,fstatSync,mkdirSync,openSync,readFileSync,readdirSync,realpathSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const limit=12*1024*1024;
const maxCache=256*1024*1024;
const digestPattern=/^[a-f0-9]{64}$/;
function mime(b:Buffer){
 if(b.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'image/png';
 if(b.subarray(0,3).toString('hex')==='ffd8ff')return 'image/jpeg';
 if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp';
 if(/^GIF8[79]a/.test(b.toString('ascii',0,6)))return 'image/gif';
 return undefined;
}
function readImage(path:string){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
   const info=fstatSync(fd);
   if(!info.isFile()||info.size>limit)return;
   const data=readFileSync(fd);
   if(data.length<=limit&&mime(data))return data;
 }finally{closeSync(fd);}
}
function withinDir(real:string,dir:string|undefined):boolean{
 if(!dir)return false;
 try{
   const base=realpathSync(dir);
   return real===base||real.startsWith(base.endsWith(sep)?base:base+sep);
 }catch{return false;}
}
function localImage(root:string|undefined,path:string){
 if(!/\.(?:jpe?g|png|webp|gif)$/i.test(path))return;
 let absolute=path.startsWith('file://')?fileURLToPath(path):path;
 if(absolute.startsWith('~/'))absolute=join(homedir(),absolute.slice(2));
 if(!root&&!absolute.startsWith('/'))return;
 let real:string;
 try{real=realpathSync(resolve(root??'/',absolute));}catch{return;}
 if(![root,homedir(),tmpdir(),'/tmp','/private/tmp','/private/var/folders'].some(dir=>withinDir(real,dir)))return;
 return readImage(real);
}
const object=(v:unknown)=>v&&typeof v==='object'?v as Record<string,unknown>:undefined;
// A bounded local cache, separate from general blobs. Provider output only
// carries content hashes through SQLite, streaming events and chat history.
export class Screenshots{
 private entries=new Map<string,number>();
 private total=0;
 private loaded=false;
 constructor(private folder:string){}
 private store(bytes:Buffer){
   if(!this.loaded){
     mkdirSync(this.folder,{recursive:true,mode:0o700});
     const files=readdirSync(this.folder).filter(k=>digestPattern.test(k)).map(k=>({k,stat:statSync(join(this.folder,k))})).sort((a,b)=>a.stat.mtimeMs-b.stat.mtimeMs);
     for(const {k,stat} of files){this.entries.set(k,stat.size);this.total+=stat.size;}
     this.loaded=true;
   }
   const hash=createHash('sha256').update(bytes).digest('hex');
   const path=join(this.folder,hash);
   if(!existsSync(path))writeFileSync(path,bytes,{flag:'wx',mode:0o600});
   this.total+=bytes.length-(this.entries.get(hash)??0);
   this.entries.delete(hash);this.entries.set(hash,bytes.length);
   for(const [key,size] of this.entries){
     if(this.total<=maxCache)break;
     const file=join(this.folder,key);
     if(existsSync(file))unlinkSync(file);
     this.entries.delete(key);this.total-=size;
   }
   return hash;
 }
 capture(blocks:unknown,root?:string,path?:string):{screenshots?:string[]}{
   const keys=new Set<string>();
   try{
     if(path){
       const bytes=localImage(root,path);
       if(bytes)keys.add(this.store(bytes));
     }
     if(Array.isArray(blocks))for(const raw of blocks){
       const outer=object(raw);
       const block=outer?.type==='content'?object(outer.content):outer;
       if(block?.type!=='image')continue;
       const data=block.data??object(block.source)?.data;
       if(typeof data!=='string'||data.length>limit*4/3)continue;
       const bytes=Buffer.from(data,'base64');
       if(mime(bytes))keys.add(this.store(bytes));
       if(keys.size>=12)break;
     }
   }catch{/* A missing image must never stop an agent run. */}
   return keys.size?{screenshots:[...keys]}:{};
 }
 read(input:{hash?:string;path?:string},root?:string){
   const b=input.hash&&digestPattern.test(input.hash)?readImage(join(this.folder,input.hash)):input.path?localImage(root,input.path):undefined;
   if(!b)throw new Error('Screenshot unavailable');
   return 'data:'+mime(b)+';base64,'+b.toString('base64');
 }
}
