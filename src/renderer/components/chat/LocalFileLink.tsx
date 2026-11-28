import { useEffect, useState, type ReactNode } from 'react';
import type { FilePreview } from '@shared/file-preview';
import { Button, Dialog } from '../ui/primitives';
import { Spinner } from '../ui/icons';
import { cn } from '../../lib/cn';
import { FilePreviewBody } from './FileViewer';

// A reply's link to a file on this Mac (`file:///…/plan.md`, `/Users/…`,
// `~/…`). Clicking opens the file in the in-app viewer; the renderer never
// navigates to it.

/** True for an href that points at a local file rather than the web. */
export function isLocalFileHref(href: string | undefined): href is string {
  return href !== undefined && (/^file:\/\//i.test(href) || href.startsWith('/') || href.startsWith('~/'));
}

type State = { status: 'loading' } | { status: 'ready'; preview: FilePreview; fileName: string } | { status: 'failed'; error: string };

export function LocalFileLink({ href, className, children }: { href: string; className?: string | undefined; children: ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ status: 'loading' });
  const fallbackName = decodeURIComponent(href.replace(/[#?].*$/, '').split('/').pop() ?? '') || 'File';

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setState({ status: 'loading' });
    window.conductor.artifacts.previewLocal(href).then(
      ({ fileName, ...preview }) => { if (active) setState({ status: 'ready', preview: preview as FilePreview, fileName }); },
      (error: unknown) => { if (active) setState({ status: 'failed', error: error instanceof Error ? error.message : 'This file could not be opened.' }); },
    );
    return () => { active = false; };
  }, [open, href]);

  const name = state.status === 'ready' ? state.fileName : fallbackName;
  return (
    <>
      <button type="button" onClick={() => { setOpen(true); }} title={`Open ${href}`} className={cn(className, 'cursor-pointer hover:decoration-primary')}>
        {children}
      </button>
      <Dialog open={open} onClose={() => { setOpen(false); }} title={name} width="max-w-3xl" description={href.replace(/^file:\/\//i, '')}
        footer={<Button onClick={() => { setOpen(false); }}>Close</Button>}>
        {state.status === 'loading' ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner size={13} />Opening {name}…</p> : null}
        {state.status === 'failed' ? <p role="alert" className="text-sm text-destructive-foreground">{state.error}</p> : null}
        {state.status === 'ready' ? <FilePreviewBody preview={state.preview} fileName={state.fileName} /> : null}
      </Dialog>
    </>
  );
}
