import { useEffect, useState } from 'react';
import { Alert, Button, inputClassName } from '../ui/primitives';
import { Spinner } from '../ui/icons';
import { message } from './AgentDialog';

type Status = {
  configured: boolean;
  channelId?: string;
  team?: string;
  botUserId?: string;
  ownerUserId?: string;
  socketMode: boolean;
  listening: boolean;
};

/** Connect a user-created Slack bot so workflow steps post & receive replies in one thread per run. */
export function SlackPanel({ onChange }: { onChange?: (status: Status) => void }): React.JSX.Element {
  const [status, setStatus] = useState<Status | null>(null);
  const [botToken, setBotToken] = useState('');
  const [channelId, setChannelId] = useState('');
  const [appToken, setAppToken] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void window.conductor.slack.status().then((next) => { setStatus(next); onChange?.(next); }).catch(() => undefined);
  }, [onChange]);

  async function connect(): Promise<void> {
    setBusy(true); setError(null);
    try {
      const next = await window.conductor.slack.connect({
        botToken,
        channelId,
        ...(appToken.trim() !== '' ? { appToken: appToken.trim() } : {}),
        ...(ownerUserId.trim() !== '' ? { ownerUserId: ownerUserId.trim() } : {}),
      });
      setStatus(next);
      onChange?.(next);
      setBotToken('');
      setAppToken('');
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(): Promise<void> {
    await window.conductor.slack.disconnect().catch(() => undefined);
    const next: Status = { configured: false, socketMode: false, listening: false };
    setStatus(next);
    onChange?.(next);
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Slack">
      <h3 className="text-xs font-semibold text-foreground">Slack Bot</h3>
      {status?.configured === true ? (
        <>
          <p className="text-2xs text-muted-foreground">
            Connected to {status.team !== undefined ? <span className="font-medium text-foreground">{status.team}</span> : 'Slack'} channel <span className="font-mono text-foreground">{status.channelId}</span>.
            {' '}All agents in a workflow run post and confirm in the same Slack thread. Replies are heard {status.listening ? 'live (Socket Mode)' : 'every half minute'}.
          </p>
          <Button size="xs" variant="ghost" className="self-start" onClick={() => { void disconnect(); }}>Disconnect</Button>
        </>
      ) : (
        <>
          <input aria-label="Slack Bot Token" type="password" autoComplete="off" className={inputClassName} placeholder="Bot Token (xoxb-…)" value={botToken} onChange={(e) => { setBotToken(e.target.value); }} />
          <input aria-label="Slack Channel ID" className={inputClassName} placeholder="Channel ID (e.g. C0123456789)" value={channelId} onChange={(e) => { setChannelId(e.target.value); }} />
          <input aria-label="Slack App-Level Token (optional)" type="password" autoComplete="off" className={inputClassName} placeholder="App Token (xapp-…, optional for live Socket Mode)" value={appToken} onChange={(e) => { setAppToken(e.target.value); }} />
          <input aria-label="Your Slack User ID (optional)" className={inputClassName} placeholder="Your Slack User ID (U…, optional)" value={ownerUserId} onChange={(e) => { setOwnerUserId(e.target.value); }} />
          <p className="text-2xs text-muted-foreground">Bot scopes needed: <span className="font-mono">chat:write</span>, <span className="font-mono">channels:history</span> (or <span className="font-mono">groups:history</span>). Invite the bot to the channel.</p>
          <Button size="sm" variant="outline" className="self-start" disabled={busy || botToken.trim() === '' || channelId.trim() === ''} onClick={() => { void connect(); }}>
            {busy ? <Spinner size={13} /> : null}Connect Slack
          </Button>
        </>
      )}
      <p className="text-2xs text-muted-foreground">For attachments, add <span className="font-mono">files:read</span> and <span className="font-mono">files:write</span>, then reinstall the Slack app if the scopes changed.</p>
      {error !== null ? <Alert>{error}</Alert> : null}
    </section>
  );
}
