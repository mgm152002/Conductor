import {useState,useEffect} from 'react';
import {PriceRules,type PriceRule} from '@shared/desk';
import {useHostContextStore} from '../../stores/host-context-store';
import {Button} from '../ui/primitives';
const fields=['Input','Output','Cache read','Cache write'];
export function PriceSettings(){
 const [rules,list]=useState<PriceRule[]>([]);
 const [error,fail]=useState('');
 const [editing,edit]=useState(-1);
 const [model,name]=useState('');
 const [aliases,alias]=useState('');
 const [excluded,exclude]=useState(false);
 const [prices,set]=useState(['','','','']);
 const local=useHostContextStore(s=>s.active===null);
 useEffect(()=>{if(local&&window.conductor.desk)void window.conductor.desk.prices().then(list).catch(e=>fail(String(e)));},[local]);
 if(!local)return null;
 function load(index:number){
   const entry=rules[index],p=entry?.price;
   edit(index);name(entry?.model??'');alias(entry?.aliases.join(', ')??'');exclude(entry?.excluded??false);
   set([p?.inputPerMillion,p?.outputPerMillion,p?.cacheReadPerMillion,p?.cacheWritePerMillion].map(n=>n?.toString()??''));
 }
 async function save(rows:PriceRule[]){
   if(!PriceRules.safeParse(rows).success){fail('Enter unique model IDs and aliases, with nonnegative prices.');return;}
   try{list(await window.conductor.desk.prices(rows));fail('');load(-1);}catch(e){fail(String(e));}
 }
 return <details className="rounded-lg border border-border p-3 text-xs">
   <summary className="cursor-pointer font-medium">Model costs and aliases</summary>
   <p className="my-3 text-muted-foreground">USD per million tokens. Leave all prices blank to use published rates. Changes apply to historical usage estimates.</p>
   {rules.map((r,i)=><div key={r.model} className="flex items-center gap-2 py-1">
     <span className="flex-1 truncate">{r.model} · {r.excluded?'Excluded':r.price?'Custom rates':'Published rates'}</span>
     <Button size="xs" variant="ghost" onClick={()=>load(i)}>Edit</Button>
     <Button size="xs" variant="ghost" onClick={()=>void save(rules.filter((_,k)=>i!==k))}>Remove</Button>
   </div>)}
   <div className="my-2 grid grid-cols-2 gap-2">
     <input aria-label="Model ID" className="desk-input" value={model} placeholder="Model ID" onChange={e=>name(e.target.value)}/>
     <input aria-label="Model aliases" className="desk-input" value={aliases} placeholder="Aliases, comma separated" onChange={e=>alias(e.target.value)}/>
     {fields.map((title,i)=><label key={title} className="grid gap-1">{title}<input className="desk-input" type="number" step="any" min="0" value={prices[i]} placeholder={i<2?'Published':'Input rate'} onChange={e=>set(prices.map((v,k)=>k===i?e.target.value:v))}/></label>)}
   </div>
   <div className="flex items-center gap-2">
     <label className="flex flex-1 items-center gap-1"><input type="checkbox" checked={excluded} onChange={e=>exclude(e.target.checked)}/>Exclude from Usage totals</label>
     {editing>=0&&<Button variant="ghost" size="xs" onClick={()=>load(-1)}>Cancel</Button>}
     <Button variant="outline" size="sm" disabled={!model.trim()} onClick={()=>{
       const [input,output,read,write]=prices;
       if(prices.some(Boolean)&&(!input||!output)){fail('Include both input and output rates.');return;}
       const row:PriceRule={model:model.trim(),aliases:aliases.split(',').map(s=>s.trim()).filter(Boolean),excluded,...(input&&output?{price:{inputPerMillion:Number(input),outputPerMillion:Number(output),...(read?{cacheReadPerMillion:Number(read)}:{}),...(write?{cacheWritePerMillion:Number(write)}:{})}}:{})};
       void save(editing<0?[...rules,row]:rules.map((r,i)=>editing===i?row:r));
     }}>Save model</Button>
   </div>
   {error&&<p role="alert">{error}</p>}
 </details>;
}
