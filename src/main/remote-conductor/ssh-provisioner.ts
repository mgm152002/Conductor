import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { RemoteCliId, RemoteProvisionInput, RemoteProvisionStatus } from '@shared/remote-conductor';
import { assertSshHost, shellQuote } from '../adapters/ssh-transport';
import { SANDBOX_IMAGE } from '../sandbox/sandbox-manager';

// One-click SSH provisioner: turns any reachable Linux cloud VM or macOS host
// into a ready-to-use headless Conductor node (Node 22, ngrok, selected agent
// CLIs, Conductor headless server + ngrok tunnel) without the user ever opening
// the remote machine.

export interface SshTarget {
  sshHost: string;
  sshPort?: number | undefined;
  sshKeyPath?: string | undefined;
}

export interface ProvisionReadyPayload {
  name: string;
  url: string;
  token: string;
  sshHost: string;
  sshPort?: number | undefined;
  sshKeyPath?: string | undefined;
}

export interface SshProvisionerOptions {
  /** Local Conductor directory containing `out/main` and `package.json`. */
  appRoot?: string;
  sshPath?: string;
  tarPath?: string;
  onReady?: (payload: ProvisionReadyPayload) => Promise<void>;
}

const REMOTE_PATH_EXPORT = 'export PATH="$HOME/.local/node/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"';

export function buildSshArgs(target: SshTarget, extra: readonly string[] = []): string[] {
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'ServerAliveInterval=30',
    ...extra,
  ];
  if (target.sshPort !== undefined) args.push('-p', String(target.sshPort));
  if (target.sshKeyPath !== undefined && target.sshKeyPath.trim() !== '') args.push('-i', target.sshKeyPath.trim());
  args.push('--', assertSshHost(target.sshHost));
  return args;
}

/** Build the cross-platform shell command to install a single agent CLI. */
export function cliInstallScript(cli: RemoteCliId, remoteOs: string): string {
  const isMac = remoteOs.toLowerCase().includes('darwin');
  switch (cli) {
    case 'codex':
      return 'command -v codex >/dev/null 2>&1 || npm install -g @openai/codex';
    case 'claude-code':
      return 'command -v claude >/dev/null 2>&1 || npm install -g @anthropic-ai/claude-code';
    case 'opencode':
      return 'command -v opencode >/dev/null 2>&1 || npm install -g opencode-ai';
    case 'antigravity':
      return isMac
        ? 'command -v agy >/dev/null 2>&1 || brew install --cask antigravity-cli'
        : 'command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash';
    case 'kiro':
      return 'command -v kiro-cli >/dev/null 2>&1 || curl -fsSL https://cli.kiro.dev/install | bash';
  }
}

export function cliBinaryName(cli: RemoteCliId): string {
  switch (cli) {
    case 'codex': return 'codex';
    case 'claude-code': return 'claude';
    case 'opencode': return 'opencode';
    case 'antigravity': return 'agy';
    case 'kiro': return 'kiro-cli';
  }
}

export function isAsarPath(targetPath: string): boolean {
  return /(?:^|[\\/])[^\\/]+\.asar(?:$|[\\/])/i.test(targetPath);
}

/**
 * Recursively copy a file or directory using standard Node `fs` APIs so it works
 * transparently when `src` lives inside an Electron `app.asar` archive (which
 * external binaries like `tar` cannot `chdir` into).
 */
function copyTreeFromFs(src: string, dest: string): void {
  const stats = statSync(src);
  if (stats.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      copyTreeFromFs(join(src, entry.name), join(dest, entry.name));
    }
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, readFileSync(src));
}

function resolveAppRoot(override?: string): string {
  const candidates = [
    override,
    process.cwd(),
    resolve(__dirname, '../..'),
    resolve(__dirname, '../../..'),
  ].filter((c): c is string => typeof c === 'string' && c !== '');
  for (const dir of candidates) {
    if (existsSync(join(dir, 'out', 'main', 'headless.js')) && existsSync(join(dir, 'package.json'))) {
      return dir;
    }
  }
  throw new Error('Built headless bundle (out/main/headless.js) not found locally. Run `npm run build` first.');
}

function buildPrereqScript(remoteOs: string, remoteArch: string): string {
  const isMac = remoteOs.toLowerCase().includes('darwin');
  const nodeArch = remoteArch === 'aarch64' || remoteArch === 'arm64' ? 'arm64' : 'x64';
  const ngrokArch = remoteArch === 'aarch64' || remoteArch === 'arm64' ? 'arm64' : 'amd64';

  const installSystemDeps = isMac
    ? 'command -v brew >/dev/null 2>&1 || echo "Homebrew not found; using existing system tools."'
    : `SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  SUDO="sudo -n"
fi
if [ "$(id -u)" -eq 0 ] || [ -n "$SUDO" ]; then
  if command -v apt-get >/dev/null 2>&1; then
    $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -qq
    $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl git unzip tar xz-utils ca-certificates build-essential python3 bubblewrap || true
  elif command -v dnf >/dev/null 2>&1; then
    $SUDO dnf install -y -q curl git unzip tar xz ca-certificates gcc-c++ make python3 bubblewrap || true
  elif command -v yum >/dev/null 2>&1; then
    $SUDO yum install -y -q curl git unzip tar xz ca-certificates gcc-c++ make python3 || true
  elif command -v apk >/dev/null 2>&1; then
    $SUDO apk add --no-cache curl git unzip tar xz ca-certificates build-base python3 || true
  elif command -v pacman >/dev/null 2>&1; then
    $SUDO pacman -Sy --noconfirm curl git unzip tar xz ca-certificates base-devel python || true
  fi
  # Ubuntu 24.04+ restricts unprivileged user namespaces by default, which blocks
  # Codex CLI / bubblewrap workspace sandboxes from accessing project files.
  if [ -f /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
    $SUDO sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 >/dev/null 2>&1 || true
    printf 'kernel.apparmor_restrict_unprivileged_userns = 0\n' | $SUDO tee /etc/sysctl.d/99-conductor-userns.conf >/dev/null 2>&1 || true
  fi
else
  echo "Note: no passwordless sudo; skipping OS package install (ensure curl, git, unzip, xz are installed)."
fi`;

  const installDocker = isMac
    ? 'command -v docker >/dev/null 2>&1 || echo "Note: install Docker Desktop or OrbStack on macOS to enable agent sandboxes."'
    : `if ! command -v docker >/dev/null 2>&1; then
  if [ "$(id -u)" -eq 0 ] || [ -n "$SUDO" ]; then
    curl -fsSL https://get.docker.com | $SUDO sh || true
  else
    echo "Note: docker not installed and no passwordless sudo; install Docker to enable agent sandboxes."
  fi
fi
if command -v docker >/dev/null 2>&1 && { [ "$(id -u)" -eq 0 ] || [ -n "$SUDO" ]; }; then
  $SUDO systemctl enable --now docker 2>/dev/null || $SUDO service docker start 2>/dev/null || true
  if [ "$(id -u)" -ne 0 ]; then
    $SUDO usermod -aG docker "$USER" 2>/dev/null || true
  fi
fi`;

  const installNode = isMac
    ? 'if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed \'s/v//;s/\\..*//\')" -lt 22 ]; then brew install node@22 && brew link --overwrite --force node@22 || brew install node; fi'
    : `if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v//;s/\\..*//')" -lt 22 ]; then
  mkdir -p "$HOME/.local/node" "$HOME/.local/bin"
  NODE_VER="v22.14.0"
  curl -fsSL "https://nodejs.org/dist/\${NODE_VER}/node-\${NODE_VER}-linux-${nodeArch}.tar.xz" | tar -xJ --strip-components=1 -C "$HOME/.local/node"
  ln -sf "$HOME/.local/node/bin/node" "$HOME/.local/bin/node"
  ln -sf "$HOME/.local/node/bin/npm" "$HOME/.local/bin/npm"
  ln -sf "$HOME/.local/node/bin/npx" "$HOME/.local/bin/npx"
fi`;

  const installNgrok = isMac
    ? 'command -v ngrok >/dev/null 2>&1 || brew install ngrok'
    : `if ! command -v ngrok >/dev/null 2>&1; then
  mkdir -p "$HOME/.local/bin"
  curl -fsSL "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-${ngrokArch}.tgz" | tar -xz -C "$HOME/.local/bin"
  chmod +x "$HOME/.local/bin/ngrok"
fi`;

  const npmPrefix = `if [ ! -w "$(npm prefix -g 2>/dev/null || echo /nonexistent)" ]; then
  mkdir -p "$HOME/.npm-global"
  npm config set prefix "$HOME/.npm-global"
fi`;

  return [
    'set -e',
    REMOTE_PATH_EXPORT,
    installSystemDeps,
    installDocker,
    installNode,
    npmPrefix,
    installNgrok,
    'echo "Deps ready | Node: $(node -v) | npm: $(npm -v) | docker: $(command -v docker || echo missing) | unzip: $(command -v unzip || echo missing) | ngrok: $(ngrok version 2>/dev/null || echo missing)"',
  ].join('\n');
}

export class SshProvisioner {
  private readonly jobs = new Map<string, RemoteProvisionStatus>();
  private readonly activeChildren = new Map<string, Set<ChildProcess>>();
  private readonly cancelled = new Set<string>();
  private readonly sshPath: string;
  private readonly tarPath: string;

  constructor(private readonly options: SshProvisionerOptions = {}) {
    this.sshPath = options.sshPath ?? '/usr/bin/ssh';
    this.tarPath = options.tarPath ?? '/usr/bin/tar';
  }

  start(input: RemoteProvisionInput): RemoteProvisionStatus {
    const sshHost = assertSshHost(input.sshHost);
    const id = randomUUID();
    const job: RemoteProvisionStatus = {
      id,
      sshHost,
      state: 'running',
      step: 'Connecting over SSH…',
      logs: [`Connecting to ${sshHost}…`],
      installedClis: [],
    };
    this.jobs.set(id, job);
    this.activeChildren.set(id, new Set());
    void this.runJob(job, { ...input, sshHost }).catch((err: unknown) => {
      if (this.cancelled.has(id) || job.state === 'cancelled') return;
      job.state = 'error';
      job.error = err instanceof Error ? err.message : String(err);
      job.step = 'Setup failed';
      this.log(job, `Error: ${job.error}`);
    }).finally(() => {
      this.activeChildren.delete(id);
    });
    return this.snapshot(job);
  }

  status(id: string): RemoteProvisionStatus {
    const job = this.jobs.get(id);
    if (job === undefined) throw new Error('Provisioning job not found.');
    return this.snapshot(job);
  }

  cancel(id: string): RemoteProvisionStatus {
    const job = this.jobs.get(id);
    if (job === undefined) throw new Error('Provisioning job not found.');
    if (job.state === 'running') {
      this.cancelled.add(id);
      job.state = 'cancelled';
      job.step = 'Deployment stopped';
      this.log(job, 'Deployment stopped by user.');
      const children = this.activeChildren.get(id);
      if (children !== undefined) {
        for (const child of children) {
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
        }
        children.clear();
      }
    }
    return this.snapshot(job);
  }

  private assertNotCancelled(id: string): void {
    if (this.cancelled.has(id)) throw new Error('Deployment stopped');
  }

  private trackChild(jobId: string, child: ChildProcess): void {
    const set = this.activeChildren.get(jobId);
    if (set === undefined) return;
    set.add(child);
    child.once('close', () => { set.delete(child); });
  }

  private snapshot(job: RemoteProvisionStatus): RemoteProvisionStatus {
    return { ...job, logs: [...job.logs], installedClis: [...job.installedClis] };
  }

  private log(job: RemoteProvisionStatus, line: string): void {
    const clean = line.trimEnd();
    if (clean === '') return;
    job.logs.push(clean);
    if (job.logs.length > 200) job.logs.splice(0, job.logs.length - 200);
  }

  private sshExec(target: SshTarget, script: string, job: RemoteProvisionStatus, timeoutMs = 300_000, stdinData?: string): Promise<string> {
    this.assertNotCancelled(job.id);
    return new Promise((resolvePromise, reject) => {
      const args = buildSshArgs(target, ['-T']);
      args.push(script);
      const child: ChildProcess = spawn(this.sshPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.trackChild(job.id, child);
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`SSH command timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stdout += text;
        for (const line of text.split('\n')) this.log(job, line);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        for (const line of text.split('\n')) this.log(job, line);
      });
      child.once('error', (err) => { clearTimeout(timer); reject(err); });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolvePromise(stdout);
        else reject(new Error(stderr.trim().split('\n').slice(-3).join(' ') || `SSH exited with code ${String(code)}`));
      });
      if (stdinData !== undefined) child.stdin?.end(stdinData);
      else child.stdin?.end();
    });
  }

  private syncBundle(target: SshTarget, appRoot: string, job: RemoteProvisionStatus): Promise<void> {
    this.assertNotCancelled(job.id);
    return new Promise((resolvePromise, reject) => {
      const files = ['out/main', 'package.json'];
      if (existsSync(join(appRoot, 'package-lock.json'))) files.push('package-lock.json');
      if (existsSync(join(appRoot, '.npmrc'))) files.push('.npmrc');
      if (existsSync(join(appRoot, 'services', 'mem0'))) files.push('services/mem0');

      let stagingDir: string | undefined;
      let tarRoot = appRoot;
      const cleanup = (): void => {
        if (stagingDir !== undefined) {
          try { rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
          stagingDir = undefined;
        }
      };

      // Packaged Electron apps load from `.../Resources/app.asar`, which Node's
      // patched `fs` can read but external `tar` cannot `chdir` into. Stage the
      // bundle files into a real temporary directory before tarring.
      if (isAsarPath(appRoot)) {
        try {
          stagingDir = mkdtempSync(join(tmpdir(), 'conductor-bundle-'));
          for (const rel of files) {
            copyTreeFromFs(join(appRoot, rel), join(stagingDir, rel));
          }
          tarRoot = stagingDir;
        } catch (err) {
          cleanup();
          reject(err);
          return;
        }
      }

      const tar = spawn(this.tarPath, ['-czf', '-', '-C', tarRoot, ...files], { stdio: ['ignore', 'pipe', 'pipe'] });
      const sshArgs = buildSshArgs(target, ['-T']);
      sshArgs.push('mkdir -p "$HOME/conductor-remote" && tar -xzf - -C "$HOME/conductor-remote"');
      const ssh = spawn(this.sshPath, sshArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.trackChild(job.id, tar);
      this.trackChild(job.id, ssh);
      let errText = '';
      let settled = false;
      const finish = (err?: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err !== undefined) reject(err);
        else resolvePromise();
      };
      tar.stdout.pipe(ssh.stdin);
      tar.stderr.on('data', (c: Buffer) => { errText += c.toString('utf8'); });
      ssh.stderr.on('data', (c: Buffer) => { errText += c.toString('utf8'); });
      ssh.stdout.on('data', (c: Buffer) => { this.log(job, c.toString('utf8')); });
      tar.once('error', (err) => finish(err));
      ssh.once('error', (err) => finish(err));
      ssh.once('close', (code) => {
        if (code === 0) finish();
        else finish(new Error(errText.trim() || `Bundle upload failed (exit ${String(code)})`));
      });
    });
  }

  private async runJob(job: RemoteProvisionStatus, input: RemoteProvisionInput): Promise<void> {
    const target: SshTarget = { sshHost: input.sshHost, sshPort: input.sshPort, sshKeyPath: input.sshKeyPath };
    const appRoot = resolveAppRoot(this.options.appRoot);

    // 1. Probe OS & arch
    job.step = 'Inspecting remote host…';
    const probe = await this.sshExec(target, 'uname -s; uname -m; hostname', job, 30_000);
    const [remoteOs = 'Linux', remoteArch = 'x86_64', remoteHostname = input.sshHost] = probe.trim().split(/\r?\n/).map((s) => s.trim());
    job.remoteOs = remoteOs;
    job.remoteArch = remoteArch;
    this.log(job, `Detected ${remoteOs} (${remoteArch}) on ${remoteHostname}`);

    // 2. Ensure system dependencies, Node 22, and ngrok before installing CLIs
    job.step = 'Installing system dependencies, Node.js 22 & ngrok…';
    await this.sshExec(target, buildPrereqScript(remoteOs, remoteArch), job, 360_000);

    // 3. Install selected agent CLIs (non-fatal per CLI so one missing OS dep doesn't block Conductor)
    for (const cli of input.clis) {
      job.step = `Installing ${cli}…`;
      this.log(job, `Installing ${cli}…`);
      try {
        await this.sshExec(target, `${REMOTE_PATH_EXPORT}\n${cliInstallScript(cli, remoteOs)}`, job, 300_000);
        const bin = cliBinaryName(cli);
        const check = await this.sshExec(target, `${REMOTE_PATH_EXPORT}; command -v ${shellQuote(bin)} || true`, job, 20_000);
        if (check.trim() !== '') job.installedClis.push(cli);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(job, `Warning: skipped ${cli} (${msg})`);
      }
    }

    // 4. Sync Conductor headless bundle + install runtime dependencies (builds better-sqlite3 for remote arch)
    job.step = 'Deploying Conductor headless server…';
    this.log(job, 'Uploading Conductor bundle…');
    await this.syncBundle(target, appRoot, job);
    job.step = 'Installing remote Node dependencies…';
    await this.sshExec(
      target,
      `${REMOTE_PATH_EXPORT}\ncd "$HOME/conductor-remote"\nnpm install --omit=dev --legacy-peer-deps --no-audit --no-fund`,
      job,
      600_000,
    );

    // 4b. Configure & start self-hosted Mem0 + Qdrant on the remote host so memory is online
    job.step = 'Starting shared Memory service (Mem0 + Qdrant)…';
    const mem0Key = randomBytes(32).toString('hex');
    const mem0SetupCmd = [
      REMOTE_PATH_EXPORT,
      'if command -v docker >/dev/null 2>&1 && [ -f "$HOME/conductor-remote/services/mem0/compose.yaml" ]; then',
      '  mkdir -p "$HOME/conductor-remote/.runtime/mem0" "$HOME/.conductor"',
      '  chmod 700 "$HOME/conductor-remote/.runtime/mem0" "$HOME/.conductor"',
      '  if [ ! -s "$HOME/conductor-remote/.runtime/mem0/api-key" ]; then',
      `    umask 077 && printf '%s' ${shellQuote(mem0Key)} > "$HOME/conductor-remote/.runtime/mem0/api-key"`,
      '    chmod 600 "$HOME/conductor-remote/.runtime/mem0/api-key"',
      '  fi',
      '  MEM0_KEY="$(cat "$HOME/conductor-remote/.runtime/mem0/api-key")"',
      '  umask 077 && printf \'{"url":"http://127.0.0.1:8000","apiKey":"%s"}\\n\' "$MEM0_KEY" > "$HOME/.conductor/mem0-connection.json"',
      '  chmod 600 "$HOME/.conductor/mem0-connection.json"',
      '  cd "$HOME/conductor-remote"',
      '  if docker compose version >/dev/null 2>&1; then',
      '    docker compose -f services/mem0/compose.yaml up -d --build || true',
      '  elif command -v docker-compose >/dev/null 2>&1; then',
      '    docker-compose -f services/mem0/compose.yaml up -d --build || true',
      '  else',
      '    echo "Note: docker compose plugin not found; skipping Mem0 startup."',
      '  fi',
      'else',
      '  echo "Note: Docker not available; skipping Mem0 memory service."',
      'fi',
    ].join('\n');
    try {
      await this.sshExec(target, mem0SetupCmd, job, 600_000);
    } catch (err) {
      this.log(job, `Warning: Mem0 startup skipped (${err instanceof Error ? err.message : String(err)})`);
    }

    // 5. Merge into ~/.conductor/remote.env (0600) via stdin so secrets never appear in argv/ps
    //    AND existing NGROK_AUTHTOKEN / NGROK_DOMAIN / API keys survive Update & Redeploy!
    job.step = 'Configuring environment & starting ngrok tunnel…';
    const accessToken = randomBytes(24).toString('hex');
    const updates = new Map<string, string>([
      ['CONDUCTOR_ACCESS_TOKEN', accessToken],
      ['CONDUCTOR_SECRET_BACKEND', 'file'],
    ]);
    if (input.ngrokAuthtoken !== undefined && input.ngrokAuthtoken.trim() !== '') {
      updates.set('NGROK_AUTHTOKEN', input.ngrokAuthtoken.trim());
    }
    if (input.ngrokDomain !== undefined && input.ngrokDomain.trim() !== '') {
      updates.set('NGROK_DOMAIN', input.ngrokDomain.trim());
    }
    if (input.apiKeys !== undefined) {
      for (const [k, v] of Object.entries(input.apiKeys)) {
        if (/^[A-Z0-9_]{2,64}$/.test(k) && v.trim() !== '') {
          updates.set(k, v.trim());
        }
      }
    }
    const envLines = [...updates.entries()].map(([k, v]) => `${k}=${shellQuote(v)}`);
    const envBody = `${envLines.join('\n')}\n`;
    const dropPattern = `^(${[...updates.keys()].join('|')})=`;
    const mergeEnvScript = [
      REMOTE_PATH_EXPORT,
      'mkdir -p "$HOME/.conductor" && chmod 700 "$HOME/.conductor"',
      'umask 077',
      'TMP_ENV="$HOME/.conductor/remote.env.tmp"',
      `if [ -f "$HOME/.conductor/remote.env" ]; then grep -Ev ${shellQuote(dropPattern)} "$HOME/.conductor/remote.env" > "$TMP_ENV" || true; else : > "$TMP_ENV"; fi`,
      'cat >> "$TMP_ENV"',
      'mv "$TMP_ENV" "$HOME/.conductor/remote.env" && chmod 600 "$HOME/.conductor/remote.env"',
      // Persist NGROK_AUTHTOKEN into ngrok's own config too so it survives any env reset.
      'set -a; . "$HOME/.conductor/remote.env"; set +a',
      'if [ -n "${NGROK_AUTHTOKEN:-}" ] && command -v ngrok >/dev/null 2>&1; then ngrok config add-authtoken "$NGROK_AUTHTOKEN" >/dev/null 2>&1 || true; fi',
    ].join('\n');
    await this.sshExec(target, mergeEnvScript, job, 20_000, envBody);

    // Optional: pre-pull the agent sandbox Docker image if requested
    if (input.pullSandbox === true) {
      job.step = 'Pulling agent sandbox Docker image…';
      this.log(job, `Pulling ${SANDBOX_IMAGE}…`);
      const pullCmd = [
        REMOTE_PATH_EXPORT,
        `if docker info >/dev/null 2>&1; then docker pull ${shellQuote(SANDBOX_IMAGE)}; elif command -v sg >/dev/null 2>&1; then sg docker -c ${shellQuote(`docker pull ${SANDBOX_IMAGE}`)}; else echo "Docker daemon not reachable; pull sandbox later from the Agents screen."; fi`,
      ].join('\n');
      try {
        await this.sshExec(target, pullCmd, job, 1_200_000);
      } catch (err) {
        this.log(job, `Warning: sandbox image pull skipped (${err instanceof Error ? err.message : String(err)})`);
      }
    }

    // Stop any previous headless server and start a fresh detached one.
    // If Docker was just installed and the user was added to the docker group,
    // `sg docker` activates the group immediately without requiring re-login.
    const startCmd = [
      REMOTE_PATH_EXPORT,
      'set -a; . "$HOME/.conductor/remote.env"; set +a',
      'if [ -f "$HOME/.conductor/headless.pid" ]; then kill "$(cat "$HOME/.conductor/headless.pid")" 2>/dev/null || true; sleep 1; fi',
      'rm -f "$HOME/.conductor/headless.log"',
      'cd "$HOME/conductor-remote"',
      'if ! docker info >/dev/null 2>&1 && command -v sg >/dev/null 2>&1 && { id -nG 2>/dev/null | grep -qw docker || getent group docker 2>/dev/null | grep -qw "$USER"; }; then',
      '  nohup sg docker -c "node out/main/headless.js --no-qr" > "$HOME/.conductor/headless.log" 2>&1 < /dev/null &',
      'else',
      '  nohup node out/main/headless.js --no-qr > "$HOME/.conductor/headless.log" 2>&1 < /dev/null &',
      'fi',
      'echo $! > "$HOME/.conductor/headless.pid"',
    ].join('\n');
    await this.sshExec(target, startCmd, job, 30_000);

    // 6. Wait for Public URL in ~/.conductor/headless.log
    job.step = 'Waiting for ngrok tunnel URL…';
    let publicUrl: string | undefined;
    let pairUrl: string | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await new Promise((r) => setTimeout(r, 1_500));
      const logText = await this.sshExec(target, 'cat "$HOME/.conductor/headless.log" 2>/dev/null || true', job, 15_000);
      const urlMatch = /Public URL:\s+(https:\/\/\S+)/.exec(logText);
      const pairMatch = /Pairing link:\s+(https:\/\/\S+)/.exec(logText);
      if (urlMatch?.[1] !== undefined) {
        publicUrl = urlMatch[1];
        pairUrl = pairMatch?.[1];
        break;
      }
      if (/Failed to start remote server:|Fatal:/.test(logText)) {
        const errLine = logText.split('\n').find((l) => /Failed to start|Fatal:|ngrok/i.test(l));
        throw new Error(errLine ?? 'Headless server failed to start on remote host.');
      }
    }
    if (publicUrl === undefined) {
      throw new Error('Timed out waiting for ngrok URL. Check ~/.conductor/headless.log on the remote host (make sure NGROK_AUTHTOKEN is set).');
    }

    job.publicUrl = publicUrl;
    if (pairUrl !== undefined) job.pairUrl = pairUrl;
    job.step = 'Connecting Conductor app…';
    this.log(job, `Remote Conductor is live at ${publicUrl}`);

    if (this.options.onReady !== undefined) {
      await this.options.onReady({
        name: input.name?.trim() || remoteHostname || input.sshHost,
        url: publicUrl,
        token: accessToken,
        sshHost: input.sshHost,
        sshPort: input.sshPort,
        sshKeyPath: input.sshKeyPath,
      });
    }

    job.state = 'ready';
    job.step = 'Ready';
  }
}
