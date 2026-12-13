import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, Mic, Square } from 'lucide-react';
import { DICTATION_MIME_TYPES, MAX_DICTATION_AUDIO_BYTES } from '@shared/conversation';
import { Tool } from '../desk/controls';

// The composer's mic: records with MediaRecorder (compact Opus), sends the
// clip to the configured transcription endpoint and hands back the text.
// Without a configured endpoint/key it opens Settings → Dictation.

const MAX_SECONDS = 120;
type Mime = (typeof DICTATION_MIME_TYPES)[number];
const errorText = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));

function recorderType(): { recorder: string; upload: Mime } | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  for (const recorder of ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(recorder)) return { recorder, upload: recorder.split(';')[0] as Mime };
  }
  return undefined;
}

export function DictationButton({ onText, onError, disabled = false }: {
  onText: (text: string) => void; onError: (message: string | null) => void; disabled?: boolean;
}): React.JSX.Element | null {
  const navigate = useNavigate();
  const [state, setState] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const cancelled = useRef(false);
  const release = (): void => { stream.current?.getTracks().forEach((t) => { t.stop(); }); stream.current = null; };
  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      release();
    };
  }, []);
  useEffect(() => {
    if (state !== 'recording') return undefined;
    const started = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - started) / 1000);
      setSeconds(elapsed);
      if (elapsed >= MAX_SECONDS) recorder.current?.stop();
    }, 250);
    return () => { window.clearInterval(timer); };
  }, [state]);
  if (typeof window === 'undefined' || window.conductor?.conversation === undefined) return null;

  async function start(): Promise<void> {
    onError(null);
    setState('starting');
    try {
      const dictation = window.conductor.conversation.dictation;
      if (!(await dictation.status()).configured) { setState('idle'); navigate('/settings/dictation'); return; }
      const type = recorderType();
      if (type === undefined) throw new Error('Recording is not supported here.');
      if (!(await dictation.microphone())) throw new Error('Conductor cannot use the microphone. Allow it in System Settings → Privacy & Security → Microphone.');
      const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = media;
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(media, { mimeType: type.recorder, audioBitsPerSecond: 32_000 });
      recorder.current = rec;
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      rec.onstop = () => {
        release();
        if (cancelled.current) return;
        void (async () => {
          setState('transcribing');
          try {
            const bytes = new Uint8Array(await new Blob(chunks, { type: type.recorder }).arrayBuffer());
            if (bytes.byteLength === 0) throw new Error('Nothing was recorded.');
            if (bytes.byteLength > MAX_DICTATION_AUDIO_BYTES) throw new Error('The recording is too long. Keep dictation under about two minutes.');
            const text = (await dictation.transcribe(bytes, type.upload)).trim();
            if (text === '') throw new Error('No speech was recognised.');
            onText(text);
          } catch (e) { onError(errorText(e)); } finally { setState('idle'); }
        })();
      };
      rec.onerror = () => { onError('Recording stopped unexpectedly.'); release(); setState('idle'); };
      rec.start(1000);
      setSeconds(0);
      setState('recording');
    } catch (e) {
      release();
      setState('idle');
      const name = e instanceof DOMException ? e.name : '';
      onError(name === 'NotAllowedError' ? 'Microphone access was denied. Allow it in System Settings → Privacy & Security → Microphone.'
        : name === 'NotFoundError' ? 'No microphone was found.' : errorText(e));
    }
  }

  if (state === 'recording') {
    return <Tool icon={Square} label="Stop dictation and transcribe" active click={() => { recorder.current?.stop(); }}>
      <span className="tabular-nums text-destructive">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
    </Tool>;
  }
  return <Tool icon={state === 'idle' ? Mic : Loader2} label={state === 'transcribing' ? 'Transcribing…' : 'Dictate'} disabled={disabled || state !== 'idle'} click={() => { void start(); }} />;
}
