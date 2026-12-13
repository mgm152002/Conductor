import { z } from 'zod';

// Extra Claude Code / Codex instances, each signed in to its own account
// through an isolated configuration folder (CLAUDE_CONFIG_DIR / CODEX_HOME).
// Each runs as its own adapter (`claude-code:<id>`, `codex:<id>`) that is only
// used when chosen explicitly.

export const ACCOUNT_KINDS = {
  claude: { adapter: 'claude-code', label: 'Claude Code account', command: 'claude', configVar: 'CLAUDE_CONFIG_DIR', login: ['/login'] },
  codex: { adapter: 'codex', label: 'Codex account', command: 'codex', configVar: 'CODEX_HOME', login: ['login'] },
} as const;
export type AccountKind = keyof typeof ACCOUNT_KINDS;

export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Variables an account may not override: they change which programs and folders every CLI uses, or are set by the account itself. */
const RESERVED_ENV = /^(?:PATH|HOME|SHELL|USER|LOGNAME|TMPDIR|NODE_OPTIONS|CLAUDE_CONFIG_DIR|CODEX_HOME|DYLD_\w*|LD_\w*)$/i;
/** Launch options that would bypass Conductor's per-tool approvals. */
const BLOCKED_ARG = /^--?(?:dangerously-skip-permissions|dangerously-bypass-approvals-and-sandbox|permission-mode|yolo|full-auto|permission-prompt-tool|ask-for-approval|sandbox)(?:=.*)?$/i;

/** Why an environment override is not allowed, or undefined when it is. */
export function envProblem(key: string, value: string): string | undefined {
  if (!ENV_KEY.test(key)) return `"${key}" is not a valid variable name`;
  if (RESERVED_ENV.test(key)) return `${key} cannot be overridden`;
  if (/[\0\r\n]/.test(value)) return `${key} must be a single line`;
  if (value.length > 4096) return `${key} is too long`;
  return undefined;
}

/** Parse `KEY=VALUE` lines (blank lines and `#` comments are skipped). */
export function parseEnvLines(text: string): { env: Record<string, string>; errors: string[] } {
  const env: Record<string, string> = {};
  const errors: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) { errors.push(`"${line.slice(0, 40)}" is not KEY=VALUE`); continue; }
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1);
    const problem = envProblem(key, value);
    if (problem !== undefined) errors.push(problem);
    else if (Object.prototype.hasOwnProperty.call(env, key)) errors.push(`${key} is set twice`);
    else env[key] = value;
  }
  return { env, errors };
}

export function formatEnvLines(env: Readonly<Record<string, string>>): string {
  return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
}

export function argProblem(arg: string): string | undefined {
  if (/[\0\r\n]/.test(arg)) return 'Launch arguments must be single lines';
  if (BLOCKED_ARG.test(arg)) return `${arg} would bypass Conductor's approvals`;
  return undefined;
}

const absolutePath = z.string().max(4096).regex(/^\/[^\0\n]*$/, 'Use an absolute folder path');
export const AccountEnv = z.record(z.string(), z.string()).superRefine((env, ctx) => {
  const keys = Object.keys(env);
  if (keys.length > 64) ctx.addIssue({ code: 'custom', message: 'Use at most 64 variables' });
  for (const key of keys) {
    const problem = envProblem(key, env[key]!);
    if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem, path: [key] });
  }
});
export const AccountArgs = z.array(z.string().max(512)).max(32).superRefine((args, ctx) => {
  args.forEach((arg, index) => {
    const problem = argProblem(arg);
    if (problem !== undefined) ctx.addIssue({ code: 'custom', message: problem, path: [index] });
  });
});

export const AgentAccount = z.object({
  id: z.string().regex(/^[a-z0-9]{8}$/),
  kind: z.enum(['claude', 'codex']),
  name: z.string().trim().min(1).max(80),
  configDir: absolutePath,
  env: AccountEnv,
  args: AccountArgs,
});
export type AgentAccount = z.infer<typeof AgentAccount>;
/** What the settings form sends. An empty configDir uses the default folder. */
export const AgentAccountInput = AgentAccount.omit({ id: true }).extend({ configDir: z.union([z.literal(''), absolutePath]) });
export type AgentAccountInput = z.infer<typeof AgentAccountInput>;

export function accountAdapterId(account: Pick<AgentAccount, 'id' | 'kind'>): string {
  return `${ACCOUNT_KINDS[account.kind].adapter}:${account.id}`;
}

/** Map an account adapter id (`claude-code:<id>`, `codex:<id>`) back to its base adapter id. */
export function baseAdapterId(agentId: string): string {
  if (agentId.startsWith('claude-code:')) return 'claude-code';
  if (agentId.startsWith('codex:')) return 'codex';
  return agentId;
}

/** The variables an account's CLI runs with, on top of the normal agent environment. */
export function accountLaunchEnv(account: Pick<AgentAccount, 'kind' | 'configDir' | 'env'>): Record<string, string> {
  return { ...account.env, [ACCOUNT_KINDS[account.kind].configVar]: account.configDir };
}
