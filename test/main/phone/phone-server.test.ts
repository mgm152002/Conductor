import { afterEach, describe, expect, it } from 'vitest';
import { PhoneServer, PHONE_CHANNELS } from '@main/phone/phone-server';
import { PhoneControl, qrDataUrl } from '@main/phone/phone-control';

// The phone bridge: pairing, sessions, the action allowlist and the QR code.
// A real loopback server, a fake action router, no ngrok.

const calls: Array<{ channel: string; payload: unknown }> = [];
let server: PhoneServer | undefined;
let base = '';

async function start(): Promise<PhoneServer> {
  calls.length = 0;
  const s = new PhoneServer({ invoke: async (channel, payload) => { calls.push({ channel, payload }); return { ok: true, value: [] }; } });
  base = `http://127.0.0.1:${await s.listen()}`;
  server = s;
  return s;
}
afterEach(async () => { await server?.close(); server = undefined; });

const post = (path: string, body: unknown, token?: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body),
});

async function pair(s: PhoneServer): Promise<string> {
  const res = await post('/api/pair', { code: s.newPairing().code });
  return ((await res.json()) as { token: string }).token;
}

describe('phone server', () => {
  it('serves the page with a strict policy, and nothing else without a session', async () => {
    await start();
    const page = await fetch(base);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(await page.text()).toContain('Conductor');
    expect((await post('/api/rpc', { channel: 'task.list' })).status).toBe(401);
    expect((await post('/api/rpc', { channel: 'task.list' }, 'a'.repeat(64))).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('trades a pairing code once for a session', async () => {
    const s = await start();
    const { code } = s.newPairing();
    const ok = await post('/api/pair', { code });
    expect(ok.status).toBe(200);
    expect(s.devices).toBe(1);
    expect((await post('/api/pair', { code })).status).toBe(401); // single use
    expect((await post('/api/pair', { code: 'nope' })).status).toBe(401);
  });

  it('rejects expired codes and slows guessing down', async () => {
    let now = 1_000_000;
    const s = new PhoneServer({ invoke: async () => ({ ok: true, value: null }), now: () => now });
    base = `http://127.0.0.1:${await s.listen()}`; server = s;
    const { code } = s.newPairing();
    now += 11 * 60_000;
    expect((await post('/api/pair', { code })).status).toBe(401);
    for (let i = 0; i < 10; i += 1) await post('/api/pair', { code: 'x' });
    expect((await post('/api/pair', { code: s.newPairing().code })).status).toBe(429);
  });

  it('only runs allowlisted actions, and never grants a standing approval', async () => {
    const s = await start();
    const token = await pair(s);
    expect((await post('/api/rpc', { channel: 'task.list', payload: { limit: 5 } }, token)).status).toBe(200);
    for (const channel of ['settings.set', 'secret.delete', 'mcp.add', 'workspace.delete', 'dataControl.delete', 'agents.sandbox.remove', 'skill.save', 'flows.remove', 'connector.authorize', 'learning.setConfig', 'suggestion.removeRule']) {
      expect(PHONE_CHANNELS.has(channel)).toBe(false);
      expect((await post('/api/rpc', { channel, payload: {} }, token)).status).toBe(403);
    }
    await post('/api/rpc', { channel: 'approval.resolve', payload: { approvalId: 'x', decision: 'approved', remember: true } }, token);
    expect(calls.at(-1)).toEqual({ channel: 'approval.resolve', payload: { approvalId: 'x', decision: 'approved' } });
    await post('/api/rpc', { channel: 'suggestion.confirm', payload: { id: 'y', always: true } }, token);
    expect(calls.at(-1)).toEqual({ channel: 'suggestion.confirm', payload: { id: 'y' } });
  });

  it('lets a phone reach the everyday features, deletes included', async () => {
    const s = await start();
    const token = await pair(s);
    for (const channel of ['task.listActive', 'task.renameThread', 'task.deleteThread', 'chat.rename', 'chat.delete', 'chat.fork', 'chat.listSpaces', 'chat.createSpace', 'chat.renameSpace', 'chat.deleteSpace', 'chat.setThreadSpace', 'agents.group.create', 'flows.run', 'flows.stop', 'workflow.start', 'skill.get', 'memory.search', 'memory.delete', 'learning.approve', 'suggestion.dismiss', 'resume.act']) {
      expect(PHONE_CHANNELS.has(channel)).toBe(true);
      expect((await post('/api/rpc', { channel, payload: {} }, token)).status).toBe(200);
    }
  });

  it('serves registered visuals in a locked-down frame, and only while a phone is signed in', async () => {
    const chart = '```chart\n{"type":"bar","x":"m","series":["v"],"data":[{"m":"Jan","v":3}]}\n```';
    const s = new PhoneServer({ invoke: async (channel) => ({ ok: true, value: channel === 'chat.get' ? { thread: {}, messages: [{ role: 'assistant', content: chart }] } : [] }) });
    base = `http://127.0.0.1:${await s.listen()}`;
    server = s;
    const token = await pair(s);
    const reply = await (await post('/api/rpc', { channel: 'chat.get', payload: {} }, token)).json() as { value: { messages: Array<{ content: string }> } };
    const id = /```conductor-visual\n([0-9a-f]{40}) chart/.exec(reply.value.messages[0]!.content)![1]!;
    const again = await (await post('/api/rpc', { channel: 'chat.get', payload: {} }, token)).json() as { value: { messages: Array<{ content: string }> } };
    expect(again.value.messages[0]!.content).toContain(id);
    const page = await fetch(`${base}/v/${id}?d=1`);
    expect(page.status).toBe(200);
    const csp = page.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-[^']+'(;|$)/);
    expect(await page.text()).toContain('<svg');
    expect((await fetch(`${base}/v/${'0'.repeat(40)}`)).status).toBe(404);
    s.revokeAll();
    expect((await fetch(`${base}/v/${id}`)).status).toBe(404);
    expect((await fetch(`${base}/v/mermaid.js`)).status).toBe(404);
  });

  it('refuses calls from another website and signs phones out', async () => {
    const s = await start();
    const token = await pair(s);
    expect((await post('/api/rpc', { channel: 'task.list' }, token, { origin: 'https://evil.example' })).status).toBe(403);
    s.revokeAll();
    expect((await post('/api/rpc', { channel: 'task.list' }, token)).status).toBe(401);
  });
});

describe('phone control', () => {
  it('opens a tunnel, shows a QR for a pairing link, and closes everything on stop', async () => {
    let stopped = false;
    const control = new PhoneControl({
      invoke: async () => ({ ok: true, value: null }),
      ngrokPath: () => '/bin/ngrok',
      tunnel: async () => ({ url: 'https://example.ngrok.app', stop: () => { stopped = true; } }),
    });
    const status = await control.start();
    expect(status.state).toBe('on');
    expect(status.pairUrl).toMatch(/^https:\/\/example\.ngrok\.app\/#pair=[0-9a-f]{36}$/);
    expect(status.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect((await control.stop()).state).toBe('off');
    expect(stopped).toBe(true);
  });

  it('explains a missing ngrok, and a tunnel that fails', async () => {
    const missing = await new PhoneControl({ invoke: async () => ({ ok: true, value: null }), ngrokPath: () => undefined }).start();
    expect(missing.state).toBe('error');
    expect(missing.error).toMatch(/brew install ngrok|ngrok\.com\/download/);
    const failed = await new PhoneControl({ invoke: async () => ({ ok: true, value: null }), ngrokPath: () => '/bin/ngrok', tunnel: async () => { throw new Error('ngrok needs an account token.'); } }).start();
    expect(failed.error).toBe('ngrok needs an account token.');
    expect(failed.state).toBe('error');
  });

  it('makes a QR code', () => { expect(qrDataUrl('https://x.example/#pair=abc').length).toBeGreaterThan(200); });
});

describe('phone work list, uploads and live watch', () => {
  const W = '11111111-1111-4111-8111-111111111111';
  const task = (id: string, state: string, updatedAt: string, extra: object = {}) => ({ id, workspaceId: W, objective: `Task ${id}`, acceptanceCriteria: [], state, contextRefs: [], createdAt: updatedAt, updatedAt, ...extra });
  const tasks = [task('a1', 'RUNNING', '2026-11-12T10:00:00Z'), task('a2', 'COMPLETED', '2026-11-12T09:00:00Z'), task('a3', 'COMPLETED', '2026-11-12T08:00:00Z')];

  it('groups threads into the desktop’s tiers and lets a phone settle one', async () => {
    const { ThreadTierStore } = await import('@main/phone/thread-tier-store');
    const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
    const tiers = new ThreadTierStore(join(mkdtempSync(join(tmpdir(), 'tiers-')), 't.json'));
    const s = new PhoneServer({ tiers, invoke: async (channel) => ({ ok: true, value: channel === 'task.list' ? tasks : channel === 'agents.sandbox.threads' ? { a3: 'agent-1' } : [] }) });
    base = `http://127.0.0.1:${await s.listen()}`; server = s;
    const token = await pair(s);
    const read = async () => ((await (await post('/api/work', {}, token)).json()) as { value: { groups: Array<{ id: string; threads: Array<{ key: string }> }>; agentChats: Array<{ key: string }> } }).value;
    let work = await read();
    expect(work.groups.map((g) => g.id)).toEqual(['needs-attention', 'working']);
    expect(work.agentChats.map((c) => c.key)).toEqual(['a3']); // agent chats stay out of Work
    expect((await post('/api/tier', { key: 'a2', action: 'settle' }, token)).status).toBe(200);
    work = await read();
    expect(work.groups.map((g) => g.id)).toEqual(['working', 'settled']);
    expect((await post('/api/tier', { key: 'a2', action: 'clear' }, token)).status).toBe(200);
    expect((await read()).groups.map((g) => g.id)).toEqual(['needs-attention', 'working']);
    expect((await post('/api/tier', { key: 'a2', action: 'snooze', until: '2000-01-01T00:00:00Z' }, token)).status).toBe(400);
    // Filtering to another project leaves nothing.
    const other = ((await (await post('/api/work', { workspaceId: '22222222-2222-4222-8222-222222222222' }, token)).json()) as { value: { groups: unknown[] } }).value;
    expect(other.groups).toEqual([]);
  });

  it('finds older agent chats that fall outside the latest tasks', async () => {
    const old = task('old1', 'COMPLETED', '2026-01-01T00:00:00Z');
    const s = new PhoneServer({ invoke: async (channel, payload) => ({ ok: true, value:
      channel === 'task.list' ? [tasks[0]] : channel === 'agents.sandbox.threads' ? { old1: 'agent-1' } : channel === 'agents.workspace' ? 'hidden-ws'
        : channel === 'task.thread' ? ((payload as { threadId: string }).threadId === 'old1' ? [old] : []) : [] }) });
    base = `http://127.0.0.1:${await s.listen()}`; server = s;
    const token = await pair(s);
    const work = ((await (await post('/api/work', {}, token)).json()) as { value: { agentChats: Array<{ key: string }> } }).value;
    expect(work.agentChats.map((c) => c.key)).toEqual(['old1']);
  });

  it('stores a photo from the phone as an attachment', async () => {
    const s = await start();
    const token = await pair(s);
    const res = await fetch(`${base}/api/upload?name=${encodeURIComponent('a b.png')}&type=image/png`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array([1, 2, 3]) });
    expect(res.status).toBe(200);
    expect(calls.at(-1)!.channel).toBe('attachment.ingestBytes');
    expect(calls.at(-1)!.payload).toMatchObject({ name: 'a b.png', mimeType: 'image/png' });
    expect((await fetch(`${base}/api/upload`, { method: 'POST', body: 'x' })).status).toBe(401);
  });

  it('serves a stored file and previews one generated from an artifact block', async () => {
    const seen: Array<{ channel: string; payload: unknown }> = [];
    const hello = Buffer.from('hello').toString('base64');
    const s = new PhoneServer({
      invoke: async (channel, payload) => {
        seen.push({ channel, payload });
        if (channel === 'task.artifactFile' || channel === 'artifact.generate') return { ok: true, value: { fileName: 'report ä.txt', mimeType: 'text/plain', sizeBytes: 5, dataBase64: hello } };
        if (channel === 'artifact.preview') return { ok: true, value: { format: 'text', text: 'hello', truncated: false, attachment: {} } };
        return { ok: true, value: null };
      },
    });
    base = `http://127.0.0.1:${await s.listen()}`; server = s;
    const token = await pair(s);
    const ids = { taskId: '22222222-2222-4222-8222-222222222222', artifactId: '33333333-3333-4333-8333-333333333333' };

    expect((await post('/api/file', ids)).status).toBe(401);
    const file = await post('/api/file', ids, token);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('hello');
    expect(decodeURIComponent(file.headers.get('x-file-name')!)).toBe('report ä.txt');
    expect(file.headers.get('content-disposition')).toBe('attachment');
    expect(seen.at(-1)).toEqual({ channel: 'task.artifactFile', payload: ids });

    const raw = '{"kind":"markdown","title":"Notes","content":"# Hi"}';
    const preview = await (await post('/api/preview', { raw }, token)).json() as { value: { fileName: string; preview: { format: string } } };
    expect(preview.value.preview.format).toBe('text');
    expect(seen.map((call) => call.channel)).toContain('artifact.generate');

    expect((await post('/api/preview', { raw: '{"kind":"video","title":"V","slides":[{"title":"a"}]}' }, token)).status).toBe(400);
    expect((await post('/api/file', {}, token)).status).toBe(400);
  });

  it('stores a photo from the phone as an attachment', async () => {
    const s = await start();
    const token = await pair(s);
    const res = await fetch(`${base}/api/upload?name=${encodeURIComponent('a b.png')}&type=image/png`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array([1, 2, 3]) });
    expect(res.status).toBe(200);
    expect(calls.at(-1)!.channel).toBe('attachment.ingestBytes');
    expect(calls.at(-1)!.payload).toMatchObject({ name: 'a b.png', mimeType: 'image/png' });
    expect((await fetch(`${base}/api/upload`, { method: 'POST', body: 'x' })).status).toBe(401);
  });

  it('keeps watch requests, and the sandbox API key, on the sandbox host', async () => {
    const { createServer, request } = await import('node:http');
    const hits: Array<{ who: string; url: string; key: unknown }> = [];
    const listen = (who: string) => new Promise<{ port: number; close: () => void }>((resolve) => {
      const srv = createServer((req, res) => { hits.push({ who, url: req.url ?? '', key: req.headers['x-aio-api-key'] }); res.end('ok'); });
      srv.listen(0, '127.0.0.1', () => resolve({ port: (srv.address() as { port: number }).port, close: () => srv.close() }));
    });
    const sandbox = await listen('sandbox');
    const outsider = await listen('outsider');
    try {
      const s = new PhoneServer({ invoke: async () => ({ ok: true, value: null }), sandboxEndpoint: () => ({ baseUrl: `http://127.0.0.1:${sandbox.port}`, apiKey: 'sk-sandbox' }) });
      base = `http://127.0.0.1:${await s.listen()}`; server = s;
      const token = await pair(s);
      const { src } = ((await (await post('/api/watch', { agentId: 'agent-1' }, token)).json()) as { value: { src: string } }).value;
      const prefix = src.split('/vnc/')[0]!;
      // Raw request so nothing normalises the double slash before the server sees it.
      const get = (path: string) => new Promise<number>((resolve, reject) => {
        request(`${base}${path}`, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); }).on('error', reject).end();
      });
      expect(await get(`${prefix}/vnc/index.html?a=1`)).toBe(200);
      expect(await get(`${prefix}//127.0.0.1:${outsider.port}/steal`)).toBe(200);
      expect(hits.filter((h) => h.who === 'outsider')).toEqual([]);
      expect(hits.map((h) => h.url)).toEqual(['/vnc/index.html?a=1', `/127.0.0.1:${outsider.port}/steal`]);
      expect(hits.every((h) => h.key === 'sk-sandbox')).toBe(true);
    } finally { sandbox.close(); outsider.close(); }
  });
});
