import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { z } from 'zod';
import { PhoneServer } from '@main/phone/phone-server';
import { qrTerminal } from '@main/phone/phone-control';
import { parseHeadlessArgs } from '@main/headless';
import { IpcRouter } from '@main/ipc/router';
import { RemoteConductorService, parseRemoteTarget } from '@main/remote-conductor/remote-conductor-service';

describe('headless CLI args & terminal QR', () => {
  it('parses flags and environment variables', () => {
    const cfg = parseHeadlessArgs(
      ['--no-ngrok', '--port', '8080', '--host', '0.0.0.0', '--token', 'tok-123', '--no-qr'],
      { CONDUCTOR_DATA_DIR: '/tmp/conductor-test', NGROK_DOMAIN: 'my.ngrok.app' },
    );
    expect(cfg.ngrok).toBe(false);
    expect(cfg.port).toBe(8080);
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.accessToken).toBe('tok-123');
    expect(cfg.ngrokDomain).toBe('my.ngrok.app');
    expect(cfg.showQr).toBe(false);
    expect(cfg.dataDir).toContain('conductor-test');
  });

  it('renders a compact Unicode terminal QR code', () => {
    const ascii = qrTerminal('https://example.ngrok-free.app/#pair=abcdef');
    expect(ascii.split('\n').length).toBeGreaterThan(8);
    expect(/[█▀▄ ]/.test(ascii)).toBe(true);
  });

  it('parses pairing links and bare hostnames', () => {
    expect(parseRemoteTarget('https://abc.ngrok-free.app/#pair=1234abcd')).toEqual({
      baseUrl: 'https://abc.ngrok-free.app',
      pairCode: '1234abcd',
    });
    expect(parseRemoteTarget('abc.ngrok-free.app/', 'static-tok')).toEqual({
      baseUrl: 'https://abc.ngrok-free.app',
      token: 'static-tok',
    });
  });
});

describe('headless PhoneServer + RemoteConductorService end-to-end', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  it('serves health, status, full RPC with Uint8Array, SSE events, and blocks desktop-only channels', async () => {
    const receivedBytes: Uint8Array[] = [];
    const server = new PhoneServer({
      allowFullRpc: true,
      accessToken: 'static-secret-token',
      invoke: async (channel, payload) => {
        if (channel === 'task.listActive') return { ok: true, value: [{ id: 't1' }] };
        if (channel === 'approval.list') return { ok: true, value: [{ status: 'pending' }] };
        if (channel === 'question.list') return { ok: true, value: [] };
        if (channel === 'registry.listAdapters') return { ok: true, value: [{ id: 'codex', name: 'Codex', available: true }] };
        if (channel === 'settings.get') return { ok: true, value: { echo: payload } };
        if (channel === 'attachment.ingestBytes') {
          const data = payload as { bytes: Uint8Array };
          receivedBytes.push(data.bytes);
          return { ok: true, value: { length: data.bytes.byteLength } };
        }
        return { ok: false, error: { code: 'handler_error', message: `Unhandled: ${channel}`, channel } };
      },
    });
    const port = await server.listen(0, '127.0.0.1');
    cleanups.push(() => server.close());
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Health endpoint works unauthenticated
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json()) as { ok: boolean; mode: string };
    expect(health).toEqual({ ok: true, mode: 'headless' });

    // 2. Desktop-side IpcRouter + RemoteConductorService
    const ipcHandlers = new Map<string, (event: IpcMainInvokeEvent, payload: unknown) => Promise<unknown>>();
    const fakeIpcMain = {
      handle: (channel: string, listener: (event: IpcMainInvokeEvent, payload: unknown) => Promise<unknown>) => {
        ipcHandlers.set(channel, listener);
      },
    } as unknown as Pick<IpcMain, 'handle'>;
    const localRouter = new IpcRouter({ ipcMain: fakeIpcMain });
    localRouter.handle('settings.get', z.object({ key: z.string() }), () => ({ local: true }));
    localRouter.handle('attachment.ingestBytes', z.any(), () => ({ local: true }));
    localRouter.handle('system.pickDirectory', z.any(), () => '/local');
    localRouter.handle('theme.get', z.void(), () => 'dark', { localOnly: true });

    const dir = mkdtempSync(join(tmpdir(), 'conductor-remote-'));
    cleanups.push(() => { rmSync(dir, { recursive: true, force: true }); });
    const remote = new RemoteConductorService(join(dir, 'remote-conductors.json'), localRouter);
    cleanups.push(() => { remote.disconnect(); });

    const emitted: Array<{ channel: string; payload: unknown }> = [];
    const fakeWebContents = {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => { emitted.push({ channel, payload }); },
    } as unknown as WebContents;
    remote.setWebContentsResolver(() => fakeWebContents);

    // Connect using pairing link
    const { code } = server.newPairing();
    const state = await remote.connect({ url: `${baseUrl}/#pair=${code}`, name: 'Remote Linux' });
    expect(state.active?.connected).toBe(true);
    expect(state.active?.name).toBe('Remote Linux');
    expect(state.profiles).toHaveLength(1);
    expect('token' in state.profiles[0]!).toBe(false);

    // Non-local IPC calls are transparently proxied to the remote headless host
    const proxied = await ipcHandlers.get('settings.get')!({} as IpcMainInvokeEvent, { key: 'foo' });
    expect(proxied).toEqual({ ok: true, value: { echo: { key: 'foo' } } });

    // Binary Uint8Array payloads survive the HTTP JSON codec
    const sample = new Uint8Array([1, 2, 3, 255]);
    const binResult = await ipcHandlers.get('attachment.ingestBytes')!({} as IpcMainInvokeEvent, { bytes: sample });
    expect(binResult).toEqual({ ok: true, value: { length: 4 } });
    expect(Array.from(receivedBytes[0]!)).toEqual([1, 2, 3, 255]);

    // Desktop-only channels are cleanly rejected by remote
    const blocked = await ipcHandlers.get('system.pickDirectory')!({} as IpcMainInvokeEvent, {});
    expect((blocked as { ok: boolean }).ok).toBe(false);

    // localOnly channels stay local even while connected to remote
    const theme = await ipcHandlers.get('theme.get')!({} as IpcMainInvokeEvent, undefined);
    expect(theme).toEqual({ ok: true, value: 'dark' });

    // Live SSE events from headless server arrive on desktop WebContents
    await new Promise((r) => setTimeout(r, 80));
    server.broadcastEvent('task.updated', { id: 'task-42', state: 'RUNNING' });
    await new Promise((r) => setTimeout(r, 80));
    expect(emitted).toContainEqual({ channel: 'task.updated', payload: { id: 'task-42', state: 'RUNNING' } });

    // Disconnect switches back to local router
    const afterDisconnect = remote.disconnect();
    expect(afterDisconnect.active).toBeNull();
    const localResult = await ipcHandlers.get('settings.get')!({} as IpcMainInvokeEvent, { key: 'foo' });
    expect(localResult).toEqual({ ok: true, value: { local: true } });

    // Static access token also works directly
    const viaStatic = await remote.connect({ url: baseUrl, token: 'static-secret-token' });
    expect(viaStatic.active?.connected).toBe(true);
  });

  it('rejects /api/remote/rpc when allowFullRpc is disabled (desktop phone mode)', async () => {
    const server = new PhoneServer({
      allowFullRpc: false,
      accessToken: 'tok',
      invoke: async () => ({ ok: true, value: 'ok' }),
    });
    const port = await server.listen(0, '127.0.0.1');
    cleanups.push(() => server.close());

    const res = await fetch(`http://127.0.0.1:${port}/api/remote/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok' },
      body: JSON.stringify({ channel: 'settings.get', payload: { key: 'a' } }),
    });
    expect(res.status).toBe(403);
  });
});
