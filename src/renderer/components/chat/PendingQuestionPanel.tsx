import { useEffect,useState,useCallback } from 'react';
import {AttachButton,AttachmentTray,useAttachmentDraft} from '../attachments';
import type {AgentQuestionRequest, AgentQuestionAnswers } from '@shared/domain';
import { useQuestionStore } from '../../stores/question-store';
import { Button } from '../ui/primitives';
import { cn } from '../../lib/cn';

// Questions an agent asked mid-run, attached above the composer for human
// review. Picking an option (or writing a free-text answer) sends the answer
// back to the waiting agent, which then continues its turn.

export function PendingQuestionPanel({ scopeId }: { scopeId: string }): React.JSX.Element | null {
  const allPending = useQuestionStore((s) => s.pending);
  const pending = allPending.filter((request) => request.taskId === scopeId);
  const request=pending[0];
  return request?<AnswerForm key={request.id} request={request} count={pending.length}/>:null;
}

interface FileState {ids:string[];waiting:boolean}
function AnswerFiles({id,report,disabled,children}:{children:React.ReactNode;id:string;report:(key:string,state:FileState)=>void;disabled:boolean}){
 const draft=useAttachmentDraft();
 const {attachments,busy,errors}=draft;
 useEffect(()=>report(id,{ids:attachments.map(a=>a.id),waiting:busy||errors.length>0}),[id,attachments,busy,errors,report]);
 if(id==='elicitation')return <fieldset disabled={disabled}>{children}</fieldset>;
 return <fieldset disabled={disabled} className="min-w-0" onPaste={draft.onPaste} onDragOver={draft.onDragOver} onDrop={draft.onDrop}>
   {children}
   <div className="flex items-center gap-1">
   <AttachButton count={attachments.length} disabled={busy||disabled} onPick={()=>void draft.pick()}/>
   {!attachments.length&&!busy&&!errors.length&&<span className="text-2xs text-muted-foreground">Attach files or paste an image into this answer</span>}
   <AttachmentTray attachments={attachments} onPick={()=>void draft.pick()} picker={false} busy={busy} disabled={disabled} errors={errors} onClearErrors={draft.clearErrors} progress={draft.progress} onRemove={key=>void draft.remove(key)} onMarkup={file=>void draft.addFiles([file])}/>
 </div></fieldset>;
}

function AnswerForm({request,count}:{request:AgentQuestionRequest;count:number}){
  const [files,update]=useState<Record<string,FileState>>({});
  const report=useCallback((id:string,value:FileState)=>update(prev=>({...prev,[id]:value})),[]);
  const [answers, setAnswers] = useState<AgentQuestionAnswers>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const complete=request.questions.every(q=>!files[q.id]?.waiting&&(answers[q.id]?.some(v=>v.trim())||files[q.id]?.ids.length));

  function choose(questionId: string, value: string, multi: boolean): void {
    setAnswers((current) => {
      const existing = current[questionId] ?? [];
      const next = multi
        ? (existing.includes(value) ? existing.filter((v) => v !== value) : [...existing, value])
        : [value];
      return { ...current, [questionId]: next };
    });
  }

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const attached=Object.fromEntries(Object.entries(files).filter(([,state])=>state.ids.length).map(([key,state])=>[key,state.ids]));
      await window.conductor.question.answer({ id: request.id, answers,...(Object.keys(attached).length?{files:attached}:{}) });
      useQuestionStore.getState().remove(request.id);
      setAnswers({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the answer');
    } finally { setBusy(false); }
  }

  return (
    <section aria-label="Agent questions" className="mx-auto mb-2 w-full max-w-(--chat-max) rounded-2xl border border-primary/25 bg-primary/5 px-3.5 py-3">
      <div className="flex items-center gap-2 text-2xs text-muted-foreground">
        <span className="font-medium text-primary">{request.agent} has a question</span>
        {count > 1 ? <span className="ml-auto tabular-nums">1/{count}</span> : null}
      </div>
      <div className="mt-2 flex max-h-[45vh] flex-col gap-3 overflow-y-auto">
        {request.questions.map((question) => (
          <AnswerFiles key={question.id} id={question.id} report={report} disabled={busy}>
            <legend className="text-[13px] font-medium text-foreground">
              {question.header ? <span className="mr-1.5 text-muted-foreground">{question.header}</span> : null}
              {question.question}
            </legend>
            {question.options !== undefined && question.options.length > 0 ? (
              <div className="mt-1.5 flex flex-col gap-1" role={question.multiSelect ? 'group' : 'radiogroup'} aria-label={question.question}>
                {question.options.map((option) => {
                  const selected = (answers[question.id] ?? []).includes(option.label);
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role={question.multiSelect ? 'checkbox' : 'radio'}
                      aria-checked={selected}
                      onClick={() => { choose(question.id, option.label, question.multiSelect === true); }}
                      className={cn('cursor-pointer rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                        selected ? 'border-primary/50 bg-primary/10 text-foreground' : 'border-border text-foreground/80 hover:bg-accent')}
                    >
                      <span className="font-medium">{option.label}</span>
                      {option.description ? <span className="block text-3xs text-muted-foreground">{option.description}</span> : null}
                    </button>
                  );
                })}
              </div>
            ) : (
              <textarea
                aria-label={question.question}
                rows={2} maxLength={2000}
                value={answers[question.id]?.[0] ?? ''}
                onChange={(event) => { setAnswers((current) => ({ ...current, [question.id]: [event.target.value] })); }}
                className="mt-1.5 w-full resize-none rounded-lg border border-border bg-transparent px-2.5 py-1.5 text-xs text-foreground outline-none focus-visible:border-ring"
                placeholder="Type your answer…"
              />
            )}
            {question.options !== undefined && question.options.length > 0 ? (
              <input
                maxLength={2000} aria-label={`Other answer: ${question.question}`}
                value={(answers[question.id] ?? []).find((v) => !question.options!.some((o) => o.label === v)) ?? ''}
                onChange={(event) => {
                  const picked = (answers[question.id] ?? []).filter((v) => question.options!.some((o) => o.label === v));
                  setAnswers((current) => ({ ...current, [question.id]: event.target.value ? [...picked, event.target.value] : picked }));
                }}
                className="mt-1.5 w-full rounded-lg border border-border bg-transparent px-2.5 py-1.5 text-xs text-foreground outline-none focus-visible:border-ring"
                placeholder="Or type another answer…"
              />
            ) : null}
          </AnswerFiles>
        ))}
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={busy || !complete} onClick={() => { void submit(); }}>{busy ? 'Sending…' : 'Send answer'}</Button>
        <span className="text-3xs text-muted-foreground">The agent is waiting for your answer.</span>
      </div>
      {error !== null ? <p role="alert" className="mt-2 text-xs text-destructive-foreground">{error}</p> : null}
    </section>
  );
}
