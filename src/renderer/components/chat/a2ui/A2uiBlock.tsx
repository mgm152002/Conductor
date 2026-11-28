import { useEffect, useMemo, useRef, useState } from 'react';
import { A2uiSurface, type ReactComponentImplementation } from '@a2ui/react';
import { MessageProcessor, type ActionPayload, type SurfaceModel } from '@a2ui/web_core';
import { formatA2uiActionReply, parseA2uiSource } from '@shared/a2ui';
import { useReplySender } from '../../../lib/reply-context';
import { AlertTriangleIcon, CheckIcon, SparklesIcon } from '../../ui/icons';
import { Assembling } from '../HtmlVisual';
import { conductorCatalog, stripUnknownProps } from './catalog';

// A ```a2ui block: interactive UI an agent sent (A2UI v1.0, basic catalog),
// drawn with Conductor's controls. A button's action goes back to the agent
// as the user's next message; after that the form shows what was sent and
// stops accepting input. Where no conversation can receive the action
// (flows, file previews) the form is shown read-only.

type Built = { surfaces: SurfaceModel<ReactComponentImplementation>[]; error: string | null };

function errorText(errors: readonly unknown[]): string | null {
  const first = errors[0] as { error?: { message?: unknown; code?: unknown } } | undefined;
  if (first === undefined) return null;
  const message = first.error?.message;
  return typeof message === 'string' && message !== '' ? message : 'The interactive block could not be shown.';
}

function Frame({ tone, label, children }: { tone: 'primary' | 'warning' | 'done'; label: string; children: React.ReactNode }): React.JSX.Element {
  const Icon = tone === 'warning' ? AlertTriangleIcon : tone === 'done' ? CheckIcon : SparklesIcon;
  return (
    <figure className="my-1 bg-transparent" aria-label={label}>
      <figcaption className="flex items-center gap-1.5 px-1 py-1.5 text-2xs font-medium text-muted-foreground">
        <Icon size={12} className={tone === 'warning' ? 'text-warning' : tone === 'done' ? 'text-success' : 'text-primary'} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </figcaption>
      {children}
    </figure>
  );
}

export function A2uiBlock({ code, complete }: { code: string; complete: boolean }): React.JSX.Element {
  const reply = useReplySender();
  const [sent, setSent] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const sending = useRef(false);
  // The processor is created once per block; the handler reads the latest state.
  const onAction = useRef<(action: ActionPayload) => void>(() => undefined);
  onAction.current = (action) => {
    if (reply === null || sent !== null || sending.current) return;
    const text = formatA2uiActionReply({
      name: action.name,
      surfaceId: action.surfaceId,
      sourceComponentId: action.sourceComponentId,
      timestamp: action.timestamp,
      context: action.context,
      ...(typeof action.userMessage === 'string' ? { userMessage: action.userMessage } : {}),
    });
    sending.current = true;
    setSendError(null);
    void reply(text)
      .then(() => { setSent(action.userMessage?.trim() || `Chose "${action.name}"`); })
      .catch((err: unknown) => { setSendError(err instanceof Error ? err.message : 'Could not send your response.'); })
      .finally(() => { sending.current = false; });
  };

  const built = useMemo((): Built | null => {
    if (!complete) return null;
    const parsed = parseA2uiSource(code);
    if (!parsed.ok) return { surfaces: [], error: parsed.error };
    const { messages, ignored } = stripUnknownProps(parsed.messages);
    const processor = new MessageProcessor<ReactComponentImplementation>([conductorCatalog], (action) => { onAction.current(action); });
    const error = errorText(processor.processMessagesWithErrors(messages));
    const surfaces = Array.from(processor.model.surfacesMap.values());
    if (surfaces.length === 0) return { surfaces, error: error ?? 'The interactive block created nothing to show.' };
    return { surfaces, error: error ?? (ignored.length > 0 ? `Ignored unsupported properties: ${ignored.join(', ')}.` : null) };
  }, [code, complete]);

  useEffect(() => { setSent(null); setSendError(null); }, [code]);

  if (built === null) {
    return <Frame tone="primary" label="Interactive · assembling"><Assembling /></Frame>;
  }
  if (built.surfaces.length === 0) {
    return (
      <Frame tone="warning" label={built.error ?? 'The interactive block could not be shown.'}>
        <div className="overflow-hidden rounded-xl border border-border bg-code">
          <div className="border-b border-border px-3 py-1 font-mono text-3xs text-muted-foreground">a2ui</div>
          <pre className="max-h-64 overflow-auto px-3 py-2.5 font-mono text-xs leading-relaxed">{code}</pre>
        </div>
      </Frame>
    );
  }

  const readOnly = reply === null;
  const label = sent !== null ? `Sent: ${sent}` : readOnly ? 'Interactive · open the chat to respond' : 'Interactive';
  return (
    <Frame tone={sent !== null ? 'done' : 'primary'} label={label}>
      <div
        className="flex flex-col gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-3.5 py-3 data-[inert=true]:opacity-70"
        data-inert={readOnly || sent !== null}
        inert={readOnly || sent !== null}
      >
        {built.surfaces.map((surface) => <A2uiSurface key={surface.id} surface={surface} />)}
        {built.error !== null ? <p className="text-3xs text-warning">{built.error}</p> : null}
        {sendError !== null ? <p className="text-3xs text-destructive-foreground">{sendError}</p> : null}
      </div>
    </Frame>
  );
}
