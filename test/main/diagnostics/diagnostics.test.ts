import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { REDACTED, redactDiagnostics, redactText } from '@main/diagnostics/redact';
import { createZip, crc32 } from '@main/diagnostics/zip';
import { diagnosticsEntries, processTree, type DiagnosticsInput } from '@main/diagnostics/bundle';
import { runMaintenance, runningWork } from '@main/diagnostics/maintenance';
import { SqliteStore } from '@main/db/store';

describe('redactDiagnostics', () => {
  it('removes values under credential-like keys at any depth', () => {
    const out = redactDiagnostics({
      apiKey: 'abc', github_token: 'x', clientSecret: 's', password: 'p', Authorization: 'Bearer zzz', 'global:dictation.openaiKey': 'k',
      nested: { list: [{ refreshToken: 'r', name: 'ok' }] }, hasToken: true, missingKey: null, count: 3,
    });
    expect(out).toEqual({
      apiKey: REDACTED, github_token: REDACTED, clientSecret: REDACTED, password: REDACTED, Authorization: REDACTED, 'global:dictation.openaiKey': REDACTED,
      nested: { list: [{ refreshToken: REDACTED, name: 'ok' }] }, hasToken: true, missingKey: null, count: 3,
    });
  });

  it('removes token-shaped values and emails wherever they appear', () => {
    expect(redactText('sk-ant-api03-abcdefghijklmnop1234')).toBe(REDACTED);
    expect(redactText('auth ghp_abcdefghijklmnopqrstuvwxyz0123 failed')).toBe(`auth ${REDACTED} failed`);
    expect(redactText('header Bearer abc.def-ghi_123 end')).toBe(`header ${REDACTED} end`);
    expect(redactText('jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4')).toBe(`jwt ${REDACTED}`);
    expect(redactText('OPENAI_API_KEY=xyz123 next')).toBe(`${REDACTED} next`);
    expect(redactText('signed in as jane.doe@example.com')).toBe(`signed in as ${REDACTED}`);
    expect(redactText('Q2hhbmdlTWVQbGVhc2UxMjM0NTY3ODkwYWJjZGVm')).toBe(REDACTED);
    expect(redactDiagnostics({ owner: 'dev@corp.io', 'x@y.com': 1 })).toEqual({ owner: REDACTED, [REDACTED]: 1 });
  });

  it('keeps ordinary values, ids and paths', () => {
    const value = { id: '123e4567-e89b-12d3-a456-426614174000', path: '/Users/me/Library/Application Support/Conductor/conductor.db', state: 'RUNNING', note: 'Two words 42' };
    expect(redactDiagnostics(value)).toEqual(value);
  });

  it('is pure and handles cycles', () => {
    const input: Record<string, unknown> = { token: 't' };
    input['self'] = input;
    const out = redactDiagnostics(input) as Record<string, unknown>;
    expect(out['self']).toBe('[circular]');
    expect(input['token']).toBe('t');
  });
});

/** Read every entry back from a zip produced by createZip (no ZIP64, deflate). */
function readZip(zip: Buffer): Map<string, string> {
  const files = new Map<string, string>();
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i += 1) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString();
    const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = inflateRawSync(zip.subarray(dataStart, dataStart + size));
    expect(crc32(data)).toBe(zip.readUInt32LE(at + 16));
    files.set(name, data.toString());
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

describe('diagnostics bundle', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  it('writes a readable zip of redacted files', () => {
    const input: DiagnosticsInput = {
      createdAt: '2026-01-01T00:00:00.000Z', versions: { conductor: '1.0.0', electron: '30' }, health: { Threads: '3' },
      appProcesses: [{ pid: 1, type: 'Browser' }], childProcesses: [{ pid: 2, ppid: 1, rssKb: 10, command: '/usr/local/bin/codex' }],
      audit: [{ action: 'secret.set', actor: 'user', redactedPayload: { value: 'sk-abcdefghijklmnopqrstu' } }],
      settings: { 'global:execution.autoApprove': true, 'global:mem0.apiKey': 'supersecret' },
      adapters: [{ id: 'codex', available: true }], policy: { active: false }, logs: [{ name: 'main.log', text: 'error for bob@example.com\n' }],
    };
    const zip = createZip(diagnosticsEntries(input));
    const files = readZip(zip);
    expect([...files.keys()]).toEqual(expect.arrayContaining(['conductor-diagnostics/versions.json', 'conductor-diagnostics/health.json',
      'conductor-diagnostics/processes.json', 'conductor-diagnostics/audit.json', 'conductor-diagnostics/settings.json',
      'conductor-diagnostics/adapters.json', 'conductor-diagnostics/policy.json', 'conductor-diagnostics/logs/main.log']));
    const all = [...files.values()].join('\n');
    expect(all).not.toContain('supersecret');
    expect(all).not.toContain('sk-abcdefghijklmnopqrstu');
    expect(all).not.toContain('bob@example.com');
    expect(JSON.parse(files.get('conductor-diagnostics/settings.json')!)).toEqual({ 'global:execution.autoApprove': true, 'global:mem0.apiKey': REDACTED });
    if (existsSync('/usr/bin/unzip')) {
      const dir = mkdtempSync(join(tmpdir(), 'conductor-zip-'));
      try {
        writeFileSync(join(dir, 'd.zip'), zip);
        expect(execFileSync('/usr/bin/unzip', ['-t', join(dir, 'd.zip')]).toString()).toMatch(/No errors detected/);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });

  it('rejects unsafe entry names', () => {
    expect(() => createZip([{ name: '../evil', data: 'x' }])).toThrow(/Invalid zip entry/);
  });

  it('lists only descendants of the root process', () => {
    const ps = ['  1     0  100 /sbin/launchd', ' 50     1 9000 /Applications/Conductor.app/Contents/MacOS/Conductor',
      ' 60    50  400 /opt/homebrew/bin/claude', ' 61    60  200 /usr/bin/node', ' 70     1  100 /usr/bin/other', 'garbage'].join('\n');
    expect(processTree(50, ps).map((r) => r.pid)).toEqual([60, 61]);
    expect(processTree(50, ps)[0]).toEqual({ pid: 60, ppid: 50, rssKb: 400, command: '/opt/homebrew/bin/claude' });
  });
});

describe('database maintenance', () => {
  let dir: string;
  let store: SqliteStore;
  const path = (): string => join(dir, 'conductor.db');
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'conductor-maint-'));
    store = new SqliteStore(path());
    await store.migrate();
  });
  afterEach(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });

  it('checks integrity, optimizes and reports sizes', () => {
    const report = runMaintenance(store.db, path(), { vacuum: false, confirmed: false });
    expect(report.ok).toBe(true);
    expect(report.integrity).toEqual(['ok']);
    expect(report.vacuumed).toBe(false);
    expect(report.before.pageBytes).toBeGreaterThan(0);
    expect(report.after.fileBytes + report.after.walBytes).toBeGreaterThan(0);
  });

  it('vacuums only when confirmed and nothing is running', () => {
    expect(() => runMaintenance(store.db, path(), { vacuum: true, confirmed: false })).toThrow(/Confirm/);
    store.db.exec('CREATE TABLE filler (x TEXT)');
    const insert = store.db.prepare('INSERT INTO filler VALUES (?)');
    for (let i = 0; i < 400; i += 1) insert.run('x'.repeat(2000));
    store.db.exec('DROP TABLE filler');
    const report = runMaintenance(store.db, path(), { vacuum: true, confirmed: true });
    expect(report.vacuumed).toBe(true);
    expect(report.before.freeBytes).toBeGreaterThan(0);
    expect(report.after.freeBytes).toBe(0);
    expect(report.after.pageBytes).toBeLessThan(report.before.pageBytes);
  });

  it('refuses to vacuum while an agent session is live', () => {
    store.db.pragma('foreign_keys = OFF');
    store.db.prepare(`INSERT INTO agent_sessions (id, task_id, adapter_id, status, created_at) VALUES ('s1', 't1', 'codex', 'live', datetime('now'))`).run();
    expect(runningWork(store.db)).toBe(1);
    expect(() => runMaintenance(store.db, path(), { vacuum: true, confirmed: true })).toThrow(/Wait for running work/);
  });
});
