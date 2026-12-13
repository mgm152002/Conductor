import { constants } from 'node:fs';
import { open, realpath, readdir, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { DocumentFile, FileEntry } from '@shared/desk';

export async function within(root:string, path:string):Promise<string> {
  if (isAbsolute(path) || path.split(/[\\/]/).some(s=>s==='..'||s.toLowerCase()==='.git') || path.includes('\0')) throw new Error('Outside the workspace');
  const base=await realpath(root);
  const target=resolve(base,path);
  if (await realpath(target)!==target || (target!==base && !target.startsWith(base+sep))) throw new Error('Links outside the workspace are unavailable');
  return target;
}
export async function listFiles(root:string,path:string):Promise<FileEntry[]> {
  const entries=await readdir(await within(root,path),{withFileTypes:true});
  return entries.filter(e=>(e.isDirectory()||e.isFile())&&e.name.toLowerCase()!=='.git')
    .map(e=>({name:e.name,directory:e.isDirectory()}))
    .sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name));
}
const digest=(path:string,text:string)=>createHash('sha256').update(path).update('\0').update(text).digest('hex');
async function read(path:string) {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>768*1024) throw new Error('Choose a text file smaller than 768 KiB');
    const bytes=await file.readFile();
    if(bytes.includes(0)) throw new Error('Binary file. Open in an external editor.');
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    return {text,revision:digest(path,text),mode:stat.mode};
  } finally { await file.close(); }
}
export async function loadDocument(root:string,path:string):Promise<DocumentFile> {
  return read(await within(root,path));
}
const writing=new Set<string>();
export async function saveDocument(root:string,path:string,doc:DocumentFile):Promise<DocumentFile> {
  if(Buffer.byteLength(doc.text)>768*1024) throw new Error('File exceeds the editor limit of 768 KiB');
  const target=await within(root,path);
  if(writing.has(target)) throw new Error('A save is already in progress');
  writing.add(target);
  const temp=join(dirname(target),'.conductor-'+randomUUID());
  try {
    const current=await read(target);
    const file=await open(temp,'wx',0o600);
    try { await file.writeFile(doc.text); await file.chmod(current.mode & 0o777); } finally { await file.close(); }
    if((await loadDocument(root,path)).revision!==doc.revision) throw new Error('File changed on disk. Copy your edits before reloading.');
    await rename(temp,target);
    return {text:doc.text,revision:digest(target,doc.text)};
  } finally { writing.delete(target); await unlink(temp).catch(()=>{}); }
}
