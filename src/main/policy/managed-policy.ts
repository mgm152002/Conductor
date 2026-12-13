import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { PermissionProfile } from '@shared/domain';
import { MANAGED_SETTING_MESSAGE, PERMISSION_PROFILE_RANK, profileAllowed, providerBlockReason, type ManagedPolicyView } from '@shared/policy';

// Organization policy, read once at startup. A missing file means no policy.
// An unreadable or invalid file fails closed: every provider is blocked, the
// permission ceiling is read-only and custom agents are disabled, so a typo
// can never widen what agents may do. Locked settings are only applied from a
// valid file.

export const MANAGED_POLICY_PATH = '/Library/Application Support/Conductor/policy.json';

const adapterId = z.string().trim().regex(/^[\w.:-]{1,120}$/, 'Use an adapter id such as codex or claude-code');
const settingKey = z.string().trim().min(1).max(200);

export const PolicyFile = z.strictObject({
  lockedSettings: z.record(settingKey, z.json()).optional(),
  allowedProviders: z.array(adapterId).max(500).optional(),
  blockedProviders: z.array(adapterId).max(500).optional(),
  maxPermissionProfile: z.enum(['read_only', 'assisted_execution', 'trusted_automation']).optional(),
  disableCustomAgents: z.boolean().optional(),
  disableAutoUpdate: z.boolean().optional(),
});
export type PolicyFileContent = z.infer<typeof PolicyFile>;

/**
 * Where to look, most authoritative first. The system-wide file always wins
 * over the per-user override, so a user cannot replace a deployed policy by
 * writing one into their own data folder. `CONDUCTOR_POLICY_PATH` (tests and
 * development builds only) replaces both.
 */
export function policyCandidates(userData: string, env: NodeJS.ProcessEnv = process.env, allowEnvOverride = true, platform: NodeJS.Platform = process.platform): string[] {
  const override = env['CONDUCTOR_POLICY_PATH'];
  if (allowEnvOverride && override !== undefined && override.trim() !== '') return [override];
  return [...(platform === 'darwin' ? [MANAGED_POLICY_PATH] : []), join(userData, 'policy.json')];
}

export class ManagedPolicy {
  private constructor(
    private readonly content: PolicyFileContent | undefined,
    readonly source: string | undefined,
    readonly error: string | undefined,
  ) {}

  static none(): ManagedPolicy { return new ManagedPolicy(undefined, undefined, undefined); }

  /** Parse policy text. Invalid input produces a fail-closed policy carrying the error. */
  static parse(text: string, source: string): ManagedPolicy {
    let json: unknown;
    try { json = JSON.parse(text); } catch (err) {
      return new ManagedPolicy(undefined, source, `The policy is not valid JSON (${err instanceof Error ? err.message : String(err)}).`);
    }
    const parsed = PolicyFile.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? issue.path.join('.') + ': ' : '';
      return new ManagedPolicy(undefined, source, `The policy is invalid (${where}${issue?.message ?? 'unknown error'}).`);
    }
    return new ManagedPolicy(parsed.data, source, undefined);
  }

  /** Read the first existing candidate. */
  static load(candidates: readonly string[], read: (path: string) => string = (p) => readFileSync(p, 'utf8'), exists: (path: string) => boolean = existsSync): ManagedPolicy {
    for (const path of candidates) {
      if (!exists(path)) continue;
      let text: string;
      try { text = read(path); } catch (err) {
        return new ManagedPolicy(undefined, path, `The policy could not be read (${err instanceof Error ? err.message : String(err)}).`);
      }
      return ManagedPolicy.parse(text, path);
    }
    return ManagedPolicy.none();
  }

  get active(): boolean { return this.source !== undefined; }
  private get invalid(): boolean { return this.error !== undefined; }

  private cachedView: ManagedPolicyView | undefined;

  /** Why an adapter may not run, or undefined when it may. Account adapters (`codex:work`) match their base id too. */
  providerBlocked(id: string): string | undefined {
    if (!this.active) return undefined;
    this.cachedView ??= this.view();
    return providerBlockReason(this.cachedView, id);
  }

  get maxPermissionProfile(): PermissionProfile | undefined {
    if (!this.active) return undefined;
    return this.invalid ? 'read_only' : this.content!.maxPermissionProfile;
  }

  /** The stricter of `profile` and the policy ceiling. */
  capProfile(profile: PermissionProfile): PermissionProfile {
    const max = this.maxPermissionProfile;
    return max !== undefined && PERMISSION_PROFILE_RANK[profile] > PERMISSION_PROFILE_RANK[max] ? max : profile;
  }

  assertProfileAllowed(profile: PermissionProfile): void {
    if (!profileAllowed(profile, this.maxPermissionProfile)) {
      throw new Error(`${MANAGED_SETTING_MESSAGE}: the permission profile cannot be higher than ${this.maxPermissionProfile}.`);
    }
  }

  get customAgentsDisabled(): boolean {
    return this.active && (this.invalid || this.content!.disableCustomAgents === true);
  }

  get autoUpdateDisabled(): boolean {
    return this.content?.disableAutoUpdate === true;
  }

  /** The forced value of a locked setting. */
  locked(key: string): { value: unknown } | undefined {
    const locked = this.content?.lockedSettings;
    return locked !== undefined && Object.prototype.hasOwnProperty.call(locked, key.trim()) ? { value: locked[key.trim()] } : undefined;
  }

  assertSettingWritable(key: string): void {
    if (this.locked(key) !== undefined) throw new Error(`${MANAGED_SETTING_MESSAGE}: "${key.trim()}" cannot be changed.`);
  }

  view(): ManagedPolicyView {
    const c = this.content;
    return {
      active: this.active,
      ...(this.source !== undefined ? { source: this.source } : {}),
      ...(this.error !== undefined ? { error: this.error } : {}),
      lockedSettings: { ...(c?.lockedSettings ?? {}) },
      ...(this.invalid ? { allowedProviders: [] } : c?.allowedProviders !== undefined ? { allowedProviders: [...c.allowedProviders] } : {}),
      blockedProviders: [...(c?.blockedProviders ?? [])],
      ...(this.maxPermissionProfile !== undefined ? { maxPermissionProfile: this.maxPermissionProfile } : {}),
      disableCustomAgents: this.customAgentsDisabled,
      disableAutoUpdate: this.autoUpdateDisabled,
    };
  }
}
