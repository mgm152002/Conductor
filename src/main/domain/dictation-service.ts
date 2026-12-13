import {
  DEFAULT_DICTATION_CONFIG, DICTATION_SECRET_OWNER, DICTATION_SETTINGS_KEY, DictationConfigSchema, MAX_DICTATION_AUDIO_BYTES,
  dictationPrompt, type DictationConfig, type DictationStatus,
} from '@shared/conversation';
import { secretToken } from '@shared/secrets';
import type { SecretStore } from '../secrets/secret-store';
import type { SecretsProxy } from '../secrets/secrets-proxy';
import type { DataControlService } from './data-control-service';
import { NO_VALUE, type SettingsService } from './settings-service';

// Dictation: the composer records audio and this service sends it to an
// OpenAI-compatible transcription endpoint (`POST …/audio/transcriptions`,
// multipart: file, model, language, prompt). The API key lives in the app's
// secrets store (Keychain on macOS) owned by `dictation`; this code only holds
// its placeholder and the SecretsProxy writes the real value into the request
// at egress. The key is never logged, returned or kept. Remote endpoints pass
// the data-control consent gate, which also shows the external-flow indicator.

export const DICTATION_PROVIDER = 'dictation';

interface Saved extends DictationConfig { secretId?: string }
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: FormData; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const isLocal = (endpoint: string): boolean => {
  try { return new URL(endpoint).protocol === 'http:'; } catch { return false; }
};
const extension: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };

export class DictationService {
  constructor(private readonly deps: {
    settings: Pick<SettingsService, 'resolve' | 'set'>;
    secrets: Pick<SecretStore, 'get' | 'put' | 'update' | 'delete'>;
    proxy: Pick<SecretsProxy, 'egressRequest'>;
    dataControl: Pick<DataControlService, 'grantConsent' | 'beginExternalFlow'>;
    fetch?: Fetch;
    timeoutMs?: number;
  }) {}

  private saved(): Saved {
    const raw = this.deps.settings.resolve(DICTATION_SETTINGS_KEY);
    if (raw === NO_VALUE || raw === null || typeof raw !== 'object') return { ...DEFAULT_DICTATION_CONFIG };
    const parsed = DictationConfigSchema.safeParse(raw);
    const secretId = (raw as { secretId?: unknown }).secretId;
    return {
      ...(parsed.success ? parsed.data : DEFAULT_DICTATION_CONFIG),
      ...(typeof secretId === 'string' && /^sec_[a-f0-9]{32}$/.test(secretId) ? { secretId } : {}),
    };
  }

  status(): DictationStatus {
    const { secretId, ...config } = this.saved();
    const hasKey = secretId !== undefined && this.deps.secrets.get(secretId) !== undefined;
    const stored = this.deps.settings.resolve(DICTATION_SETTINGS_KEY) !== NO_VALUE;
    return { ...config, hasKey, configured: hasKey || (stored && isLocal(config.endpoint)) };
  }

  async configure(input: DictationConfig & { apiKey?: string | undefined; removeKey?: boolean | undefined }): Promise<DictationStatus> {
    const config = DictationConfigSchema.parse(input);
    let secretId = this.saved().secretId;
    if (secretId !== undefined && this.deps.secrets.get(secretId) === undefined) secretId = undefined;
    if (input.removeKey === true && secretId !== undefined) { await this.deps.secrets.delete(secretId); secretId = undefined; }
    if (input.apiKey !== undefined) {
      if (secretId !== undefined) await this.deps.secrets.update(secretId, { value: input.apiKey });
      else secretId = (await this.deps.secrets.put({ label: 'Dictation API key', value: input.apiKey, owner: DICTATION_SECRET_OWNER })).id;
    }
    this.deps.settings.set({ key: DICTATION_SETTINGS_KEY, value: { ...config, ...(secretId !== undefined ? { secretId } : {}) }, scope: 'global' });
    // Saving a remote endpoint is the user's consent to send recordings there.
    if (!isLocal(config.endpoint)) this.deps.dataControl.grantConsent(DICTATION_PROVIDER);
    return this.status();
  }

  async transcribe(audio: Uint8Array, mimeType: string): Promise<string> {
    if (audio.byteLength === 0 || audio.byteLength > MAX_DICTATION_AUDIO_BYTES) throw new Error('The recording is too long. Keep dictation under about two minutes.');
    const status = this.status();
    if (!status.configured) throw new Error('Set up dictation in Settings first.');
    const { secretId, endpoint, model, language, words } = this.saved();
    const target = new URL(endpoint).host;
    if (!isLocal(endpoint)) {
      const decision = this.deps.dataControl.beginExternalFlow({ provider: DICTATION_PROVIDER, target });
      if (decision.status === 'blocked') throw new Error(decision.message);
    }
    const form = new FormData();
    const type = mimeType.split(';')[0]!;
    form.append('file', new Blob([audio as Uint8Array<ArrayBuffer>], { type }), `dictation.${extension[type] ?? 'webm'}`);
    form.append('model', model);
    form.append('response_format', 'json');
    if (language !== '') form.append('language', language.split('-')[0]!);
    const prompt = dictationPrompt(words);
    if (prompt !== '') form.append('prompt', prompt);
    const request = { url: endpoint, headers: secretId !== undefined && status.hasKey ? { Authorization: `Bearer ${secretToken(secretId)}` } : {} as Record<string, string> };
    const send = this.deps.fetch ?? (fetch as unknown as Fetch);
    const text = await this.deps.proxy.egressRequest({ request, adapterId: DICTATION_PROVIDER, target }, async (resolved) => {
      const { url, headers } = resolved as typeof request;
      // Never let the key reach an error message, a log or the renderer.
      const scrub = (value: string): string => {
        const key = headers['Authorization']?.replace(/^Bearer /, '');
        return key ? value.split(key).join('[redacted]') : value;
      };
      let response: Awaited<ReturnType<Fetch>>;
      try {
        response = await send(url, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(this.deps.timeoutMs ?? 60_000) });
      } catch (error) {
        throw new Error(`Could not reach the transcription service: ${scrub(error instanceof Error ? error.message : String(error)).slice(0, 200)}`);
      }
      const body = scrub(await response.text());
      if (!response.ok) {
        let detail = '';
        try { detail = String((JSON.parse(body) as { error?: { message?: unknown } }).error?.message ?? ''); } catch { detail = body; }
        const hint = response.status === 401 ? ' Check the API key in Settings → Dictation.' : '';
        throw new Error(`Transcription failed (${response.status})${detail ? `: ${detail.slice(0, 200)}` : ''}.${hint}`);
      }
      try {
        const parsed = JSON.parse(body) as { text?: unknown };
        if (typeof parsed.text === 'string') return parsed.text;
      } catch { /* plain text response */ }
      return body;
    });
    return String(text).trim();
  }
}
