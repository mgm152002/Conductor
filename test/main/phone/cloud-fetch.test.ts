import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { CloudFetch } from '@main/remote-conductor/cloud-fetch';

const ssh = vi.hoisted(() => ({ spawn: vi.fn(), exec: vi.fn() }));
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: ssh.spawn, execFile: ssh.exec,
}));

const url = 'https://cloud.ngrok-free.app';
const profile = { id: 'a', name: 'A', url, sshHost: 'user@vm', createdAt: '' };

it('shares a loopback SSH forward across memory and RPC only on a confirmed ngrok quota error', async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn() });
  ssh.exec.mockImplementation((_cmd, _args, _opts, done) => done(null, { stdout: 'Local URL: http://127.0.0.1:4789\n' }));
  ssh.spawn.mockImplementation(() => {
    queueMicrotask(() => child.stdout.emit('data', 'ready\n'));
    return child;
  });
  const direct = vi.fn<typeof fetch>(async (input) => String(input).startsWith(url)
    ? new Response(null, { status: 403, headers: { 'ngrok-error-code': 'ERR_NGROK_727' } })
    : new Response('{}'));
  const cloud = new CloudFetch(() => [profile], direct);
  const auth = { headers: { 'X-API-Key': 'test' } };
  const responses = await Promise.all([
    cloud.fetch(url + '/api/mem0/memories?top_k=1', auth),
    cloud.fetch(url + '/api/status'),
  ]);
  expect(responses.every((r) => r.ok)).toBe(true);
  expect(ssh.spawn).toHaveBeenCalledTimes(1);
  const args = ssh.spawn.mock.calls[0]![1] as string[];
  const forward = args[args.indexOf('-L') + 1]!;
  expect(forward).toMatch(/^127\.0\.0\.1:\d+:127\.0\.0\.1:4789$/);
  const local = 'http://127.0.0.1:' + forward.split(':')[1];
  expect(direct).toHaveBeenCalledWith(local + '/api/mem0/memories?top_k=1', { ...auth, redirect: 'error' });
  await cloud.fetch(url + '/api/remote/rpc', { method: 'POST', body: '{}' });
  expect(direct).toHaveBeenLastCalledWith(local + '/api/remote/rpc', { method: 'POST', body: '{}', redirect: 'error' });
  cloud.close();
  expect(child.kill).toHaveBeenCalledOnce();
});

it('does not retry ordinary access denials or route unrelated hosts through SSH', async () => {
  const direct = vi.fn<typeof fetch>(async () => new Response(null, { status: 403 }));
  const cloud = new CloudFetch(() => [profile], direct);
  expect((await cloud.fetch(url + '/api/status')).status).toBe(403);
  expect((await cloud.fetch('https://other.ngrok-free.app/api/status')).status).toBe(403);
  expect(direct).toHaveBeenCalledTimes(2);
});
