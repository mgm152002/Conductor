import { useEffect,useState } from 'react';
import { RefreshCw,TextQuote,ExternalLink } from 'lucide-react';
import type { PrLineComment,PrMergeMethod,PrStackView,PullRequestBundle,PullRequestRecord } from '@shared/github-contract';
import { useTaskStore,useUiStore,useWorkspaceStore } from '../../stores';
import { errorText,insertContext,Tool } from './controls';
import { readLocal,saveLocal } from '../chat/drafting';
import { Markdown } from '../chat/Markdown';

/** Where a review note lands when it is submitted to GitHub as a line comment. */
export type ReviewTarget=Omit<PrLineComment,'body'>&{workspaceId:string;number:number};

export default function Reviews({workspaceId,review}:{workspaceId:string;review:(line:string,target?:ReviewTarget)=>void}){
  const projects=useWorkspaceStore(s=>s.workspaces);
  const [prs,setPrs]=useState<PullRequestRecord[]>([]);
  const [pr,select]=useState<PullRequestRecord>();
  const [bundle,show]=useState<PullRequestBundle>();
  const [revision,refresh]=useState(0);
  const [watch,monitor]=useState(false);
  const [error,fail]=useState('');
  const [busy,setBusy]=useState('');
  const [reviewers,setReviewers]=useState('');
  const [filter,search]=useState(()=>readLocal('conductor.pr.filter',''));
  const [viewed,mark]=useState(()=>readLocal<Record<string,string>>('conductor.pr.viewed',{}));
  // Stacked PRs of the current project (a PR based on another PR's branch).
  const [stacks,setStacks]=useState<PrStackView[]>([]);
  const [method,setMethod]=useState<PrMergeMethod>('squash');
  useEffect(()=>{
    let alive=true;
    void window.conductor.github.stacks(workspaceId).then(s=>{if(alive)setStacks(s);}).catch(()=>{if(alive)setStacks([]);});
    return ()=>{alive=false;};
  },[workspaceId,revision]);
  const openLayer=(number:number)=>{
    const known=prs.find(p=>p.workspaceId===workspaceId&&p.number===number);
    const layer=stacks.flatMap(s=>s.layers).find(l=>l.number===number);
    const now=new Date().toISOString();
    show(undefined);
    select(known??(layer?{id:'github#'+number,workspaceId,threadKey:'',number,url:layer.url,title:layer.title,branch:layer.head,state:'open',threadTitle:layer.title,createdAt:now,updatedAt:now}:undefined));
  };
  const stackOf=pr&&pr.workspaceId===workspaceId?stacks.find(s=>s.layers.some(l=>l.number===pr.number)):undefined;
  const mergeStack=(stack:PrStackView)=>void act('stack',async()=>{
    const numbers=stack.layers.map(l=>l.number);
    if(!confirm('Merge '+numbers.map(n=>'#'+n).join(', ')+' bottom-up into '+stack.base+' ('+method+')? Each next PR is retargeted to '+stack.base+' after the one below merges. Stops at the first failure.'))return;
    const r=await window.conductor.github.mergeStack({workspaceId,numbers,method});
    useUiStore.getState().setNotice((r.merged.length?'Merged '+r.merged.map(n=>'#'+n).join(', ')+'.':'Nothing merged.')+(r.failed?' Stopped at #'+r.failed.number+': '+r.failed.error:''));
    refresh(n=>n+1);
  });
  const rebaseStack=(stack:PrStackView)=>void act('stack',async()=>{
    const numbers=stack.layers.map(l=>l.number);
    if(!confirm('Rebase each layer of '+numbers.map(n=>'#'+n).join(' → ')+' onto its updated parent in its local worktree and force-push with lease? This rewrites the PR branches on GitHub; a branch someone else pushed to in the meantime is left alone.'))return;
    const r=await window.conductor.github.rebaseStack({workspaceId,numbers,confirmed:true});
    useUiStore.getState().setNotice((r.rebased.length?'Rebased and pushed '+r.rebased.map(l=>l.branch).join(', ')+'.':'Nothing rebased.')+(r.failed?' Stopped at #'+r.failed.number+': '+r.failed.error:''));
    refresh(n=>n+1);
  });
  useEffect(()=>{
    let alive=true;
    const list=async()=>{
      const all=await Promise.all(projects.map(p=>window.conductor.github.listPrs(p.id).catch(()=>[])));
      if(alive)setPrs(all.flat().sort((a,b)=>Number(b.workspaceId===workspaceId)-Number(a.workspaceId===workspaceId)||b.updatedAt.localeCompare(a.updatedAt)));
    };
    void list();
    return ()=>{alive=false;};
  },[projects,workspaceId,revision]);
  useEffect(()=>{
    if(!pr)return;
    let alive=true;
    const fetchPr=()=>void window.conductor.github.getPr({workspaceId:pr.workspaceId,number:pr.number}).then(r=>{if(alive){show(r);fail('');}}).catch(e=>{if(alive)fail(errorText(e));});
    fetchPr();
    const timer=watch?setInterval(fetchPr,60000):undefined;
    return ()=>{alive=false;clearInterval(timer);};
  },[pr,revision,watch]);
  useEffect(()=>{
    if(!pr){monitor(false);return;}
    let alive=true;
    void window.conductor.github.prWatch({workspaceId:pr.workspaceId,number:pr.number}).then(s=>{if(alive)monitor(s.watching);}).catch(()=>undefined);
    return ()=>{alive=false;};
  },[pr]);
  const act=async(key:string,run:()=>Promise<void>)=>{
    setBusy(key);fail('');
    try{await run();}catch(e){fail(errorText(e));}finally{setBusy('');}
  };
  const toggleWatch=()=>pr&&void act('watch',async()=>{monitor((await window.conductor.github.watchPr({workspaceId:pr.workspaceId,number:pr.number,watch:!watch})).watching);});
  const workOn=()=>pr&&void act('work',async()=>{
    const task=await window.conductor.github.workOnPr({workspaceId:pr.workspaceId,number:pr.number});
    useTaskStore.getState().upsert(task);useTaskStore.getState().focus(task.id);
  });
  const requestReviewers=()=>pr&&void act('reviewers',async()=>{
    const logins=reviewers.split(/[\s,]+/).map(r=>r.replace(/^@/,'')).filter(Boolean);
    show(await window.conductor.github.requestReviewers({workspaceId:pr.workspaceId,number:pr.number,reviewers:logins}));setReviewers('');
  });
  const project=(p:PullRequestRecord)=>projects.find(w=>w.id===p.workspaceId)?.name??'';
  const d=bundle?.detail;
  return <div className="flex h-full flex-col text-xs">
    <div className="desk-bar">
      {pr?<><button onClick={()=>{select(undefined);show(undefined);monitor(false);fail('');}}>All reviews</button>
        <span className="flex-1 truncate">#{pr.number} {pr.title}</span>
        <button aria-pressed={watch} disabled={busy==='watch'} onClick={toggleWatch} title={watch?'Stop watching this PR':pr.threadKey?'Check this PR in the background and post new checks, reviews, comments and conflicts to its thread':'Check this PR in the background (link it to a thread to get follow-ups)'}>{watch?'Unwatch':'Watch'}</button>
        <Tool icon={ExternalLink} label="Open on GitHub" click={()=>void window.conductor.github.openPr(pr.url).catch(e=>fail(errorText(e)))}/></>:
        <input className="flex-1" placeholder="Search projects, PRs and branches" value={filter} onChange={e=>{search(e.target.value);saveLocal('conductor.pr.filter',e.target.value);}}/>}
      <Tool icon={RefreshCw} label="Refresh reviews" click={()=>refresh(n=>n+1)}/>
    </div>
    {error&&<p role="alert" className="p-2 text-warning">{error}</p>}
    <div className="flex-1 overflow-y-auto p-3">
      {!pr&&stacks.length>0&&<section aria-label="Stacked pull requests" className="mb-3 rounded-lg border border-border p-2">
        <div className="flex items-center gap-2"><strong className="flex-1">Stacks · {stacks.length}</strong>
          <select aria-label="Stack merge method" value={method} onChange={e=>setMethod(e.target.value as PrMergeMethod)}><option value="squash">Squash</option><option value="merge">Merge</option><option value="rebase">Rebase</option></select></div>
        {stacks.map(stack=><div key={stack.layers.map(l=>l.number).join('-')} className="mt-2 border-t border-border pt-2">
          <ol className="flex flex-col-reverse">
            {stack.layers.map((l,i)=><li key={l.number}><button className="block w-full rounded px-2 py-1 text-left hover:bg-accent" onClick={()=>openLayer(l.number)}>
              <span className="text-muted-foreground">Layer {i+1} · #{l.number} · {l.head} → {l.base}</span><strong className="block truncate">{l.title}</strong></button></li>)}
          </ol>
          <p className="px-2 text-muted-foreground">Base: <span className="font-mono">{stack.base}</span></p>
          <div className="desk-bar"><button disabled={busy==='stack'} onClick={()=>mergeStack(stack)}>Merge stack</button>
            <button disabled={busy==='stack'} title="Rebase local worktrees layer by layer and force-push with lease" onClick={()=>rebaseStack(stack)}>Rebase stack</button></div>
        </div>)}
      </section>}
      {stackOf&&pr&&(()=>{
        const index=stackOf.layers.findIndex(l=>l.number===pr.number);
        const below=stackOf.layers[index-1],above=stackOf.layers[index+1];
        return <nav aria-label="Stack navigation" className="desk-bar mb-2">
          <button disabled={!below} onClick={()=>below&&openLayer(below.number)}>↓ {below?'#'+below.number:'Bottom'}</button>
          <span className="flex-1 text-center">Stack layer {index+1} of {stackOf.layers.length}</span>
          <button disabled={!above} onClick={()=>above&&openLayer(above.number)}>{above?'#'+above.number:'Top'} ↑</button>
        </nav>;
      })()}
      {!pr&&prs.filter(p=>[p.title,p.branch,p.state,'#'+p.number,project(p)].join(' ').toLowerCase().includes(filter.toLowerCase())).map(p=><button key={p.id} className="block w-full rounded-lg px-2 py-2 text-left hover:bg-accent" onClick={()=>select(p)}>
        <span className="text-muted-foreground">{project(p)} · #{p.number} · {p.state}</span><strong className="block">{p.title}</strong><span className="font-mono">{p.branch}</span></button>)}
      {!pr&&!prs.length&&<p>Open a project’s pull requests to sync its GitHub reviews.</p>}
      {pr&&!bundle&&!error&&'Loading review…'}
      {d&&bundle&&<>
        <p className="font-medium">{d.headBranch} → {d.baseBranch} · +{d.additions} −{d.deletions}</p>
        <div className="desk-bar"><Tool icon={TextQuote} label="Add PR to draft" click={()=>insertContext(d.title+' '+d.url+'\n'+d.body)}>Add to draft</Tool>
          <button onClick={()=>insertContext('Review '+d.url+' at '+d.headSha+'. Walk me through the changes, highest risk first. Group mechanical changes and identify missing tests.')}>Request walkthrough</button>
          <button disabled={busy==='work'} title="Check out the PR head in a new worktree and start a Work thread on it" onClick={workOn}>{busy==='work'?'Starting…':'Work on PR'}</button></div>
        <div className="desk-bar"><span className="shrink-0">Reviewers{d.reviewers.length?': '+d.reviewers.join(', '):''}</span>
          <input className="min-w-0 flex-1" aria-label="Request reviewers" placeholder="GitHub logins, comma separated" value={reviewers} onChange={e=>setReviewers(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&reviewers.trim())requestReviewers();}}/>
          <button disabled={!reviewers.trim()||busy==='reviewers'} onClick={requestReviewers}>Request</button></div>
        <details><summary className="cursor-pointer py-2">Description</summary><Markdown text={d.body}/></details>
        <details open><summary className="cursor-pointer py-2">Checks · {bundle.checks.length}</summary>
          {bundle.checks.map((c,i)=>{
            const id=c.id;
            return <div key={i} className="flex items-center gap-1">
              <button className="min-w-0 flex-1 truncate text-left hover:underline" onClick={()=>insertContext(d.url+' · '+c.name+' · '+(c.conclusion??c.status)+' '+(c.url??''))}>{c.conclusion??c.status} · {c.name}</button>
              {id!==undefined&&c.app==='github-actions'&&c.status==='completed'&&<button disabled={busy==='logs'+id} title="Add the end of this job's log to the draft" onClick={()=>void act('logs'+id,async()=>{
                const r=await window.conductor.github.checkLogs({workspaceId:d.workspaceId,checkRunId:id});
                insertContext('CI log for '+r.name+(r.url?' ('+r.url+')':'')+(r.truncated?', last '+r.lines+' lines':'')+':\n```\n'+r.log+'\n```\n');
              })}>Logs</button>}
              {id!==undefined&&c.status==='completed'&&<button disabled={busy==='rerun'+id} title="Re-run this check" onClick={()=>void act('rerun'+id,async()=>{
                await window.conductor.github.rerunCheck({workspaceId:d.workspaceId,checkRunId:id});
                useUiStore.getState().setNotice('Re-run requested for '+c.name+'.');refresh(n=>n+1);
              })}>Re-run</button>}
            </div>;
          })}
        </details>
        <details><summary className="cursor-pointer py-2">Discussion · {bundle.comments.length}</summary>{bundle.comments.map(c=><div key={c.id} className="border-t border-border py-2"><strong>{c.author}</strong><Markdown text={c.body}/><button onClick={()=>insertContext(c.url+'\n'+c.body)}>Quote</button></div>)}</details>
        {bundle.files.map(f=>{
          const key=d.url+'#'+f.filename;
          let number=0,old=0;
          return <details key={key} className="border-t border-border">
            <summary className="cursor-pointer py-2 break-all">{viewed[key]===d.headSha?'✓ ':''}{f.filename} · +{f.additions} −{f.deletions}</summary>
            <label className="flex gap-2 py-1"><input type="checkbox" checked={viewed[key]===d.headSha} onChange={e=>{const next={...viewed,[key]:e.target.checked?d.headSha:''};mark(next);saveLocal('conductor.pr.viewed',next);}}/>Viewed</label>
            {f.patch?.split('\n').map((line,index)=>{
              const hunk=line.startsWith('@@'),marker=line.startsWith('\\');
              if(hunk){const m=/^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);old=Number(m?.[1]??1)-1;number=Number(m?.[2]??1)-1;}
              else if(line.startsWith('-'))old++;
              else if(line.startsWith('+'))number++;
              else if(!marker){old++;number++;}
              const side=line.startsWith('-')?'LEFT' as const:'RIGHT' as const;
              const location=side==='LEFT'?old:number;
              const target:ReviewTarget|undefined=hunk||marker?undefined:{workspaceId:d.workspaceId,number:d.number,path:f.filename,line:location,side};
              return <button key={index} className={'block w-full text-left font-mono whitespace-pre-wrap break-all hover:bg-accent '+(line.startsWith('+')?'text-success':line.startsWith('-')?'text-destructive':'')} onClick={()=>review(d.url+' '+f.filename+':'+location+'\n'+line,target)}>{line}</button>;
            })??'Patch unavailable'}
          </details>;
        })}
      </>}
    </div>
  </div>;
}
