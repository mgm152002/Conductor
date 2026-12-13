import {useEffect,useMemo,useSyncExternalStore} from 'react';
import type {RepoAction,RepoConfigView} from '@shared/repo-config';
import {usePreferences,type ProjectAction} from '../../stores/preferences';

// Project actions = the repository's checked-in actions (.conductor/config.json)
// plus the user's local ones. A local action with the same name as a repo
// action replaces it in place; other local actions follow the repo's.

export interface MergedAction extends ProjectAction {repo?:boolean;overridden?:boolean;hotkey?:string;preview?:string}

export function fromRepo(action:RepoAction):MergedAction{
  const port=action.preview?new URL(action.preview).port:'';
  return {name:action.name,command:action.command,port,repo:true,...(action.hotkey?{hotkey:action.hotkey}:{}),...(action.preview?{preview:action.preview}:{})};
}

export function mergeActions(repo:readonly RepoAction[],local:readonly ProjectAction[]):MergedAction[]{
  const key=(name:string)=>name.trim().toLowerCase();
  const own=new Map(local.map(a=>[key(a.name),a]));
  const merged:MergedAction[]=repo.map(a=>{
    const mine=own.get(key(a.name));
    return mine?{...mine,overridden:true,...(a.hotkey?{hotkey:a.hotkey}:{})}:fromRepo(a);
  });
  const names=new Set(repo.map(a=>key(a.name)));
  return [...merged,...local.filter(a=>!names.has(key(a.name)))];
}

const configs=new Map<string,RepoConfigView>();
const subscribers=new Set<()=>void>();
const pending=new Set<string>();
const notify=()=>{for(const fn of subscribers)fn();};

/** Fetch (again) a project's repository configuration. */
export function refreshRepoConfig(project:string){
  if(!project||pending.has(project)||!window.conductor?.desk?.repoConfig)return;
  pending.add(project);
  void window.conductor.desk.repoConfig(project)
    .then(c=>{configs.set(project,c);})
    .catch((e:unknown)=>{configs.set(project,{found:false,actions:[],setup:[],cleanup:[],error:String(e)});})
    .finally(()=>{pending.delete(project);notify();});
}

/** Merged actions for a project, from the cached repository config. */
export function projectActions(project:string):MergedAction[]{
  return mergeActions(configs.get(project)?.actions??[],usePreferences.getState().actions[project]??[]);
}

export function useRepoConfig(project:string):RepoConfigView|undefined{
  useEffect(()=>{refreshRepoConfig(project);},[project]);
  return useSyncExternalStore(fn=>{subscribers.add(fn);return ()=>{subscribers.delete(fn);};},()=>configs.get(project));
}

export function useProjectActions(project:string):MergedAction[]{
  const repo=useRepoConfig(project);
  const local=usePreferences(s=>s.actions[project]);
  return useMemo(()=>mergeActions(repo?.actions??[],local??[]),[repo,local]);
}
