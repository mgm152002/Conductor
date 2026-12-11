import { z } from 'zod';
import type { SandboxStatus } from './sandbox-agents';

// Controlling a remote headless Conductor instance (reached via ngrok or direct
// HTTP) from the local Conductor desktop app. Auth tokens stay in the main
// process and are never returned to the renderer.

export const REMOTE_CLI_IDS = ['codex', 'claude-code', 'opencode', 'antigravity', 'kiro'] as const;
export type RemoteCliId = (typeof REMOTE_CLI_IDS)[number];

export interface RemoteProvisionInput {
  /** SSH target (`user@host` or `~/.ssh/config` alias). */
  sshHost: string;
  /** Optional custom SSH port (default 22). */
  sshPort?: number;
  /** Optional SSH private key path (`-i`). */
  sshKeyPath?: string;
  /** Friendly display name in Conductor. */
  name?: string;
  /** Agent CLIs to install on the remote host. */
  clis: RemoteCliId[];
  /** Optional ngrok authtoken (configured on the remote host if provided). */
  ngrokAuthtoken?: string;
  /** Optional static ngrok domain. */
  ngrokDomain?: string;
  /** Pull the agent sandbox Docker image during setup (~12 GB). */
  pullSandbox?: boolean;
  /** Optional API keys written to ~/.conductor/remote.env (0600) on the remote host. */
  apiKeys?: Record<string, string>;
}

export interface RemoteProvisionStatus {
  id: string;
  sshHost: string;
  state: 'running' | 'ready' | 'error' | 'cancelled';
  step: string;
  logs: string[];
  remoteOs?: string;
  remoteArch?: string;
  installedClis: RemoteCliId[];
  publicUrl?: string;
  pairUrl?: string;
  error?: string;
}

export interface RemoteDelegationResult {
  kind: 'project' | 'agent' | 'chat';
  hostId: string;
  hostName: string;
  hostUrl: string;
  remoteId: string;
  syncedItems: string[];
}

export interface RemoteMcpSyncResult {
  synced: string[];
  totalLocal: number;
  failed: Array<{ name: string; error: string }>;
}

export interface RemoteCliStatusEntry {
  cli: RemoteCliId;
  installed: boolean;
  signedIn: boolean;
}

export interface RemoteCliAuthStatus {
  id: string;
  cli: RemoteCliId;
  sshHost: string;
  state: 'running' | 'completed' | 'error' | 'cancelled';
  /** Detected OAuth / device-code login URL (also auto-opened in local browser). */
  authUrl?: string;
  /** Detected device verification code, if any. */
  deviceCode?: string;
  /** Localhost OAuth callback port being forwarded over SSH, if any. */
  forwardedPort?: number;
  logs: string[];
  error?: string;
}

export interface RemoteConductorProfile {
  id: string;
  name: string;
  url: string;
  /** SSH host if provisioned via one-click SSH setup (enables remote CLI auth). */
  sshHost?: string;
  sshPort?: number;
  sshKeyPath?: string;
  createdAt: string;
  lastConnectedAt?: string;
}

export interface RemoteConductorActive {
  id: string;
  name: string;
  url: string;
  sshHost?: string;
  connected: boolean;
  hostname?: string;
  platform?: string;
  error?: string;
}

export interface RemoteConductorState {
  active: RemoteConductorActive | null;
  profiles: RemoteConductorProfile[];
}

export const REMOTE_CONDUCTOR_SCHEMAS = {
  'remoteConductor.status': z.void(),
  'remoteConductor.connect': z.object({
    name: z.string().trim().max(80).optional(),
    /** Pairing link (`https://…/#pair=…`), token link (`https://…/#token=…`), or base URL. */
    url: z.string().trim().min(1).max(2000),
    /** Optional access token or pairing code when not embedded in the URL fragment. */
    token: z.string().trim().max(500).optional(),
    sshHost: z.string().trim().max(255).optional(),
    sshPort: z.number().int().min(1).max(65535).optional(),
    sshKeyPath: z.string().trim().max(1024).optional(),
  }),
  'remoteConductor.connectSaved': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.disconnect': z.void(),
  'remoteConductor.remove': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.update': z.object({
    id: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(80).optional(),
    url: z.string().trim().min(1).max(2000).optional(),
    token: z.string().trim().min(1).max(500).optional(),
    sshHost: z.string().trim().max(255).nullable().optional(),
    sshPort: z.number().int().min(1).max(65535).nullable().optional(),
    sshKeyPath: z.string().trim().max(1024).nullable().optional(),
  }),
  'remoteConductor.provisionStart': z.object({
    sshHost: z.string().trim().min(1).max(255),
    sshPort: z.number().int().min(1).max(65535).optional(),
    sshKeyPath: z.string().trim().max(1024).optional(),
    name: z.string().trim().max(80).optional(),
    clis: z.array(z.enum(REMOTE_CLI_IDS)).max(10),
    ngrokAuthtoken: z.string().trim().max(500).optional(),
    ngrokDomain: z.string().trim().max(255).optional(),
    pullSandbox: z.boolean().optional(),
    apiKeys: z.record(z.string().regex(/^[A-Z0-9_]{2,64}$/), z.string().max(4096)).optional(),
  }),
  'remoteConductor.provisionStatus': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.provisionCancel': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.cliAuthStart': z.object({
    sshHost: z.string().trim().min(1).max(255),
    sshPort: z.number().int().min(1).max(65535).optional(),
    sshKeyPath: z.string().trim().max(1024).optional(),
    cli: z.enum(REMOTE_CLI_IDS),
  }),
  'remoteConductor.cliAuthStatus': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.cliAuthSend': z.object({ id: z.string().trim().min(1).max(120), input: z.string().max(2000) }),
  'remoteConductor.cliAuthCancel': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.cliStatus': z.object({
    sshHost: z.string().trim().min(1).max(255),
    sshPort: z.number().int().min(1).max(65535).optional(),
    sshKeyPath: z.string().trim().max(1024).optional(),
  }),
  'remoteConductor.syncMcp': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.linkSharedMemory': z.object({ id: z.string().trim().min(1).max(120) }),
  'remoteConductor.delegateProject': z.object({
    hostId: z.string().trim().min(1).max(120),
    workspaceId: z.string().trim().min(1).max(200),
    objective: z.string().trim().max(10_000).optional(),
    threadId: z.string().trim().min(1).max(200).optional(),
    agentId: z.string().trim().max(200).optional(),
    plan: z.boolean().optional(),
  }),
  'remoteConductor.pullProject': z.object({
    hostId: z.string().trim().min(1).max(120),
    workspaceId: z.string().trim().min(1).max(200),
  }),
  'remoteConductor.delegateAgent': z.object({
    hostId: z.string().trim().min(1).max(120),
    sandboxAgentId: z.string().trim().min(1).max(200),
    objective: z.string().trim().max(10_000).optional(),
  }),
  'remoteConductor.delegateChat': z.object({
    hostId: z.string().trim().min(1).max(120),
    message: z.string().trim().max(10_000).optional(),
    threadId: z.string().trim().min(1).max(200).optional(),
    spaceId: z.string().trim().min(1).max(200).optional(),
    agentId: z.string().trim().max(200).optional(),
  }),
  'remoteConductor.getDelegations': z.void(),
  'remoteConductor.setDelegation': z.object({
    /** Entity key: `project:<id>`, `agent:<id>`, `space:<id>`, `chat:<id>`, `workflow:<id>`, `flow:<id>`. */
    key: z.string().trim().min(3).max(240),
    /** Cloud host profile ID, or null to run locally. */
    hostId: z.string().trim().min(1).max(120).nullable(),
  }),
  'remoteConductor.sandboxStatus': z.void(),
  'remoteConductor.sandboxStop': z.object({
    hostId: z.string().trim().min(1).max(120),
    agentId: z.string().trim().min(1).max(200),
  }),
  'remoteConductor.sandboxClearBrowser': z.object({
    hostId: z.string().trim().min(1).max(120),
    agentId: z.string().trim().min(1).max(200),
  }),
  'remoteConductor.sandboxWatch': z.object({
    hostId: z.string().trim().min(1).max(120),
    agentId: z.string().trim().min(1).max(200),
    label: z.string().trim().max(120).optional(),
  }),
  'remoteConductor.credsStatus': z.object({
    id: z.string().trim().min(1).max(120),
  }),
  'remoteConductor.credsSetSlack': z.object({
    id: z.string().trim().min(1).max(120),
    useLocal: z.boolean().optional(),
    botToken: z.string().trim().max(200).optional(),
    channelId: z.string().trim().max(40).optional(),
    sendOnly: z.boolean().optional(),
  }),
  'remoteConductor.credsClearSlack': z.object({
    id: z.string().trim().min(1).max(120),
  }),
  'remoteConductor.credsSetMail': z.object({
    id: z.string().trim().min(1).max(120),
    apiKey: z.string().trim().min(8).max(200),
    owner: z.string().trim().min(3).max(200),
  }),
  'remoteConductor.credsClearMail': z.object({
    id: z.string().trim().min(1).max(120),
  }),
} as const;

export interface RemoteHostCredentialsStatus {
  slack: {
    configured: boolean;
    channelId?: string;
    team?: string;
    sendOnly?: boolean;
    listening?: boolean;
  };
  mail: {
    configured: boolean;
    inbox?: string;
    owner?: string;
  };
  localSlackAvailable: boolean;
}

export interface CloudHostSandboxStatus {
  hostId: string;
  hostName: string;
  status: SandboxStatus | null;
  error?: string;
}

export interface RemoteConductorBridge {
  status(): Promise<RemoteConductorState>;
  connect(input: { name?: string; url: string; token?: string; sshHost?: string; sshPort?: number; sshKeyPath?: string }): Promise<RemoteConductorState>;
  connectSaved(id: string): Promise<RemoteConductorState>;
  disconnect(): Promise<RemoteConductorState>;
  remove(id: string): Promise<RemoteConductorState>;
  update(input: {
    id: string;
    name?: string;
    url?: string;
    token?: string;
    sshHost?: string | null;
    sshPort?: number | null;
    sshKeyPath?: string | null;
  }): Promise<RemoteConductorState>;
  provisionStart(input: RemoteProvisionInput): Promise<RemoteProvisionStatus>;
  provisionStatus(id: string): Promise<RemoteProvisionStatus>;
  provisionCancel(id: string): Promise<RemoteProvisionStatus>;
  cliAuthStart(input: { sshHost: string; sshPort?: number; sshKeyPath?: string; cli: RemoteCliId }): Promise<RemoteCliAuthStatus>;
  cliAuthStatus(id: string): Promise<RemoteCliAuthStatus>;
  cliAuthSend(id: string, input: string): Promise<RemoteCliAuthStatus>;
  cliAuthCancel(id: string): Promise<RemoteCliAuthStatus>;
  cliStatus(input: { sshHost: string; sshPort?: number; sshKeyPath?: string }): Promise<RemoteCliStatusEntry[]>;
  syncMcp(id: string): Promise<RemoteMcpSyncResult>;
  linkSharedMemory(id: string): Promise<{ ok: boolean; url: string; detail?: string }>;
  delegateProject(input: { hostId: string; workspaceId: string; objective?: string; threadId?: string; agentId?: string; plan?: boolean }): Promise<RemoteDelegationResult>;
  pullProject(input: { hostId: string; workspaceId: string }): Promise<{ ok: true; localPath: string }>;
  delegateAgent(input: { hostId: string; sandboxAgentId: string; objective?: string }): Promise<RemoteDelegationResult>;
  delegateChat(input: { hostId: string; message?: string; threadId?: string; spaceId?: string; agentId?: string }): Promise<RemoteDelegationResult>;
  getDelegations(): Promise<Record<string, string>>;
  setDelegation(key: string, hostId: string | null): Promise<Record<string, string>>;
  sandboxStatus(): Promise<CloudHostSandboxStatus[]>;
  sandboxStop(hostId: string, agentId: string): Promise<void>;
  sandboxClearBrowser(hostId: string, agentId: string): Promise<void>;
  sandboxWatch(hostId: string, agentId: string, label?: string): Promise<void>;
  credsStatus(id: string): Promise<RemoteHostCredentialsStatus>;
  credsSetSlack(input: { id: string; useLocal?: boolean; botToken?: string; channelId?: string; sendOnly?: boolean }): Promise<RemoteHostCredentialsStatus>;
  credsClearSlack(id: string): Promise<RemoteHostCredentialsStatus>;
  credsSetMail(input: { id: string; apiKey: string; owner: string }): Promise<RemoteHostCredentialsStatus>;
  credsClearMail(id: string): Promise<RemoteHostCredentialsStatus>;
}
