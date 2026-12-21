import { describe, expect, it } from 'vitest';
import { backgroundJobs, cliBinDir, jobsFinishedPrompt, parsePs, processFamily, waitForJobs, type ProcessInfo } from '../../src/main/adapters/background-jobs';

const p = (pid: number, ppid: number, pgid: number, command: string): ProcessInfo => ({ pid, ppid, pgid, command });

describe('parsePs', () => {
  it('reads pid, ppid, pgid and the full command line', () => {
    expect(parsePs('  101    1  101 /usr/bin/opencode acp\n 202  101  202 /bin/zsh -lc sleep 5 && echo hi\n')).toEqual([
      p(101, 1, 101, '/usr/bin/opencode acp'),
      p(202, 101, 202, '/bin/zsh -lc sleep 5 && echo hi'),
    ]);
  });
});

describe('backgroundJobs', () => {
  const cli = 100;
  const table = [
    p(cli, 1, cli, 'opencode acp'),
    p(110, cli, cli, 'node mcp-server.js'), // MCP server started with the session
    p(120, cli, 120, '/bin/zsh -lc codex exec ... & claude -p ... & wait'), // background job (own group)
    p(121, 120, 120, 'codex exec --json'),
    p(130, cli, cli, '/bin/zsh -l'), // persistent interactive shell, not a job
    p(140, 1, cli, 'bash -c sleep 60'), // orphaned after the CLI exited, still in its group
    p(150, 1, 150, 'zsh -c unrelated'), // someone else's shell
    p(160, cli, cli, 'codex exec --json grade'), // a shell that exec'd its single command
    p(170, cli, cli, 'node /x/typescript-language-server --stdio'), // helper started mid-turn
    p(180, cli, cli, 'npx -y @modelcontextprotocol/server-fetch'), // MCP server started mid-turn
  ];

  it('finds new jobs in the CLI family, skipping its helpers and reporting each job once', () => {
    const jobs = backgroundJobs(cli, table, new Set([110]));
    expect(jobs.map((j) => j.pid)).toEqual([120, 140, 160]);
    expect(jobs[0]!.command).toContain('codex exec');
  });

  it('ignores shells that were already running before the turn', () => {
    expect(backgroundJobs(cli, table, new Set([110, 120, 121, 140, 160]))).toEqual([]);
  });

  it('skips Codex helpers it starts mid-turn and keeps alive (code-mode host, node_repl, SkyComputerUse)', () => {
    const bin = '/u/.codex/packages/standalone/releases/0.172.0/bin';
    const codex = [
      p(cli, 1, cli, '/u/.local/bin/codex app-server -c x=y'),
      p(210, cli, 210, `${bin}/codex-code-mode-host --listen grpc+stdio://`),
      p(211, cli, 211, `${bin}/codex-exec-server`),
      p(220, cli, 220, '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl --require-browser-access'),
      p(225, cli, 225, '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node --experimental-vm-modules /var/folders/wq/x/T/.tmphrA3gT/kernel.js --session-id b4ec --working-dir /repo'),
      p(226, cli, 226, '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node /var/folders/wq/x/T/.tmphrA3gT/trusted-worker.js /repo'),
      p(227, cli, 227, '/opt/homebrew/bin/node --experimental-vm-modules /var/folders/wq/x/T/.tmpAbC123/kernel.js --session-id b4ec --working-dir /repo'),
      p(228, cli, 228, '/opt/homebrew/bin/node /var/folders/wq/x/T/.tmpAbC123/trusted-worker.js /repo'),
      p(221, cli, 221, '/u/.codex/computer-use/Codex Computer Use.app/Contents/SharedSupport/SkyComputerUseClient.app/Contents/MacOS/SkyComputerUseClient'),
      p(222, cli, 222, 'SkyComputerUseCl'),
      p(223, cli, 223, '/u/.codex/computer-use/Codex Computer Use.app/Contents/MacOS/SkyComputerUseService'),
      p(224, cli, 224, '/u/.codex/computer-use/Codex Computer Use.app/Contents/SharedSupport/CUALockScreenGuardian.app/Contents/MacOS/CUALockScreenGuardian'),
      p(230, cli, 230, '/bin/zsh -lc npm test'),
    ];
    expect(backgroundJobs(cli, codex, new Set(), bin).map((j) => j.pid)).toEqual([230]);
    // Without the bin folder, helper patterns alone still skip Codex's internal helpers.
    expect(backgroundJobs(cli, codex, new Set()).map((j) => j.pid)).toEqual([230]);
  });

  it('finds the CLI bin folder through symlinks, but not for an interpreter', () => {
    const links: Record<string, string> = { '/u/.local/bin/codex': '/u/.codex/packages/standalone/releases/0.172.0/bin/codex', '/opt/bin/node': '/opt/bin/node' };
    const resolve = (path: string): string => links[path] ?? path;
    expect(cliBinDir('/u/.local/bin/codex app-server', resolve)).toBe('/u/.codex/packages/standalone/releases/0.172.0/bin');
    expect(cliBinDir('/opt/bin/node /x/opencode.js acp', resolve)).toBeUndefined();
    expect(cliBinDir('opencode acp', resolve)).toBeUndefined();
  });

  it('skips persistent dev servers while still waiting on finite commands', () => {
    const devTable = [
      p(cli, 1, cli, '/u/.local/bin/codex app-server'),
      p(310, cli, 310, '/bin/zsh -lc npm run dev'),
      p(311, 310, 310, 'node /repo/node_modules/.bin/electron-vite dev'),
      p(312, 310, 310, 'node /repo/dist/server.js'),
      p(320, cli, 320, '/bin/zsh -lc pnpm dev'),
      p(330, cli, 330, '/bin/zsh -lc npm test'),
    ];
    expect(backgroundJobs(cli, devTable, new Set()).map((j) => j.pid)).toEqual([330]);
  });

  it('builds the family from descendants and the process group', () => {
    expect([...processFamily(cli, table)].sort((a, b) => a - b)).toEqual([110, 120, 121, 130, 140, 160, 170, 180]);
  });
});

describe('waitForJobs', () => {
  it('resolves "done" once every job has exited', async () => {
    let alive = new Set([1, 2]);
    let polls = 0;
    const result = await waitForJobs([{ pid: 1, command: 'a' }, { pid: 2, command: 'b' }], {
      isAlive: (pid) => { polls += 1; if (polls > 2) alive = new Set(); return alive.has(pid); },
      pollMs: 1, maxMs: 1_000,
    });
    expect(result).toBe('done');
  });

  it('stops on abort and on the time cap', async () => {
    const controller = new AbortController();
    const waiting = waitForJobs([{ pid: 1, command: 'a' }], { isAlive: () => true, pollMs: 5, maxMs: 10_000, signal: controller.signal });
    controller.abort();
    expect(await waiting).toBe('aborted');
    expect(await waitForJobs([{ pid: 1, command: 'a' }], { isAlive: () => true, pollMs: 1, maxMs: 5 })).toBe('timeout');
  });
});

describe('jobsFinishedPrompt', () => {
  it('names the finished commands and asks the agent to finish', () => {
    const text = jobsFinishedPrompt([{ pid: 1, command: '/bin/zsh -lc codex exec "grade"' }], 'done');
    expect(text).toContain('codex exec');
    expect(text).toMatch(/finished/i);
  });
});

describe('Antigravity follow-up turn', () => {
  it('resumes the same conversation with the follow-up prompt, keeping the other flags', async () => {
    const { followUpArgs } = await import('../../src/main/adapters/antigravity-adapter');
    const args = ['--model', 'm', '--sandbox', '--add-dir', '/x', '-p', 'Conductor task…'];
    expect(followUpArgs(args, 'conv-1', 'jobs done')).toEqual(['--model', 'm', '--sandbox', '--add-dir', '/x', '--conversation', 'conv-1', '-p', 'jobs done']);
    expect(followUpArgs([...followUpArgs(args, 'conv-1', 'a')], 'conv-1', 'b')).toEqual(['--model', 'm', '--sandbox', '--add-dir', '/x', '--conversation', 'conv-1', '-p', 'b']);
  });
});
