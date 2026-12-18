import { useEffect, useState } from 'react';
import type { MiniAppDetail, MiniAppScreenshotResult, MiniAppSummary } from '../../stores/mini-apps-store';
import { cn } from '../../lib/cn';
import { Badge, Button, Dialog, inputClassName, textareaClassName } from '../ui/primitives';
import { AlertCircleIcon, CheckIcon, CopyIcon, RotateIcon, Spinner } from '../ui/icons';
import { screenshotFileUrl, screenshotSrc } from './mini-app-shared';

export function VerificationScreenshotDialog({
  screenshot,
  appName,
  verifying,
  onRetake,
  onClose,
}: {
  screenshot: MiniAppScreenshotResult | null;
  appName: string;
  verifying: boolean;
  onRetake: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    setCopiedPath(false);
  }, [screenshot]);

  const handleCopyPath = (): void => {
    if (!screenshot) return;
    const url = screenshotFileUrl(screenshot);
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedPath(true);
    window.setTimeout(() => {
      setCopiedPath(false);
    }, 1500);
  };

  return (
    <Dialog
      open={screenshot !== null}
      onClose={onClose}
      title="Verification screenshot"
      description={
        screenshot !== null ? `${appName} · ${screenshot.width}×${screenshot.height}` : undefined
      }
      width="max-w-3xl"
      footer={
        screenshot !== null ? (
          <>
            <Button size="sm" variant="ghost" disabled={verifying} onClick={onRetake}>
              {verifying ? <Spinner size={13} /> : <RotateIcon size={13} />}
              Retake
            </Button>
            <Button size="sm" variant="outline" onClick={handleCopyPath}>
              {copiedPath ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              {copiedPath ? 'Copied path' : 'Copy file:// path'}
            </Button>
          </>
        ) : undefined
      }
    >
      {screenshot !== null ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-background px-3 py-2 text-xs">
            <span
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground"
              title={screenshotFileUrl(screenshot)}
            >
              {screenshotFileUrl(screenshot)}
            </span>
            {screenshot.consoleErrors.length === 0 ? (
              <Badge tone="success">
                <CheckIcon size={11} /> 0 console errors
              </Badge>
            ) : (
              <Badge tone="destructive">
                <AlertCircleIcon size={11} /> {screenshot.consoleErrors.length} console{' '}
                {screenshot.consoleErrors.length === 1 ? 'error' : 'errors'}
              </Badge>
            )}
          </div>

          <div className="overflow-hidden rounded-xl border border-border/80 bg-background">
            <img
              src={screenshotSrc(screenshot)}
              alt={`Verification screenshot of ${appName}`}
              className="max-h-[56vh] w-full object-contain"
            />
          </div>

          {screenshot.consoleErrors.length > 0 ? (
            <div className="rounded-lg border border-destructive/25 bg-destructive/6 p-3">
              <p className="mb-1.5 text-xs font-medium text-destructive-foreground">Console errors</p>
              <ul className="flex flex-col gap-1 font-mono text-[11px] text-destructive-foreground">
                {screenshot.consoleErrors.map((msg, idx) => (
                  <li key={idx} className="break-words">
                    {msg}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

export function EditMiniAppDetailsDialog({
  detail,
  open,
  onClose,
  onSave,
}: {
  detail: MiniAppDetail | null;
  open: boolean;
  onClose: () => void;
  onSave: (input: { name: string; description: string }) => Promise<void>;
}): React.JSX.Element {
  const [name, setName] = useState(detail?.name ?? '');
  const [description, setDescription] = useState(detail?.description ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && detail) {
      setName(detail.name);
      setDescription(detail.description);
    }
  }, [open, detail]);

  const trimmedName = name.trim();
  const canSave = trimmedName.length > 0 && !saving;

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave({ name: trimmedName, description: description.trim() });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open && detail !== null}
      onClose={onClose}
      title="Edit mini app details"
      description="Update the display name and description shown in Conductor."
      footer={
        <>
          <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canSave}
            onClick={() => {
              void handleSubmit({ preventDefault: () => {} } as React.FormEvent);
            }}
          >
            {saving ? <Spinner size={12} /> : null}
            Save changes
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        className="flex flex-col gap-3.5 pt-1"
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Name</span>
          <input
            type="text"
            value={name}
            maxLength={120}
            required
            onChange={(event) => {
              setName(event.target.value);
            }}
            className={cn(inputClassName, 'text-[13px]')}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Description</span>
          <textarea
            rows={3}
            value={description}
            maxLength={500}
            placeholder="What does this mini app help you track or visualize?"
            onChange={(event) => {
              setDescription(event.target.value);
            }}
            className={cn(textareaClassName, 'text-[13px]')}
          />
        </label>
      </form>
    </Dialog>
  );
}

export function DeleteMiniAppDialog({
  target,
  onClose,
  onConfirm,
}: {
  target: MiniAppSummary | null;
  onClose: () => void;
  onConfirm: (app: MiniAppSummary) => void;
}): React.JSX.Element {
  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={`Delete ${target?.name ?? ''}?`}
      description="This permanently removes the mini app's files and stored data."
      footer={
        <>
          <Button size="md" variant="ghost" onClick={onClose}>
            Keep
          </Button>
          <Button
            size="md"
            variant="destructive"
            onClick={() => {
              if (target !== null) {
                onConfirm(target);
              }
            }}
          >
            Delete
          </Button>
        </>
      }
    />
  );
}
