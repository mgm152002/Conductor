import {useThreadNavigation} from '../../hooks/useThreadNavigation';
import {useTaskStore,useUiStore} from '../../stores';
import { splitA2uiActionReply } from '@shared/a2ui';
import { SparklesIcon } from '../ui/icons';

// A user's message as shown in their bubble. An answer to interactive agent
// UI carries the A2UI action for the agent in a fenced block; the bubble
// shows only the readable line, marked as a form response.

export function UserText({ text }: { text: string }): React.JSX.Element {
  const {openThread}=useThreadNavigation();
  const { display, action } = splitA2uiActionReply(text);
  return (
    <>
      <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">{display.split(/(conductor:\/\/thread\/[a-z0-9-]+|\[Turn [a-z0-9-]+\])/gi).map((part,i)=>{
        if(i%2===0)return part;
        if(part.startsWith('[Turn '))return <button className="underline" key={i} onClick={()=>document.getElementById('turn-'+part.slice(6,-1))?.scrollIntoView({block:'start'})}>Quoted turn</button>;
        return <button key={i} className="underline" title={part} onClick={()=>void window.conductor.task.get(part.split('/').at(-1)!).then(t=>{useTaskStore.getState().upsert(t);return openThread(t);}).catch(()=>useUiStore.getState().setNotice('Thread unavailable'))}>Open thread</button>;
      })}</p>
      {action !== null ? (
        <span className="mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background/60 px-2 py-0.5 text-3xs text-muted-foreground" title={`A2UI action "${action.name}"`}>
          <SparklesIcon size={10} />
          <span className="truncate">Form response</span>
        </span>
      ) : null}
    </>
  );
}
