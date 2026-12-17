import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { promisify } from 'node:util';
import type { RemoteConductorProfile } from '@shared/remote-conductor';
import { buildSshArgs } from './ssh-provisioner';

// Only retry explicit ngrok edge rejections. A timeout on a POST may mean the
// remote already executed it, and a normal 403 may be an authorization failure.
export class CloudFetch {
  private readonly tunnels = new Map<string, Promise<string>>();
  private readonly children = new Map<string, ChildProcess>();
  private closed = false;

  constructor(
    private readonly profiles: () => RemoteConductorProfile[],
    private readonly direct: typeof fetch = fetch,
  ) {}

  readonly fetch: typeof fetch = async (input, init) => {
    if (typeof input !== 'string' || this.closed) return this.direct(input, init);
    const url = new URL(input);
    if (!url.hostname.endsWith('.ngrok-free.app') || !url.pathname.startsWith('/api/')) return this.direct(input, init);
    const profile = this.profiles().find((p) => p.url === url.origin && p.sshHost);
    if (!profile?.sshHost) return this.direct(input, init);

    const key = JSON.stringify([profile.id, profile.url, profile.sshHost, profile.sshPort, profile.sshKeyPath]);
    let tunnel = this.tunnels.get(key);
    if (!tunnel) {
      const response = await this.direct(input, init);
      if (response.status !== 403 || response.headers.get('ngrok-error-code') !== 'ERR_NGROK_727') return response;
      if (this.closed) return response;
      tunnel = this.tunnels.get(key) ?? this.open(profile, profile.sshHost, key);
      this.tunnels.set(key, tunnel);
      try { await tunnel; } catch {
        if (this.tunnels.get(key) === tunnel) this.tunnels.delete(key);
        return response;
      }
      await response.body?.cancel();
    }
    const base = await tunnel;
    try {
      return await this.direct(`${base}${url.pathname}${url.search}`, { ...init, redirect: 'error' });
    } catch (error) {
      // Re-discover the headless port on the next call after a restart.
      if (!init?.signal?.aborted && this.tunnels.get(key) === tunnel) {
        this.tunnels.delete(key);
        this.children.get(key)?.kill();
      }
      throw error;
    }
  };

  private async open(profile: RemoteConductorProfile, sshHost: string, key: string): Promise<string> {
    const target = { ...profile, sshHost };
    // Headless binds a new loopback port on each deployment. Read only that
    // line from the startup banner, which also contains private pairing links.
    const { stdout } = await promisify(execFile)('ssh', [
      ...buildSshArgs(target), 'grep "Local URL:" "$HOME/.conductor/headless.log" | tail -1',
    ], { timeout: 5000 });
    const port = Number(/Local URL:\s+http:\/\/127\.0\.0\.1:(\d+)\s*$/.exec(stdout)?.[1]);
    if (this.closed || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('No remote loopback port.');
    const local = randomInt(49152, 65536);
    const child = spawn('ssh', [
      ...buildSshArgs(target, ['-T', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${local}:127.0.0.1:${port}`]),
      'echo ready && cat >/dev/null',
    ], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.children.set(key, child);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('SSH forward timed out.')); }, 5000);
      child.once('error', reject);
      child.once('close', () => {
        clearTimeout(timer);
        if (this.children.get(key) === child) {
          this.children.delete(key);
          this.tunnels.delete(key);
        }
        reject(new Error('SSH forward closed.'));
      });
      child.stdout.once('data', () => {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${local}`);
      });
    });
  }

  close(): void {
    this.closed = true;
    for (const child of this.children.values()) child.kill();
    this.tunnels.clear();
  }
}
