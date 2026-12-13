import { useState } from 'react';
import type { Task } from '@shared/domain';
import type { TaskDetails } from '@shared/task-view';
import { useComposerStore, useTaskStore } from '../../stores';
import { agentLabel } from '../../lib/usage-format';
import { Alert, Button } from '../ui/primitives';
import { ModelEffortPicker } from './ModelEffortPicker';

// Shown while the thread waits for an agent's usage limit to reset. "Resume
// now" retries at once; "Change model" picks another model for this agent,
// which the next message in the composer uses.

export function LimitWaitBanner({ task, details }: { task: Task; details: TaskDetails | null }): React.JSX.Element | null {
  const wait = details?.task.id === task.id ? details.limitWait : undefined;
  const choice = useComposerStore((s) => (wait !== undefined ? s.agentChoices[wait.adapterId] : undefined));
  const setAgentChoice = useComposerStore((s) => s.setAgentChoice);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (wait === undefined || task.state !== 'RECOVERABLE_INTERRUPTION') return null;
  const at = new Date(wait.resetsAt);
  const sameDay = at.toDateString() === new Date().toDateString();
  const when = sameDay ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  async function resumeNow(): Promise<void> {
    setBusy(true); setError(null);
    try {
      await window.conductor.task.limitResume(task.id);
      useTaskStore.getState().upsert(await window.conductor.task.get(task.id));
      useTaskStore.getState().bumpDetails(task.id);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not resume the thread'); }
    finally { setBusy(false); }
  }
  return (
    <div className="mb-2">
      <Alert tone="warning" action={
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="xs" variant="outline" disabled={busy} onClick={() => { void resumeNow(); }}>{busy ? 'Resuming…' : 'Resume now'}</Button>
          <Button size="xs" variant="ghost" aria-expanded={changing} onClick={() => { setChanging((v) => !v); }}>Change model</Button>
        </div>
      }>
        <p className="font-medium">{agentLabel(wait.adapterId)} reached its usage limit.</p>
        <p className="mt-0.5 text-foreground/80">
          {wait.autoResume ? `This thread continues automatically at ${when}.` : `The limit resets at ${when}. Automatic resume is off in Settings.`}
        </p>
        {changing ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-foreground/80">
            <ModelEffortPicker variant="box" agentId={wait.adapterId} label={agentLabel(wait.adapterId)} value={choice ?? {}}
              onChange={(next) => { setAgentChoice(wait.adapterId, next); }} />
            <span className="text-2xs">Send a message to continue with this model, or pick another agent in the composer.</span>
          </div>
        ) : null}
        {error !== null ? <p role="alert" className="mt-1 text-destructive-foreground">{error}</p> : null}
      </Alert>
    </div>
  );
}
