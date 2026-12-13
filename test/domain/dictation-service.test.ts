import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@main/db/store';
import { AuditLog } from '@main/domain/audit-log';
import { WorkspaceService } from '@main/domain/workspace-service';
import { SettingsService } from '@main/domain/settings-service';
import { DataControlService } from '@main/domain/data-control-service';
import { SecretStore, ownershipGate, type KeychainWriter } from '@main/secrets/secret-store';
import { SecretsProxy } from '@main/secrets/secrets-proxy';
import { DictationService } from '@main/domain/dictation-service';

const KEY = 'sk-test-secret-value-123';

let store: SqliteStore;
let audit: AuditLog;
let settings: SettingsService;
let dataControl: DataControlService;
let secrets: SecretStore;
let vault: Map<string, string>;
let requests: { url: string; headers: Record<string, string>; form: FormData }[];
let reply: { ok: boolean; status: number; body: string };
let service: DictationService;

beforeEach(async () => {
  store = new SqliteStore(':memory:'); await store.migrate();
  audit = new AuditLog(store);
  settings = new SettingsService(store, new WorkspaceService(store));
  dataControl = new DataControlService(store, settings, audit, { emit: () => undefined } as never);
  vault = new Map();
  const writer: KeychainWriter = {
    write: async ({ account }, value) => { vault.set(account, value); },
    remove: async ({ account }) => { vault.delete(account); },
  };
  secrets = new SecretStore(store, audit, writer);
  const proxy = new SecretsProxy({ resolve: (id) => vault.get(id) }, ownershipGate(secrets), audit);
  requests = [];
  reply = { ok: true, status: 200, body: JSON.stringify({ text: ' Hello Conductor ' }) };
  service = new DictationService({
    settings, secrets, proxy, dataControl,
    fetch: async (url, init) => { requests.push({ url, headers: init.headers, form: init.body }); return { ok: reply.ok, status: reply.status, text: async () => reply.body }; },
  });
});
afterEach(() => { store.close(); });

const audio = new Uint8Array([1, 2, 3, 4]);
const config = { endpoint: 'https://api.example.com/v1/audio/transcriptions', model: 'whisper-1', language: 'en', words: ['Conductor', 'Kiro'] };

describe('dictation', () => {
  it('is not configured until a key is stored, and never returns the key', async () => {
    expect(service.status()).toMatchObject({ configured: false, hasKey: false });
    await expect(service.transcribe(audio, 'audio/webm')).rejects.toThrow(/Set up dictation/);
    const status = await service.configure({ ...config, apiKey: KEY });
    expect(status).toMatchObject({ configured: true, hasKey: true, model: 'whisper-1', words: ['Conductor', 'Kiro'] });
    expect(JSON.stringify(status)).not.toContain(KEY);
    // Only the secret id is kept in settings; the value is in the secret store.
    expect(JSON.stringify(settings.resolve('dictation.config'))).not.toContain(KEY);
    expect(secrets.list()).toEqual([expect.objectContaining({ owner: 'dictation' })]);
  });

  it('sends audio, model, language and the custom words, with the key written in at egress', async () => {
    await service.configure({ ...config, apiKey: KEY });
    await expect(service.transcribe(audio, 'audio/webm;codecs=opus')).resolves.toBe('Hello Conductor');
    const [request] = requests;
    expect(request!.url).toBe(config.endpoint);
    expect(request!.headers['Authorization']).toBe(`Bearer ${KEY}`);
    expect(request!.form.get('model')).toBe('whisper-1');
    expect(request!.form.get('language')).toBe('en');
    expect(request!.form.get('prompt')).toBe('Conductor, Kiro');
    expect((request!.form.get('file') as File).name).toBe('dictation.webm');
    // Nothing persisted (audit, settings) carries the key.
    expect(JSON.stringify(store.db.prepare('SELECT * FROM audit_events').all())).not.toContain(KEY);
  });

  it('keeps the key out of error messages', async () => {
    await service.configure({ ...config, apiKey: KEY });
    reply = { ok: false, status: 401, body: JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }) };
    const error = (await service.transcribe(audio, 'audio/webm').then(() => new Error('resolved'), (e: unknown) => e)) as Error;
    expect(error.message).toContain('401');
    expect(error.message).toContain('[redacted]');
    expect(error.message).not.toContain(KEY);
  });

  it('replaces and removes the key', async () => {
    await service.configure({ ...config, apiKey: KEY });
    await service.configure({ ...config, apiKey: 'sk-new' });
    expect([...vault.values()]).toEqual(['sk-new']);
    expect(await service.configure({ ...config, removeKey: true })).toMatchObject({ hasKey: false, configured: false });
    expect(vault.size).toBe(0);
  });

  it('blocks remote endpoints when consent was revoked', async () => {
    await service.configure({ ...config, apiKey: KEY });
    dataControl.revokeConsent('dictation');
    await expect(service.transcribe(audio, 'audio/webm')).rejects.toThrow(/Consent/);
    expect(requests).toEqual([]);
  });

  it('uses a local server without a key or consent', async () => {
    await service.configure({ ...config, endpoint: 'http://127.0.0.1:8080/v1/audio/transcriptions' });
    expect(service.status().configured).toBe(true);
    await expect(service.transcribe(audio, 'audio/ogg')).resolves.toBe('Hello Conductor');
    expect(requests[0]!.headers['Authorization']).toBeUndefined();
  });

  it('rejects oversized recordings before sending', async () => {
    await service.configure({ ...config, apiKey: KEY });
    await expect(service.transcribe(new Uint8Array(2 * 1024 * 1024), 'audio/webm')).rejects.toThrow(/too long/);
    expect(requests).toEqual([]);
  });
});
