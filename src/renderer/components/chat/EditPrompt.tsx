import { useEffect, useRef, useState } from 'react';
import type { Task } from '@shared/domain';
import { useTaskStore } from '../../stores';
import { Button, textareaClassName } from '../ui/primitives';

// Editing an earlier prompt in a Work thread: the edit replaces that message
// and every later one (they stay in the thread behind "Show earlier
// version") and runs as the next message. In the thread's own worktree the
// files can also go back to how they were when that message started.

const errorText = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

export function EditPrompt({ task, laterTurns, onClose }: { task: Task; laterTurns: number; onClose: () => void }): React.JSX.Element {
  const [text, setText] = useState(task.objective);
  const [restorable, setRestorable] = useState<{ available: boolean; reason?: string } | null>(null);
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    box.current?.focus();
    let alive = true;
    void window.conductor.conversation.restorable(task.id).then((r) => { if (alive) setRestorable(r); }).catch(() => { if (alive) setRestorable({ available: false }); });
    return () => { alive = false; };
  }, [task.id]);
  const trimmed = text.trim();

  async function save(): Promise<void> {
    if (trimmed === '' || busy) return;
    const restoreFiles = restore && restorable?.available === true;
    if (restoreFiles && !confirm('Restore the thread’s files to how they were when this message started? Current changes and new files are saved in a Git stash first.')) return;
    setBusy(true); setError('');
    try {
      const created = await window.conductor.conversation.rewind({ taskId: task.id, objective: trimmed, restoreFiles, ...(restoreFiles ? { confirmed: true as const } : {}) });
      const store = useTaskStore.getState();
      // upsert (not setTasks): marking a turn replaced does not change its updatedAt.
      for (const turn of await window.conductor.task.thread(created.threadId ?? created.id)) store.upsert(turn);
      store.upsert(created);
      store.focus(created.id);
      onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <form aria-label="Edit message" className="flex w-full max-w-[80%] flex-col gap-2 rounded-2xl border border-input bg-surface-raised p-3"
      onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <textarea ref={box} aria-label="Edited message" rows={Math.min(10, Math.max(2, text.split('\n').length))} maxLength={10_000}
        className={textareaClassName} value={text} onChange={(e) => { setText(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
        }} />
      <p className="text-xs text-muted-foreground">
        Sends the edit as the next message. {laterTurns > 0 ? `This message and the ${laterTurns} after it are` : 'This message is'} kept behind “Show earlier version”.
      </p>
      {restorable?.available === true ? (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={restore} onChange={(e) => { setRestore(e.target.checked); }} />
          Also restore files to how they were when this message started
        </label>
      ) : null}
      {error !== '' ? <p role="alert" className="text-xs text-destructive-foreground">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy || trimmed === '' || trimmed.length > 10_000}>{busy ? 'Sending…' : 'Send edit'}</Button>
      </div>
    </form>
  );
}
