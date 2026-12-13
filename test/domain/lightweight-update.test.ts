import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateService, UPDATE_REPO } from '@main/domain/update-service';
import { patchName, verifyPatch, type Patch, type Target } from '@main/updates/payload';
import { openRuntime } from '@main/updates/runtime';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const roots: string[] = [];
const base = '1.0.0';
const version = '1.0.4';
const origin = `https://github.com/${UPDATE_REPO}/releases/download`;

function signed(patch: Patch): Buffer {
  const body = gzipSync(JSON.stringify(patch));
  return Buffer.concat([sign(null, body, privateKey), body]);
}

function setup(target: Target) {
  const root = mkdtempSync(join(tmpdir(), 'conductor-update-'));
  roots.push(root);
  const restart = vi.fn();
  const boot = () => openRuntime({ base, target, root, baseDir: root, key, restart, onReady: vi.fn() });
  const entry = target === 'desktop' ? 'renderer/index.html' : 'main/headless.js';
  const patch = { base, version, target, files: { [entry]: Buffer.from('new code').toString('base64') } };
  const bytes = signed(patch);
  const name = patchName(patch);
  const full = { tag_name: 'v' + base, assets: [{ name: 'Conductor-arm64.dmg', size: 200 }] };
  const latest = { tag_name: 'v' + version, assets: [{ name, size: bytes.length, browser_download_url: `${origin}/v${version}/${name}` }] };
  const fetchMock = vi.fn(async (url: string | URL | Request) => {
    if (String(url).endsWith('/latest')) return Response.json(full);
    if (String(url).includes('?per_page')) return Response.json([{ ...latest, tag_name: 'v9.0.0', draft: true }, latest, full]);
    return new Response(new Uint8Array(bytes));
  });
  const options = {
    runtime: boot(), currentVersion: base, isPackaged: target === 'desktop', platform: 'darwin' as const,
    execPath: '/Applications/Conductor.app/Contents/MacOS/Conductor', pid: 12, arch: 'arm64',
    fetch: fetchMock as typeof fetch, quit: vi.fn(),
  };
  return { boot, entry, patch, root, bytes, restart, options, full, fetchMock, service: new UpdateService(options) };
}

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('signed lightweight updates', () => {
  it.each(['desktop', 'cloud'] as const)('installs a cumulative %s update and persists only after readiness', async target => {
    vi.useFakeTimers();
    const { service, boot, restart, entry } = setup(target);
    expect(await service.check()).toMatchObject({ target, kind: 'patch', latestVersion: version, updateAvailable: true });
    await service.install();
    if (target === 'cloud') expect(restart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(800);
    expect(restart).toHaveBeenCalledOnce();
    const trial = boot();
    expect(trial.trial).toBe(true);
    expect(readFileSync(join(trial.out, entry), 'utf8')).toBe('new code');
    trial.ready();
    expect(boot()).toMatchObject({ version, trial: false });
  });

  it('reverts a failed trial to the previous healthy patch, then falls back to the installer if corrupted', () => {
    const { boot, patch, bytes, root } = setup('cloud');
    boot().stage(version, bytes);
    const first = boot();
    first.ready();
    first.stage('1.0.5', signed({ ...patch, version: '1.0.5' }));
    expect(boot().version).toBe('1.0.5');
    expect(boot().version).toBe(version);
    writeFileSync(join(root, 'cloud', base, version + '.bin'), 'broken');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try { expect(boot().version).toBe(base); } finally { log.mockRestore(); }
  });

  it('rejects altered bytes before restart or staging', async () => {
    const { service, bytes, restart, root } = setup('desktop');
    bytes[65] = bytes[65]! ^ 1;
    await expect(service.install()).rejects.toThrow(/signature/);
    expect(restart).not.toHaveBeenCalled();
    expect(existsSync(join(root, 'desktop', base, 'pending'))).toBe(false);
  });

  it('binds target, base and version and rejects unsafe paths even in signed packages', () => {
    const { patch, bytes } = setup('cloud');
    for (const other of [{ base: '0.9.0' }, { version: '1.0.6' }, { target: 'desktop' as const }]) {
      expect(() => verifyPatch(bytes, key, { ...patch, ...other })).toThrow(/Incompatible/);
    }
    for (const path of ['main/../../bad', '/tmp/bad', 'renderer/index.html', 'main/..\\bad']) {
      expect(() => verifyPatch(signed({ ...patch, files: { [path]: 'YQ==' } }), key, patch)).toThrow(/path/);
    }
  });

  it('prefers a newer full runtime and never installs a DMG on Cloud', async () => {
    const { service, full, restart, fetchMock } = setup('cloud');
    full.tag_name = 'v1.1.0';
    expect(await service.check()).toMatchObject({ kind: 'full', updateAvailable: true, installBlockedReason: expect.stringMatching(/re-provision/) });
    await expect(service.install()).rejects.toThrow(/re-provision/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(restart).not.toHaveBeenCalled();
  });

  it('respects managed update restrictions on both paths', async () => {
    const { options, fetchMock } = setup('desktop');
    await expect(new UpdateService({ ...options, managedBlockReason: () => 'managed' }).install()).rejects.toThrow('managed');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
