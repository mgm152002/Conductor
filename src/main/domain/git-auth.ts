import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Authenticated git network commands (fetch/push) without the token ever
// reaching argv, the remote URL, git config or logs. Git asks a throwaway
// GIT_ASKPASS script for credentials; the script prints the token from an
// environment variable only the child git process sees. Stored credential
// helpers are switched off for the call so the token is never saved to (or
// shadowed by) the user's keychain.

export const ASKPASS_SCRIPT = `#!/bin/sh
case "$1" in
  Username*|username*) printf '%s\\n' 'x-access-token' ;;
  *) printf '%s\\n' "$CONDUCTOR_GIT_TOKEN" ;;
esac
`;

export interface GitResult { code: number; stdout: string; stderr: string }

/** Replace every occurrence of `token` in `text`. */
export function scrub(text: string, token: string | undefined): string {
  return token ? text.replaceAll(token, '***') : text;
}

/**
 * Run `git -C cwd <args>` with GitHub credentials supplied through
 * GIT_ASKPASS. Output is scrubbed of the token before it is returned.
 */
export async function gitWithToken(cwd: string, args: string[], token: string | undefined, timeout = 300_000): Promise<GitResult> {
  const dir = token ? await mkdtemp(join(tmpdir(), 'conductor-askpass-')) : undefined;
  try {
    const askpass = dir ? join(dir, 'askpass.sh') : undefined;
    if (askpass) await writeFile(askpass, ASKPASS_SCRIPT, { mode: 0o700 });
    const env: NodeJS.ProcessEnv = {
      ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C',
      ...(askpass && token ? { GIT_ASKPASS: askpass, CONDUCTOR_GIT_TOKEN: token } : {}),
    };
    delete env['SSH_ASKPASS'];
    const prefix = token ? ['-c', 'credential.helper='] : [];
    return await new Promise<GitResult>((resolve, reject) => {
      execFile('git', ['-C', cwd, ...prefix, ...args], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout, env }, (error, stdout, stderr) => {
        const out = { stdout: scrub(String(stdout), token), stderr: scrub(String(stderr), token) };
        if (error === null) { resolve({ code: 0, ...out }); return; }
        const code = (error as NodeJS.ErrnoException).code;
        if (typeof code === 'number') { resolve({ code, ...out }); return; }
        reject(new Error(scrub(error.message, token)));
      });
    });
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
