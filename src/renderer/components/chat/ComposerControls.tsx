import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { AttachmentTray, type AttachmentDraft } from '../attachments';
import { ArrowUpIcon, Spinner, StopIcon } from '../ui/icons';

// Native sizing follows wrapping when a panel opens or the window is resized.
// Leave the last row of options aligned with the send control as the rest wrap.
export const composerStyles = {
  box: 'composer-glass relative min-w-0 rounded-2xl border border-input shadow-composer transition-[border-color,box-shadow] focus-within:border-ring/60',
  input: 'field-sizing-content max-h-[min(15rem,35dvh)] min-h-14 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground',
  toolbar: 'flex min-w-0 flex-wrap items-end gap-1.5 px-2.5 pt-1 pb-2.5',
  options: 'flex min-w-[min(100%,16rem)] flex-1 flex-wrap items-center gap-1 py-0.5',
  actions: 'ml-auto flex shrink-0 items-center gap-1',
};

export function ComposerAttachments({ draft, disabled }: { draft: AttachmentDraft; disabled: boolean }): React.JSX.Element | null {
  if (!draft.attachments.length && !draft.busy && !draft.errors.length) return null;
  return (
    <div className="px-3 pt-3">
      <AttachmentTray
        attachments={draft.attachments}
        onMarkup={(file) => { void draft.addFiles([file]); }}
        onRemove={(id) => { void draft.remove(id); }}
        onPick={() => { void draft.pick(); }}
        picker={false}
        busy={draft.busy}
        disabled={disabled}
        progress={draft.progress}
        errors={draft.errors}
        onClearErrors={draft.clearErrors}
      />
    </div>
  );
}

export function ComposerAction({ label, title, disabled, pending, onStop }: {
  label: string;
  title: string;
  disabled?: boolean;
  pending: boolean;
  onStop?: () => void;
}): React.JSX.Element {
  return (
    <button
      type={onStop ? 'button' : 'submit'}
      onClick={onStop}
      aria-label={label}
      title={title}
      disabled={disabled || pending}
      className={cn(
        'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[filter,transform,background-color] duration-150 enabled:hover:brightness-110 enabled:active:scale-95 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        onStop ? 'bg-foreground text-background disabled:opacity-60' : 'bg-primary text-primary-foreground disabled:bg-muted disabled:text-muted-foreground/60',
      )}
    >
      {pending ? <Spinner size={14} /> : onStop ? <StopIcon size={14} /> : <ArrowUpIcon size={16} />}
    </button>
  );
}

export function ComposerHeading({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <h2 className="mx-auto mb-4 w-full max-w-(--chat-max) text-center text-xl leading-tight font-medium tracking-tight text-foreground">
      {children}
    </h2>
  );
}
