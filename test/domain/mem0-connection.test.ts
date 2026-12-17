import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Mem0Client } from '@main/domain/mem0-client';

let root: string;
let connectionFile: string;
beforeEach(() => {
  vi.stubEnv('CONDUCTOR_MEM0_URL', undefined);
  vi.stubEnv('CONDUCTOR_MEM0_API_KEY', undefined);
  root = mkdtempSync(join(tmpdir(), 'mem0-connection-'));
  connectionFile = join(root, 'connection.json');
  writeFileSync(connectionFile, JSON.stringify({ url: 'http://127.0.0.1:8000', apiKey: 'local-test-key' }));
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

function transport() {
  const calls: { url: string; headers: Headers }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response(JSON.stringify({ id: 'test', memory: 'Test response' }));
  };
  return { calls, fetcher };
}

it('loads the saved local connection without exposing credentials to a caller', async () => {
  const { calls, fetcher } = transport();
  await new Mem0Client({ connectionFile, fetch: fetcher }).get('test');
  expect(calls[0]?.url).toBe('http://127.0.0.1:8000/memories/test');
  expect(calls[0]?.headers.get('X-API-Key')).toBe('local-test-key');
});

it('does not forward the saved local key when a different endpoint overrides the URL', async () => {
  const { calls, fetcher } = transport();
  vi.stubEnv('CONDUCTOR_MEM0_URL', 'https://memory.example.test');
  await new Mem0Client({ connectionFile, fetch: fetcher }).get('test');
  expect(calls[0]?.url).toBe('https://memory.example.test/memories/test');
  expect(calls[0]?.headers.has('X-API-Key')).toBe(false);
});

it('uses an explicitly supplied key for an overridden connection', async () => {
  const { calls, fetcher } = transport();
  await new Mem0Client({ connectionFile, url: 'https://memory.example.test', apiKey: 'explicit-test-key', fetch: fetcher }).get('test');
  expect(calls[0]?.headers.get('X-API-Key')).toBe('explicit-test-key');
});

it('rejects malformed saved configuration with a sanitized error', () => {
  writeFileSync(connectionFile, '{"apiKey":"local-test-key"');
  expect(() => new Mem0Client({ connectionFile })).toThrow('Invalid local Mem0 connection configuration');
});

it('uses the local API key written after first launch', async () => {
  rmSync(connectionFile);
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/health')) return new Response('{}');
    return new Response('{}', { status: new Headers(init?.headers).get('X-API-Key') === 'local-test-key' ? 200 : 401 });
  };
  const client = new Mem0Client({ connectionFile, fetch: fetcher });

  expect(await client.health()).toMatchObject({ reachable: false });
  writeFileSync(connectionFile, JSON.stringify({ url: 'http://127.0.0.1:8000', apiKey: 'local-test-key' }));
  expect(await client.health()).toEqual({ reachable: true });
});

it('reports a rejected saved API key even when the server is healthy', async () => {
  const fetcher: typeof fetch = async (input) => new Response('{}', {
    status: String(input).endsWith('/health') ? 200 : 401,
  });
  const client = new Mem0Client({ connectionFile, fetch: fetcher });

  expect(await client.health()).toMatchObject({ reachable: false, detail: 'Mem0 rejected the API key.' });
});

it('caches verified auth so subsequent health polls only probe /health without contending on /memories', async () => {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    urls.push(String(input));
    return new Response('{}', { status: 200 });
  };
  const client = new Mem0Client({ connectionFile, fetch: fetcher });

  expect(await client.health()).toEqual({ reachable: true });
  expect(urls.map((u) => new URL(u).pathname)).toEqual(['/health', '/memories']);

  urls.length = 0;
  expect(await client.health()).toEqual({ reachable: true });
  expect(urls.map((u) => new URL(u).pathname)).toEqual(['/health']);
});

it('follows redeploys only for the exact shared cloud connection and persists the new key', async () => {
  const { calls, fetcher } = transport();
  const client = new Mem0Client({ connectionFile, fetch: fetcher });
  client.configure({ url: 'https://old.example/api/mem0', apiKey: 'old-key' });
  client.rotateSharedConnection('https://other.example', 'old-key', 'https://wrong.example', 'wrong-key');
  client.rotateSharedConnection('https://old.example', 'other-key', 'https://wrong.example', 'wrong-key');
  await client.get('test');
  expect(calls[0]?.url).toBe('https://old.example/api/mem0/memories/test');
  client.rotateSharedConnection('https://old.example', 'old-key', 'https://new.example', 'new-key');
  await client.get('test');
  await new Mem0Client({ connectionFile, fetch: fetcher }).get('test');
  for (const call of calls.slice(1)) {
    expect(call.url).toBe('https://new.example/api/mem0/memories/test');
    expect(call.headers.get('X-API-Key')).toBe('new-key');
  }
});
