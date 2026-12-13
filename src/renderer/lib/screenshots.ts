import type {WorkEntry} from './timeline';

export type Shot={name:string;hash?:string;path?:string;artifactId?:string};
export function workImages(entries:WorkEntry[]):Shot[]{
 const seen=new Set<string>();
 const images:Shot[]=[];
 for(const entry of entries){
   const path=entry.imagePath;
   const name=path?.split('/').pop()||'Screenshot';
   for(const key of entry.screenshots?.length?entry.screenshots:path?[path]:[]){
     if(seen.has(key))continue;
     seen.add(key);
     images.push(key===path?{name,path}:{name,hash:key,...(path?{path}:{})});
   }
 }
 return images;
}

// Collect consecutive standalone Markdown images, preserving prose, fenced
// code examples and remote URLs for the existing Markdown renderer.
export function imageRuns(text:string):(string|Shot[])[]{
 if(!text.includes('!['))return [text];
 const parts:(string|Shot[])[]=[];
 let start=0,offset=0,fence='';
 for(const line of text.split('\n')){
   const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
   if(marker){
     if(!fence)fence=marker;
     else if(marker[0]===fence[0]&&marker.length>=fence.length&&line.trim()===marker)fence='';
   }else if(!fence&&!/^ {4}|^\t/.test(line)&&line.includes('![')){
     const matches=[...line.matchAll(/!\[([^\]]*)\]\((?:<([^>]+)>|([^()]+))\)/g)];
     const shots:Shot[]=[];
     let last=0;
     for(const match of matches){
       if(line.slice(last,match.index).trim())break;
       const url=(match[2]??match[3]!).trim();
       if(!/\.(?:png|webp|gif|jpe?g)$/i.test(url)||/^(?!file:\/\/)[\w+-]+:|^\/\//i.test(url))break;
       let path=url;
       try{if(!url.startsWith('file:'))path=decodeURIComponent(url);}catch{break;}
       shots.push({path,name:match[1]||path.split('/').pop()||'Screenshot'});
       last=match.index+match[0].length;
     }
     if(shots.length===matches.length&&shots.length&&!line.slice(last).trim()){
       const prose=text.slice(start,offset).trimEnd();
       if(prose)parts.push(prose);
       const previous=parts.at(-1);
       if(Array.isArray(previous))previous.push(...shots);else parts.push(shots);
       start=offset+line.length+1;
     }
   }
   offset+=line.length+1;
 }
 if(!parts.length)return [text];
 if(text.slice(start).trim())parts.push(text.slice(start));
 return parts;
}
