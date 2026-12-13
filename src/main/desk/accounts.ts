import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, mkdtempSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { AgentAdapter } from '@shared/adapter';
import { ACCOUNT_KINDS, AgentAccount, AgentAccountInput, accountAdapterId, accountLaunchEnv } from '@shared/agent-accounts';
import { defaultCliEnvironment, discoverOnPath } from '../adapters/local-cli-adapter';
import type { Registry } from '../registry/registry';

// Claude Code and Codex account profiles (agent-accounts.json beside the
// database). Desktop-only, like custom ACP profiles: kept out of generic
// preferences, which a connected controller can also change.

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** A self-deleting shell script that runs an account's CLI sign-in with its environment. */
export function loginScript(executable: string, args: readonly string[], env: Readonly<Record<string, string>>): string {
  return ['#!/bin/sh', 'rm -f "$0"',
    ...Object.entries(env).map(([key, value]) => `export ${key}=${shellQuote(value)}`),
    `exec ${[executable, ...args].map(shellQuote).join(' ')}`, ''].join('\n');
}

export type LoginLauncher = (script: string) => Promise<void>;

/** Open the script in a new Terminal.app window (macOS). */
export const terminalLauncher: LoginLauncher = async (script) => {
  if (process.platform !== 'darwin') throw new Error('Sign in from a terminal on this system.');
  const dir = mkdtempSync(join(tmpdir(), 'conductor-login-'));
  const file = join(dir, 'sign-in.command');
  writeFileSync(file, script, { mode: 0o700, flag: 'wx' });
  chmodSync(file, 0o700);
  await new Promise<void>((resolve, reject) => {
    execFile('/usr/bin/open', ['-a', 'Terminal', file], { timeout: 15_000 }, (err) => { if (err) reject(err); else resolve(); });
  });
};

export class AgentAccounts {
  private accounts: AgentAccount[] = [];
  private readonly file: string;

  constructor(
    private readonly folder: string,
    private readonly registry: Registry,
    /** Builds the account's Claude Code / Codex adapter (CliRegistrar.accountAdapter). */
    private readonly build: (account: AgentAccount) => AgentAdapter,
    enabled = true,
    private readonly launch: LoginLauncher = terminalLauncher,
    private readonly resolveCommand: (command: string) => string | undefined = (command) => discoverOnPath(command, defaultCliEnvironment()),
  ) {
    this.file = join(folder, 'agent-accounts.json');
    if (!enabled || !existsSync(this.file)) return;
    try {
      this.accounts = z.array(AgentAccount).parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch { console.warn('Unable to load agent accounts'); return; }
    for (const account of this.accounts) {
      try { this.registry.register(this.build(account)); } catch (err) { console.warn(`Unable to register agent account ${account.name}:`, err); }
    }
  }

  list(): AgentAccount[] { return this.accounts; }

  get(id: string): AgentAccount {
    const account = this.accounts.find((a) => a.id === id);
    if (account === undefined) throw new Error('Account not found');
    return account;
  }

  defaultConfigDir(id: string): string { return join(this.folder, 'agent-accounts', id); }

  private save(next: AgentAccount[]): void {
    const temp = this.file + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(temp, this.file);
    this.accounts = next;
  }

  private complete(id: string, data: AgentAccountInput): AgentAccount {
    const input = AgentAccountInput.parse(data);
    const account = AgentAccount.parse({ ...input, id, configDir: input.configDir === '' ? this.defaultConfigDir(id) : input.configDir });
    mkdirSync(account.configDir, { recursive: true, mode: 0o700 });
    return account;
  }

  add(data: AgentAccountInput): AgentAccount[] {
    let id = randomBytes(4).toString('hex');
    while (this.accounts.some((a) => a.id === id)) id = randomBytes(4).toString('hex');
    const account = this.complete(id, data);
    this.registry.register(this.build(account));
    try { this.save([...this.accounts, account]); } catch (err) { this.registry.deregister(accountAdapterId(account)); throw err; }
    return this.list();
  }

  /** Replace an account's settings. Its kind stays the same. */
  update(id: string, data: AgentAccountInput): AgentAccount[] {
    const previous = this.get(id);
    const account = this.complete(id, { ...data, kind: previous.kind });
    const adapterId = accountAdapterId(previous);
    const replacement = this.build(account);
    this.registry.deregister(adapterId);
    try {
      this.registry.register(replacement);
      this.save(this.accounts.map((a) => (a.id === id ? account : a)));
    } catch (err) {
      this.registry.deregister(adapterId);
      this.registry.register(this.build(previous));
      throw err;
    }
    return this.list();
  }

  remove(id: string): AgentAccount[] {
    const account = this.get(id);
    this.save(this.accounts.filter((a) => a.id !== id));
    this.registry.deregister(accountAdapterId(account));
    return this.list();
  }

  /** Open the CLI's sign-in in a terminal with this account's environment. Returns the command, for display. */
  async login(id: string): Promise<string> {
    const account = this.get(id);
    const kind = ACCOUNT_KINDS[account.kind];
    const executable = this.resolveCommand(kind.command);
    if (executable === undefined) throw new Error(`${kind.command} was not found. Install it first.`);
    mkdirSync(account.configDir, { recursive: true, mode: 0o700 });
    await this.launch(loginScript(executable, kind.login, accountLaunchEnv(account)));
    return `${kind.configVar}=${account.configDir} ${kind.command} ${kind.login.join(' ')}`;
  }
}
