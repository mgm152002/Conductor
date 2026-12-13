import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentAccount, AgentAccountInput, accountAdapterId, accountLaunchEnv, argProblem, envProblem, parseEnvLines, formatEnvLines } from '@shared/agent-accounts';
import { accountEnvironment } from '@main/adapters/account-environment';
import type { CliEnvironment } from '@main/adapters/local-cli-adapter';
import { AgentAccounts, loginScript } from '@main/desk/accounts';
import { CliRegistrar } from '@main/catalog/registrar';
import { Registry } from '@main/registry/registry';
import { ClaudeCodeAdapter } from '@main/adapters/claude-code-adapter';
import { CodexAppServerAdapter } from '@main/adapters/codex-app-server-adapter';
import { isFallbackTarget } from '@main/orchestrator/step-executor';
import { DESK } from '@shared/desk';
import type { AgentAdapter } from '@shared/adapter';

interface Spawned { executable: string; args: string[]; options?: { cwd?: string; env?: Record<string, string> } }
function recordingEnv(): CliEnvironment & { calls: Spawned[] } {
  const calls: Spawned[] = [];
  return {
    calls, pathEntries: ['/bin'], isExecutable: () => true, isPidAlive: () => false,
    spawn: (executable, args, options) => { calls.push({ executable, args, ...(options ? { options } : {}) }); return {} as never; },
  };
}

describe('account environment validation', () => {
  it('parses KEY=VALUE lines and rejects PATH, HOME and other reserved names', () => {
    expect(parseEnvLines('A=1\n# note\n\nB = x=y\n')).toEqual({ env: { A: '1', B: ' x=y' }, errors: [] });
    expect(parseEnvLines('PATH=/tmp\nHOME=/x\nhome=/y\nCODEX_HOME=/z\nDYLD_INSERT_LIBRARIES=a\nnot a pair\n1BAD=x\nA=1\nA=2').errors).toEqual([
      'PATH cannot be overridden', 'HOME cannot be overridden', 'home cannot be overridden', 'CODEX_HOME cannot be overridden',
      'DYLD_INSERT_LIBRARIES cannot be overridden', '"not a pair" is not KEY=VALUE', '"1BAD" is not a valid variable name', 'A is set twice',
    ]);
    expect(envProblem('ANTHROPIC_BASE_URL', 'https://x')).toBeUndefined();
    expect(envProblem('X', 'a\nb')).toMatch(/single line/);
    expect(formatEnvLines({ A: '1', B: '2' })).toBe('A=1\nB=2');
  });

  it('rejects launch options that bypass approvals', () => {
    expect(argProblem('--model')).toBeUndefined();
    expect(argProblem('--dangerously-skip-permissions')).toMatch(/bypass/);
    expect(argProblem('--permission-mode=bypassPermissions')).toMatch(/bypass/);
    expect(argProblem('--dangerously-bypass-approvals-and-sandbox')).toMatch(/bypass/);
  });

  it('validates the stored and IPC shapes', () => {
    const ok = { id: 'abcd1234', kind: 'claude', name: 'Work', configDir: '/tmp/a', env: { A: '1' }, args: ['--verbose'] };
    expect(AgentAccount.parse(ok)).toEqual(ok);
    expect(AgentAccount.safeParse({ ...ok, env: { PATH: '/x' } }).success).toBe(false);
    expect(AgentAccount.safeParse({ ...ok, configDir: 'relative' }).success).toBe(false);
    expect(AgentAccount.safeParse({ ...ok, args: ['--yolo'] }).success).toBe(false);
    expect(AgentAccountInput.safeParse({ kind: 'codex', name: 'n', configDir: '', env: {}, args: [] }).success).toBe(true);
    expect(DESK['desk.accounts'].safeParse({ op: 'add', account: { kind: 'codex', name: 'n', configDir: '', env: { HOME: '/x' }, args: [] } }).success).toBe(false);
  });

  it('maps each kind to its adapter id and config variable', () => {
    expect(accountAdapterId({ id: 'abcd1234', kind: 'claude' })).toBe('claude-code:abcd1234');
    expect(accountAdapterId({ id: 'abcd1234', kind: 'codex' })).toBe('codex:abcd1234');
    expect(accountLaunchEnv({ kind: 'claude', configDir: '/c', env: { A: '1' } })).toEqual({ A: '1', CLAUDE_CONFIG_DIR: '/c' });
    expect(accountLaunchEnv({ kind: 'codex', configDir: '/c', env: {} })).toEqual({ CODEX_HOME: '/c' });
  });
});

describe('accountEnvironment', () => {
  it('adds the account variables and options to every spawn', () => {
    const base = recordingEnv();
    const env = accountEnvironment(base, { CODEX_HOME: '/acct', X: '1' }, ['-c', 'model="o3"']);
    env.spawn('/bin/codex', ['app-server'], { cwd: '/repo', env: { MCP: 'a', CODEX_HOME: '/wrong' } });
    expect(base.calls).toEqual([{ executable: '/bin/codex', args: ['-c', 'model="o3"', 'app-server'], options: { cwd: '/repo', env: { MCP: 'a', CODEX_HOME: '/acct', X: '1' } } }]);
    expect(env.pathEntries).toBe(base.pathEntries);
  });
});

describe('CliRegistrar.accountAdapter', () => {
  const approver = async (): Promise<never> => { throw new Error('unused'); };
  it('builds the existing Claude and Codex adapters with the account environment, never as fallback targets', () => {
    const base = recordingEnv();
    const registrar = new CliRegistrar(new Registry(), base, undefined, approver);
    const claude = registrar.accountAdapter('claude-code', 'claude-code:abcd1234', 'Claude (Work)', { env: { CLAUDE_CONFIG_DIR: '/w' }, args: ['--verbose'] });
    const codex = registrar.accountAdapter('codex', 'codex:abcd1234', 'Codex (Work)', { env: { CODEX_HOME: '/w' }, args: [] });
    expect(claude).toBeInstanceOf(ClaudeCodeAdapter);
    expect(codex).toBeInstanceOf(CodexAppServerAdapter);
    for (const adapter of [claude, codex]) {
      expect(adapter.record.capabilities.map((c) => [c.id, c.fallbackTarget])).toEqual([[`objective.fulfill.${adapter.record.id}`, false]]);
      expect(isFallbackTarget(adapter.record)).toBe(false);
    }
    expect(claude.record.config).toMatchObject({ command: 'claude' });
    expect(codex.record.config).toMatchObject({ command: 'codex' });
    // The adapter spawns through the account environment.
    (claude as unknown as { env: CliEnvironment }).env.spawn('/bin/claude', ['-p'], { cwd: '/r' });
    expect(base.calls.at(-1)).toEqual({ executable: '/bin/claude', args: ['--verbose', '-p'], options: { cwd: '/r', env: { CLAUDE_CONFIG_DIR: '/w' } } });
  });

  it('needs tool approvals', () => {
    expect(() => new CliRegistrar(new Registry(), recordingEnv()).accountAdapter('codex', 'codex:x', 'x', { env: {}, args: [] })).toThrow(/tool approvals/);
  });
});

describe('AgentAccounts', () => {
  let dir: string;
  let registry: Registry;
  let scripts: string[];
  const build = (account: AgentAccount): AgentAdapter => new CliRegistrar(registry, recordingEnv(), undefined, async () => { throw new Error('unused'); })
    .accountAdapter(account.kind === 'codex' ? 'codex' : 'claude-code', accountAdapterId(account), account.name, { env: accountLaunchEnv(account), args: account.args });
  const make = (): AgentAccounts => new AgentAccounts(dir, registry, build, true, async (script) => { scripts.push(script); }, (command) => `/opt/bin/${command}`);
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'conductor-accounts-')); registry = new Registry(); scripts = []; });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('adds, edits, reloads and removes accounts as registered adapters', () => {
    const accounts = make();
    const [added] = accounts.add({ kind: 'claude', name: 'Work', configDir: '', env: { ANTHROPIC_BASE_URL: 'https://proxy' }, args: [] });
    const id = accountAdapterId(added!);
    expect(id).toMatch(/^claude-code:[a-z0-9]{8}$/);
    expect(added!.configDir).toBe(join(dir, 'agent-accounts', added!.id));
    expect(statSync(added!.configDir).isDirectory()).toBe(true);
    expect(registry.resolve(id).record.name).toBe('Work');
    expect(statSync(join(dir, 'agent-accounts.json')).mode & 0o777).toBe(0o600);

    const custom = join(dir, 'custom');
    accounts.update(added!.id, { kind: 'codex', name: 'Work 2', configDir: custom, env: {}, args: ['--verbose'] });
    expect(accounts.get(added!.id)).toEqual({ id: added!.id, kind: 'claude', name: 'Work 2', configDir: custom, env: {}, args: ['--verbose'] });
    expect(registry.resolve(id).record.name).toBe('Work 2');
    expect(registry.listAdapters()).toHaveLength(1);

    const reloadedRegistry = new Registry();
    registry = reloadedRegistry;
    const reloaded = make();
    expect(reloaded.list()).toHaveLength(1);
    expect(reloadedRegistry.has(id)).toBe(true);

    reloaded.remove(added!.id);
    expect(reloadedRegistry.has(id)).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'agent-accounts.json'), 'utf8'))).toEqual([]);
    expect(existsSync(custom)).toBe(true);
  });

  it('rejects invalid overrides without registering anything', () => {
    const accounts = make();
    expect(() => accounts.add({ kind: 'codex', name: 'x', configDir: '', env: { PATH: '/evil' }, args: [] })).toThrow(/PATH cannot be overridden/);
    expect(registry.listAdapters()).toHaveLength(0);
    expect(accounts.list()).toHaveLength(0);
  });

  it('opens the CLI sign-in with the account environment', async () => {
    const accounts = make();
    const [codex] = accounts.add({ kind: 'codex', name: 'Codex Work', configDir: '', env: { "QUOTE": "it's" }, args: [] });
    const shown = await accounts.login(codex!.id);
    expect(shown).toBe(`CODEX_HOME=${codex!.configDir} codex login`);
    expect(scripts[0]).toBe(loginScript('/opt/bin/codex', ['login'], { QUOTE: "it's", CODEX_HOME: codex!.configDir }));
    expect(scripts[0]).toContain(`export QUOTE='it'\\''s'`);
    expect(scripts[0]).toContain(`exec '/opt/bin/codex' 'login'`);
    const [, claude] = accounts.add({ kind: 'claude', name: 'Claude Work', configDir: '', env: {}, args: [] });
    await accounts.login(claude!.id);
    expect(scripts[1]).toContain(`export CLAUDE_CONFIG_DIR='${claude!.configDir}'`);
    expect(scripts[1]).toContain(`exec '/opt/bin/claude' '/login'`);
  });
});
