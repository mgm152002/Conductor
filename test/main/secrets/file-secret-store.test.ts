import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileSecretBackend } from '@main/secrets/file-secret-store';
import { KeychainReadError } from '@main/secrets/keychain-resolver';

describe('FileSecretBackend', () => {
  const dirs: string[] = [];
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-secrets-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('encrypts secrets at rest and round-trips read/write/remove', async () => {
    const dataDir = tempDir();
    const backend = new FileSecretBackend({ dataDir });
    const query = { service: 'Conductor', account: 'sec_test_1' };

    expect(await backend.read(query)).toBeNull();

    await backend.write(query, 'super-secret-value-123');
    expect(await backend.read(query)).toBe('super-secret-value-123');

    // Plaintext must never appear on disk.
    const rawVault = readFileSync(join(dataDir, 'secrets.enc.json'), 'utf8');
    expect(rawVault).not.toContain('super-secret-value-123');

    // Vault and key files are restricted to owner read/write.
    if (process.platform !== 'win32') {
      expect(statSync(join(dataDir, 'secrets.enc.json')).mode & 0o777).toBe(0o600);
      expect(statSync(join(dataDir, 'secrets.key')).mode & 0o777).toBe(0o600);
    }

    // Overwrite works with a fresh IV.
    await backend.write(query, 'rotated-value-456');
    expect(await backend.read(query)).toBe('rotated-value-456');

    // Remove deletes the item.
    await backend.remove(query);
    expect(await backend.read(query)).toBeNull();
  });

  it('rejects reads with the wrong master key', async () => {
    const dataDir = tempDir();
    const writer = new FileSecretBackend({ dataDir, masterKey: 'key-alpha' });
    const wrongReader = new FileSecretBackend({ dataDir, masterKey: 'key-beta' });
    const query = { service: 'Conductor', account: 'sec_test_2' };

    await writer.write(query, 'classified');
    await expect(wrongReader.read(query)).rejects.toBeInstanceOf(KeychainReadError);
  });
});
