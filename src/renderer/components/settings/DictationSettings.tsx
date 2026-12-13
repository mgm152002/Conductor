import { useEffect, useState } from 'react';
import { DEFAULT_DICTATION_CONFIG, validTranscriptionEndpoint, type DictationStatus } from '@shared/conversation';
import { Button, inputClassName, textareaClassName } from '../ui/primitives';
import { SettingsRow } from './SettingsLayout';

const message = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err));

/** Where dictation sends recordings, its API key, language and custom words. */
export function DictationSettings(): React.JSX.Element {
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [endpoint, setEndpoint] = useState(DEFAULT_DICTATION_CONFIG.endpoint);
  const [model, setModel] = useState(DEFAULT_DICTATION_CONFIG.model);
  const [language, setLanguage] = useState('');
  const [words, setWords] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const show = (next: DictationStatus): void => {
    setStatus(next); setEndpoint(next.endpoint); setModel(next.model); setLanguage(next.language); setWords(next.words.join('\n'));
  };
  useEffect(() => { void window.conductor.conversation.dictation.status().then(show).catch((e: unknown) => { setError(message(e)); }); }, []);

  async function save(removeKey = false): Promise<void> {
    setBusy(true); setError(''); setSaved(false);
    try {
      const list = [...new Set(words.split(/[\n,]/).map((w) => w.trim()).filter(Boolean))];
      show(await window.conductor.conversation.dictation.configure({
        endpoint: endpoint.trim(), model: model.trim(), language: language.trim(), words: list,
        ...(apiKey.trim() !== '' && !removeKey ? { apiKey: apiKey.trim() } : {}), ...(removeKey ? { removeKey: true } : {}),
      }));
      setApiKey(''); setSaved(true);
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }

  const endpointOk = validTranscriptionEndpoint(endpoint.trim());
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <SettingsRow title="Transcription endpoint" description="An OpenAI-compatible POST …/audio/transcriptions URL. Recordings are sent here when you dictate; use http://localhost for a local Whisper server.">
        <input aria-label="Transcription endpoint" className={inputClassName + ' mt-2'} value={endpoint} onChange={(e) => { setEndpoint(e.target.value); }} />
        {!endpointOk ? <p className="mt-1 text-xs text-destructive-foreground">Use an https:// address, or http://localhost.</p> : null}
      </SettingsRow>
      <SettingsRow title="Model" control={<input aria-label="Transcription model" className={inputClassName + ' w-48'} value={model} onChange={(e) => { setModel(e.target.value); }} />} />
      <SettingsRow title="API key" description={status?.hasKey ? 'A key is stored in the Keychain. Enter a new one to replace it.' : 'Stored in the macOS Keychain; never shown again or written to logs.'}
        control={<>
          <input aria-label="Transcription API key" type="password" autoComplete="off" className={inputClassName + ' w-56'} placeholder={status?.hasKey ? '••••••••' : 'sk-…'} value={apiKey} onChange={(e) => { setApiKey(e.target.value); }} />
          {status?.hasKey ? <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { void save(true); }}>Remove</Button> : null}
        </>} />
      <SettingsRow title="Language" description="An ISO code such as en or de. Leave empty to detect it."
        control={<input aria-label="Dictation language" className={inputClassName + ' w-24'} placeholder="Auto" value={language} onChange={(e) => { setLanguage(e.target.value); }} />} />
      <SettingsRow title="Custom words" description="Names and terms to spell exactly this way, one per line. Sent to the transcriber as its prompt.">
        <textarea aria-label="Custom words" rows={4} className={textareaClassName + ' mt-2'} value={words} onChange={(e) => { setWords(e.target.value); }} />
      </SettingsRow>
      <div className="flex items-center gap-3 px-3 py-3 sm:px-4">
        <Button type="submit" size="sm" disabled={busy || !endpointOk || model.trim() === ''}>{busy ? 'Saving…' : 'Save'}</Button>
        {saved ? <span role="status" className="text-xs text-muted-foreground">Saved.</span> : null}
        {error !== '' ? <span role="alert" className="text-xs text-destructive-foreground">{error}</span> : null}
      </div>
    </form>
  );
}
