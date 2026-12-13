import {ImageMarkup} from './ImageMarkup';
import { useCallback, useState } from 'react';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, formatAttachmentSize, type AttachmentSummary } from '@shared/attachments';
import { PaperclipIcon } from '../ui/icons';
import { Button } from '../ui/primitives';
import { AttachmentCard } from './AttachmentCard';
import { AttachmentPreviewDialog } from './AttachmentPreviewDialog';
import type { AttachmentDraftError, AttachmentProgress } from './useAttachmentDraft';

export interface AttachmentTrayProps {
  attachments: readonly AttachmentSummary[];
  onRemove?: ((id: string) => void) | undefined;
  onMarkup?: ((file:File)=>void)|undefined;
  onPick?: (() => void) | undefined;
  /** False when the composer renders its own attach button (see AttachButton). */
  picker?: boolean | undefined;
  busy?: boolean | undefined;
  disabled?: boolean | undefined;
  progress?: AttachmentProgress | null | undefined;
  errors?: readonly AttachmentDraftError[] | undefined;
  onClearErrors?: (() => void) | undefined;
}

/** Use in composers with draft handlers, or in history with just attachments. */
export function AttachmentTray({ attachments,onMarkup, onRemove, onPick, picker = true, busy = false, disabled = false, progress, errors = [], onClearErrors }: AttachmentTrayProps): React.JSX.Element {
  const [image,annotate]=useState<{name:string;data:string}|null>(null);
  const [selected, setSelected] = useState<AttachmentSummary | null>(null);
  const close = useCallback(() => { setSelected(null); }, []);
  const preview = selected && attachments.some(item => item.id === selected.id) ? selected : null;
  // In history there is nothing to edit, so image attachments get a real
  // inline preview instead of the small composer chip.
  const history = onPick === undefined && onRemove === undefined;
  return <div className="min-w-0 max-w-full space-y-2" aria-label="Attachments" aria-busy={busy}>
    {onPick && picker && <div className="flex flex-wrap items-center gap-2">
      <Button variant="ghost" disabled={busy || disabled || attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE} onClick={onPick}><PaperclipIcon />Attach files</Button>
      <span className="text-2xs text-muted-foreground">Up to {MAX_ATTACHMENTS_PER_MESSAGE} files, {formatAttachmentSize(MAX_ATTACHMENT_BYTES)} each</span>
    </div>}
    {!!attachments.length && <ul className={history ? 'flex max-w-full flex-wrap items-start justify-end gap-2' : 'flex flex-wrap gap-2'} aria-label="Attached files">
      {attachments.map(attachment => <li key={attachment.id} className="min-w-0 max-w-full"><AttachmentCard attachment={attachment} display={history ? 'history' : 'compact'} onPreview={setSelected} onRemove={onRemove} disabled={busy || disabled} />{onMarkup&&attachment.kind==='image'&&<button type="button" className="px-2 text-xs text-muted-foreground hover:underline" onClick={()=>void window.conductor.attachment.preview(attachment.id).then(preview=>{if(preview.format==='image')annotate({name:attachment.name,data:preview.dataUrl});else setSelected(attachment);}).catch(()=>setSelected(attachment))}>Mark up</button>}</li>)}
    </ul>}
    {busy && <div role="status" className="space-y-1 text-xs text-muted-foreground">
      <p>{progress?.fileName ?? 'Updating attachments…'}{progress && progress.total > 0 ? ` (${progress.completed} of ${progress.total} completed)` : ''}</p>
      <progress className="h-1 w-full" aria-label="Attachment progress" {...(progress && progress.total > 0 ? { value: progress.completed, max: progress.total } : {})} />
    </div>}
    {!!errors.length && <div role="alert" className="rounded-lg border border-destructive/25 p-2 text-xs text-destructive-foreground">
      <ul>{errors.map((error, index) => <li key={index} className="break-words"><strong>{error.fileName}:</strong> {error.message}</li>)}</ul>
      {onClearErrors && <Button variant="ghost" size="xs" onClick={onClearErrors}>Dismiss errors</Button>}
    </div>}
    {image&&onMarkup&&<ImageMarkup {...image} close={()=>annotate(null)} attach={onMarkup}/>}
    <AttachmentPreviewDialog attachment={preview} onClose={close} />
  </div>;
}

/** The composer's attach control: a paperclip in the footer, with the limits in its tooltip. */
export function AttachButton({ onPick, count, disabled = false }: { onPick: () => void; count: number; disabled?: boolean }): React.JSX.Element {
  const limit = `Up to ${MAX_ATTACHMENTS_PER_MESSAGE} files, ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)} each. You can also paste or drop files.`;
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={disabled || count >= MAX_ATTACHMENTS_PER_MESSAGE}
      aria-label="Attach files"
      title={`Attach files — ${limit}`}
      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
    >
      <PaperclipIcon size={15} />
    </button>
  );
}
