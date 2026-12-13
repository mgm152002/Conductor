import { createPublicKey, verify } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Target = 'desktop' | 'cloud';
export interface Identity { base: string; version: string; target: Target }
export interface Patch extends Identity { files: Record<string, string> }
export const MAX_PATCH_BYTES = 64 * 1024 * 1024;
export const isVersion = (value: string): boolean => /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(value);
export const patchName = ({ target, base, version }: Identity): string =>
  `Conductor-${version}-${target}-from-${base}.bin`;

// A fixed-size Ed25519 signature covers the compressed bytes, including the
// target and runtime version. Never decompress unauthenticated input.
export function verifyPatch(bytes: Buffer, key: string, expected: Identity): Patch {
  const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' });
  const body = bytes.subarray(64);
  if (bytes.length > MAX_PATCH_BYTES || !verify(null, body, publicKey, bytes.subarray(0, 64))) {
    throw new Error('Invalid update signature or size.');
  }
  const patch = JSON.parse(gunzipSync(body, { maxOutputLength: 128 * 1024 * 1024 }).toString()) as Patch;
  if (patch.target !== expected.target || patch.base !== expected.base || patch.version !== expected.version ||
      !isVersion(patch.version) || !isVersion(patch.base)) throw new Error('Incompatible update.');
  const files = Object.entries(patch.files);
  const roots = new Set<string>();
  for (const [path, data] of files) {
    const [root, ...parts] = path.split('/');
    if (!root || !['main', 'preload', 'renderer'].includes(root) || !parts.length ||
        (patch.target === 'cloud' && root !== 'main') || typeof data !== 'string' ||
        parts.some(p => !p || p === '.' || p === '..' || /[\\:\0]/.test(p))) {
      throw new Error('Invalid update path.');
    }
    roots.add(root);
  }
  for (const root of roots) {
    const entry = root === 'main' && patch.target === 'cloud' ? 'headless.js' :
      root === 'renderer' ? 'index.html' : 'index.js';
    if (!patch.files[`${root}/${entry}`]) throw new Error('Incomplete update.');
  }
  return patch;
}

// The destination is always a newly created, private directory.
export function extractPatch(patch: Patch, dir: string): void {
  for (const [path, data] of Object.entries(patch.files)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(data, 'base64'), { flag: 'wx' });
  }
}
