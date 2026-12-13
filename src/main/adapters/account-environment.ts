import type { CliEnvironment } from './local-cli-adapter';

/**
 * The agent environment with an account's variables and launch options added
 * to every process the adapter spawns. The account variables win over the
 * adapter's own per-launch variables so the isolated config folder is always
 * used; extra options go before the adapter's arguments, so Conductor's own
 * flags (permission mode, output format) come last and take precedence.
 */
export function accountEnvironment(base: CliEnvironment, env: Readonly<Record<string, string>>, args: readonly string[] = []): CliEnvironment {
  return {
    pathEntries: base.pathEntries,
    isExecutable: (candidate) => base.isExecutable(candidate),
    isPidAlive: (pid) => base.isPidAlive(pid),
    ...(base.killProcessGroup !== undefined ? { killProcessGroup: (pid: number, signal: NodeJS.Signals) => base.killProcessGroup!(pid, signal) } : {}),
    spawn: (executable, launchArgs, options) => base.spawn(executable, [...args, ...launchArgs], {
      ...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
      env: { ...(options?.env ?? {}), ...env },
    }),
  };
}
