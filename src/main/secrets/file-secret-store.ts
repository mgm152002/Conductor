import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { KeychainQuery, KeychainReader } from './keychain-resolver';
import { KeychainReadError } from './keychain-resolver';
import type { KeychainWriter } from './secret-store';

// Encrypted file-backed secret store for Linux and headless hosts where macOS
// Keychain (`/usr/bin/security`) is unavailable. Each secret is encrypted with
// AES-256-GCM using a fresh 12-byte IV. The master key comes from
// `CONDUCTOR_SECRET_KEY` when set, or a 32-byte key generated once and stored
// at `<dataDir>/secrets.key` with mode 0600.

interface EncryptedEntry {
  iv: string;
  tag: string;
  data: string;
}

type VaultFile = Record<string, EncryptedEntry>;

const ALGORITHM = 'aes-256-gcm';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

function keyId(query: KeychainQuery): string {
  return `${query.service}:${query.account}`;
}

function deriveKey(raw: string): Buffer {
  return createHash('sha256').update(raw, 'utf8').digest();
}

export interface FileSecretBackendOptions {
  /** Directory storing `secrets.enc.json` (and `secrets.key` if no env key). */
  dataDir: string;
  /** Optional passphrase/key override (defaults to `CONDUCTOR_SECRET_KEY`). */
  masterKey?: string;
}

export class FileSecretBackend implements KeychainReader, KeychainWriter {
  private readonly vaultPath: string;
  private readonly keyPath: string;
  private readonly masterKeyOverride: string | undefined;

  constructor(options: FileSecretBackendOptions) {
    this.vaultPath = join(options.dataDir, 'secrets.enc.json');
    this.keyPath = join(options.dataDir, 'secrets.key');
    this.masterKeyOverride = options.masterKey;
  }

  private readKeyFile(): Buffer {
    const hex = readFileSync(this.keyPath, 'utf8').trim();
    const buf = Buffer.from(hex, 'hex');
    if (buf.length === 32) return buf;
    throw new Error('Corrupt secrets.key file');
  }

  private resolveKey(): Buffer {
    const envKey = this.masterKeyOverride ?? process.env['CONDUCTOR_SECRET_KEY'];
    if (envKey !== undefined && envKey.trim() !== '') {
      return deriveKey(envKey.trim());
    }
    try {
      return this.readKeyFile();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    mkdirSync(dirname(this.keyPath), { recursive: true, mode: DIR_MODE });
    const generated = randomBytes(32);
    try {
      writeFileSync(this.keyPath, `${generated.toString('hex')}\n`, { mode: FILE_MODE, flag: 'wx' });
      try { chmodSync(this.keyPath, FILE_MODE); } catch { /* best-effort */ }
      return generated;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return this.readKeyFile();
      throw err;
    }
  }

  private loadVault(): VaultFile {
    let raw: string;
    try {
      raw = readFileSync(this.vaultPath, 'utf8').trim();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw err;
    }
    if (raw === '') return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Corrupt secrets vault');
    }
    return parsed as VaultFile;
  }

  private saveVault(vault: VaultFile): void {
    mkdirSync(dirname(this.vaultPath), { recursive: true, mode: DIR_MODE });
    const tmp = `${this.vaultPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(vault, null, 2), { mode: FILE_MODE });
    try { chmodSync(tmp, FILE_MODE); } catch { /* best-effort */ }
    renameSync(tmp, this.vaultPath);
  }

  async read(query: KeychainQuery): Promise<string | null> {
    try {
      const vault = this.loadVault();
      const entry = vault[keyId(query)];
      if (entry === undefined) return null;
      const key = this.resolveKey();
      const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(entry.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(entry.tag, 'base64'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(entry.data, 'base64')),
        decipher.final(),
      ]);
      return plain.toString('utf8');
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      throw new KeychainReadError(query.account, cause);
    }
  }

  async write(query: KeychainQuery, value: string): Promise<void> {
    const key = this.resolveKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const vault = this.loadVault();
    vault[keyId(query)] = {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    };
    this.saveVault(vault);
  }

  async remove(query: KeychainQuery): Promise<void> {
    const vault = this.loadVault();
    const id = keyId(query);
    if (!(id in vault)) return;
    delete vault[id];
    this.saveVault(vault);
  }
}

/** True when macOS Keychain CLI is available and not overridden by env. */
export function useMacKeychain(): boolean {
  if (process.env['CONDUCTOR_SECRET_BACKEND'] === 'file') return false;
  return process.platform === 'darwin' && existsSync('/usr/bin/security');
}
