import type { PermissionProfile } from './domain';

// A read-only policy an organization can deploy to this Mac
// (`/Library/Application Support/Conductor/policy.json`). The main process
// enforces it; the renderer only reflects it (see main/policy/managed-policy.ts).

export const MANAGED_SETTING_MESSAGE = 'Managed by your organization';

export interface ManagedPolicyView {
  /** A policy file was found (valid or not). */
  active: boolean;
  /** Path the policy was read from. */
  source?: string;
  /** Why the policy file is invalid. Restrictions then fail closed. */
  error?: string;
  /** Settings keys forced to these values. Writes are rejected. */
  lockedSettings: Record<string, unknown>;
  /** When present, only these adapter ids (or their base ids, e.g. `claude-code`) may run. */
  allowedProviders?: string[];
  blockedProviders: string[];
  maxPermissionProfile?: PermissionProfile;
  disableCustomAgents: boolean;
  disableAutoUpdate: boolean;
}

export const PERMISSION_PROFILE_RANK: Readonly<Record<PermissionProfile, number>> = { read_only: 0, assisted_execution: 1, trusted_automation: 2 };

/** Whether `profile` is within the policy's permission ceiling. */
export function profileAllowed(profile: PermissionProfile, max: PermissionProfile | undefined): boolean {
  return max === undefined || PERMISSION_PROFILE_RANK[profile] <= PERMISSION_PROFILE_RANK[max];
}

/**
 * Why the policy stops an adapter from running, or undefined when it may run.
 * Account adapters (`codex:work`) also match their base id (`codex`). An
 * invalid policy blocks every adapter.
 */
export function providerBlockReason(policy: ManagedPolicyView, id: string): string | undefined {
  if (!policy.active) return undefined;
  if (policy.error !== undefined) return `Blocked because your organization's Conductor policy is invalid. ${policy.error}`;
  const base = id.split(':')[0]!;
  const named = (list: readonly string[] | undefined): boolean => list !== undefined && (list.includes(id) || list.includes(base));
  if (policy.disableCustomAgents && id.startsWith('acp-')) return 'Custom agents are disabled by your organization.';
  if (named(policy.blockedProviders)) return 'This agent is blocked by your organization.';
  if (policy.allowedProviders !== undefined && !named(policy.allowedProviders)) return 'This agent is not allowed by your organization.';
  return undefined;
}
