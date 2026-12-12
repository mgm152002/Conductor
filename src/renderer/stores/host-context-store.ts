import { create } from 'zustand';
import type {
  RemoteCliAuthStatus,
  RemoteCliId,
  RemoteConductorActive,
  RemoteConductorProfile,
  RemoteProvisionStatus,
} from '@shared/remote-conductor';

export interface SshSetupFormDraft {
  sshHost: string;
  sshPort: string;
  sshKeyPath: string;
  sshLabel: string;
  ngrokAuthtoken: string;
  ngrokDomain: string;
  selectedClis: RemoteCliId[];
  pullSandbox: boolean;
  showAdvanced: boolean;
  openaiKey: string;
  anthropicKey: string;
  geminiKey: string;
}

const DEFAULT_SSH_FORM: SshSetupFormDraft = {
  sshHost: '',
  sshPort: '',
  sshKeyPath: '',
  sshLabel: '',
  ngrokAuthtoken: '',
  ngrokDomain: '',
  selectedClis: ['codex', 'claude-code'],
  pullSandbox: false,
  showAdvanced: false,
  openaiKey: '',
  anthropicKey: '',
  geminiKey: '',
};

interface HostContextState {
  active: RemoteConductorActive | null;
  profiles: RemoteConductorProfile[];
  delegations: Record<string, string>;
  loaded: boolean;
  dialogOpen: boolean;
  /** Active or most recent SSH deploy job — persists across dialog close/reopen. */
  provision: RemoteProvisionStatus | null;
  /** Persisted SSH setup form draft — survives closing and reopening the dialog. */
  sshForm: SshSetupFormDraft;
  /** Active or most recent remote CLI auth session — persists across close/reopen. */
  authSession: RemoteCliAuthStatus | null;
  refresh: () => Promise<void>;
  setDelegation: (entityKey: string, hostId: string | null) => Promise<void>;
  openDialog: () => void;
  closeDialog: () => void;
  setProvision: (job: RemoteProvisionStatus | null) => void;
  cancelProvision: () => Promise<void>;
  patchSshForm: (patch: Partial<SshSetupFormDraft>) => void;
  setAuthSession: (session: RemoteCliAuthStatus | null) => void;
}

let provisionTimer: ReturnType<typeof setInterval> | undefined;
let authTimer: ReturnType<typeof setInterval> | undefined;

function stopProvisionPolling(): void {
  if (provisionTimer !== undefined) {
    clearInterval(provisionTimer);
    provisionTimer = undefined;
  }
}

function ensureProvisionPolling(): void {
  if (provisionTimer !== undefined) return;
  provisionTimer = setInterval(() => {
    const job = useHostContextStore.getState().provision;
    if (job === null || job.state !== 'running') {
      stopProvisionPolling();
      return;
    }
    void window.conductor.remoteConductor?.provisionStatus(job.id).then((next) => {
      useHostContextStore.setState({ provision: next });
      if (next.state !== 'running') {
        stopProvisionPolling();
        if (next.state === 'ready') void useHostContextStore.getState().refresh();
      }
    }).catch(() => undefined);
  }, 1_000);
}

function ensureAuthPolling(): void {
  if (authTimer !== undefined) return;
  authTimer = setInterval(() => {
    const session = useHostContextStore.getState().authSession;
    if (session === null || session.state !== 'running') {
      clearInterval(authTimer);
      authTimer = undefined;
      return;
    }
    void window.conductor.remoteConductor?.cliAuthStatus(session.id).then((next) => {
      useHostContextStore.setState({ authSession: next });
      if (next.state !== 'running') {
        clearInterval(authTimer);
        authTimer = undefined;
      }
    }).catch(() => undefined);
  }, 1_000);
}

export const useHostContextStore = create<HostContextState>((set, get) => ({
  active: null,
  profiles: [],
  delegations: {},
  loaded: false,
  dialogOpen: false,
  provision: null,
  sshForm: DEFAULT_SSH_FORM,
  authSession: null,
  refresh: async () => {
    try {
      const [state, delegations] = await Promise.all([
        window.conductor.remoteConductor?.status(),
        window.conductor.remoteConductor?.getDelegations().catch(() => undefined),
      ]);
      const active = state?.active ?? null;
      const profiles = state?.profiles ?? [];
      const nextTitle = active !== null ? `Conductor — Cloud: ${active.name}` : 'Conductor — Local';
      if (document.title !== nextTitle) document.title = nextTitle;
      const prev = get();
      const nextDelegations = delegations ?? prev.delegations;
      const unchanged = prev.loaded
        && JSON.stringify(prev.active) === JSON.stringify(active)
        && JSON.stringify(prev.profiles) === JSON.stringify(profiles)
        && JSON.stringify(prev.delegations) === JSON.stringify(nextDelegations);
      if (!unchanged) {
        set({ active, profiles, ...(delegations !== undefined ? { delegations } : {}), loaded: true });
      }
    } catch {
      if (!get().loaded) set({ loaded: true });
    }
  },
  setDelegation: async (entityKey, hostId) => {
    const next = await window.conductor.remoteConductor.setDelegation(entityKey, hostId);
    set({ delegations: next });
  },
  openDialog: () => { set({ dialogOpen: true }); },
  closeDialog: () => { set({ dialogOpen: false }); },
  setProvision: (provision) => {
    set({ provision });
    if (provision !== null && provision.state === 'running') ensureProvisionPolling();
    else stopProvisionPolling();
  },
  cancelProvision: async () => {
    const cur = get().provision;
    if (cur === null || cur.state !== 'running') return;
    stopProvisionPolling();
    try {
      const cancelled = await window.conductor.remoteConductor.provisionCancel(cur.id);
      set({ provision: cancelled });
    } catch {
      set({ provision: { ...cur, state: 'cancelled', step: 'Deployment stopped' } });
    }
  },
  patchSshForm: (patch) => {
    set((s) => ({ sshForm: { ...s.sshForm, ...patch } }));
  },
  setAuthSession: (authSession) => {
    set({ authSession });
    if (authSession !== null && authSession.state === 'running') ensureAuthPolling();
  },
}));

/**
 * Resolve where an entity's prompts run (Local Mac vs a delegated or connected
 * Cloud host) so UI indicators like the Environment card stay accurate live.
 */
export function resolveExecutionHost(
  state: Pick<HostContextState, 'active' | 'profiles' | 'delegations'>,
  entityKeys: Array<string | undefined>,
): { remote: boolean; label: string; title: string } {
  if (state.active !== null) {
    return {
      remote: true,
      label: `Cloud · ${state.active.name}`,
      title: `This thread runs on Cloud · ${state.active.name}`,
    };
  }
  for (const key of entityKeys) {
    if (key === undefined) continue;
    const hostId = state.delegations[key];
    if (hostId === undefined) continue;
    const profile = state.profiles.find((p) => p.id === hostId);
    const name = profile?.name ?? hostId;
    return {
      remote: true,
      label: `Cloud · ${name}`,
      title: `Delegated to Cloud · ${name}`,
    };
  }
  return { remote: false, label: 'This Mac', title: 'This thread runs on this Mac' };
}
