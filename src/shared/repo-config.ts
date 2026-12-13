import { z } from 'zod';

// Repository configuration: an optional, checked-in `.conductor/config.json`
// at the project root. It declares project actions (shown beside the user's
// own, which override them by name), commands to run after Conductor creates a
// thread worktree (`setup`), and commands to run before it removes one
// (`cleanup`). Unknown keys are ignored so newer files still load.

export const REPO_CONFIG_PATH = '.conductor/config.json';

const command = z.string().trim().min(1).max(2000).refine((v) => !/[\r\n\0]/.test(v), 'Commands must be a single line');
const commands = z.union([command.transform((c) => [c]), z.array(command).max(20)]).default([]);
const localUrl = z.string().url().max(2048).refine((v) => {
  const url = new URL(v);
  return (url.protocol === 'http:' || url.protocol === 'https:') && ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(url.hostname) && url.port !== '';
}, 'Preview must be a local URL with a port, e.g. http://localhost:3000');

export const RepoAction = z.object({
  name: z.string().trim().min(1).max(50),
  command,
  /** Same format as shortcut bindings, e.g. `Mod+Shift+t`. */
  hotkey: z.string().regex(/^(?:(?:Mod|Ctrl|Alt|Shift|Meta)\+){1,4}[A-Za-z0-9]$/).optional(),
  preview: localUrl.optional(),
});
export type RepoAction = z.infer<typeof RepoAction>;

export const RepoConfig = z.object({
  actions: z.array(RepoAction).max(50).default([]),
  setup: commands,
  cleanup: commands,
  /** Per-command limit for setup and cleanup. Defaults to 10 minutes. */
  timeoutSeconds: z.int().min(1).max(3600).optional(),
});
export type RepoConfig = z.infer<typeof RepoConfig>;

/** What the renderer sees: the parsed file, or why it could not be used. */
export interface RepoConfigView {
  found: boolean;
  actions: RepoAction[];
  setup: string[];
  cleanup: string[];
  error?: string;
}
