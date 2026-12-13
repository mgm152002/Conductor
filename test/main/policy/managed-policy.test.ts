import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManagedPolicy, MANAGED_POLICY_PATH, policyCandidates } from '@main/policy/managed-policy';
import { Registry } from '@main/registry/registry';
import { SqliteStore } from '@main/db/store';
import { AuditLog } from '@main/domain/audit-log';
import { PermissionService } from '@main/domain/permission-service';
import { SettingsService } from '@main/domain/settings-service';
import { WorkspaceService } from '@main/domain/workspace-service';
import { RunResolver } from '@main/agents/run-resolver';
import { UpdateService } from '@main/domain/update-service';
import { providerBlockReason, profileAllowed } from '@shared/policy';
import type { AgentAdapter, AdapterRecord } from '@shared/adapter';

const policy = (content: unknown): ManagedPolicy => ManagedPolicy.parse(JSON.stringify(content), '/tmp/policy.json');

function fakeAdapter(id: string): AgentAdapter & { started: number } {
  const record: AdapterRecord = { id, class: 'local_cli_agent', name: id, version: '1', available: true, config: {}, capabilities: [{
    id: `objective.fulfill.${id}`, title: 't', inputSchema: {}, outputSchema: {}, streaming: true, cancellable: true, resumable: false, requiredPermissions: [],
  }] };
  const adapter = {
    record, started: 0,
    probeLiveness: async () => false,
    start: async () => { adapter.started += 1; return { sessionId: 's', adapterId: id } as never; },
    stream: async function* () { /* none */ },
    await: async () => ({ status: 'succeeded' as const }),
    cancel: async () => undefined,
  };
  return adapter as unknown as AgentAdapter & { started: number };
}

describe('policy parsing', () => {
  it('accepts a complete policy', () => {
    const p = policy({ lockedSettings: { 'execution.autoApprove': false }, allowedProviders: ['codex', 'claude-code'], blockedProviders: ['kiro'],
      maxPermissionProfile: 'assisted_execution', disableCustomAgents: true, disableAutoUpdate: true });
    expect(p.error).toBeUndefined();
    expect(p.view()).toMatchObject({ active: true, lockedSettings: { 'execution.autoApprove': false }, allowedProviders: ['codex', 'claude-code'],
      blockedProviders: ['kiro'], maxPermissionProfile: 'assisted_execution', disableCustomAgents: true, disableAutoUpdate: true });
  });

  it.each([
    ['not JSON', '{nope'],
    ['an unknown field', JSON.stringify({ allowProviders: ['codex'] })],
    ['a bad permission profile', JSON.stringify({ maxPermissionProfile: 'root' })],
    ['a bad adapter id', JSON.stringify({ blockedProviders: ['rm -rf'] })],
    ['a non-object', JSON.stringify(['codex'])],
  ])('fails closed on %s', (_label, text) => {
    const p = ManagedPolicy.parse(text, '/tmp/policy.json');
    expect(p.error).toMatch(/policy/);
    expect(p.providerBlocked('codex')).toMatch(/invalid/);
    expect(p.providerBlocked('claude-code:abcd1234')).toMatch(/invalid/);
    expect(p.maxPermissionProfile).toBe('read_only');
    expect(p.capProfile('trusted_automation')).toBe('read_only');
    expect(p.customAgentsDisabled).toBe(true);
    // Locked settings come only from a valid file.
    expect(p.locked('execution.autoApprove')).toBeUndefined();
    expect(p.view()).toMatchObject({ active: true, allowedProviders: [], maxPermissionProfile: 'read_only' });
  });

  it('means no restrictions when no file exists', () => {
    const p = ManagedPolicy.load(['/definitely/missing/policy.json']);
    expect(p.active).toBe(false);
    expect(p.providerBlocked('codex')).toBeUndefined();
    expect(p.capProfile('trusted_automation')).toBe('trusted_automation');
    expect(p.view()).toEqual({ active: false, lockedSettings: {}, blockedProviders: [], disableCustomAgents: false, disableAutoUpdate: false });
  });

  it('reads the system file before the per-user override, unless the test variable is set', () => {
    expect(policyCandidates('/u', {}, true, 'darwin')).toEqual([MANAGED_POLICY_PATH, '/u/policy.json']);
    expect(policyCandidates('/u', { CONDUCTOR_POLICY_PATH: '/t/p.json' }, true, 'darwin')).toEqual(['/t/p.json']);
    expect(policyCandidates('/u', { CONDUCTOR_POLICY_PATH: '/t/p.json' }, false, 'darwin')).toEqual([MANAGED_POLICY_PATH, '/u/policy.json']);
    expect(policyCandidates('/u', {}, true, 'linux')).toEqual(['/u/policy.json']);
  });

  it('loads the first existing candidate from disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'conductor-policy-'));
    try {
      writeFileSync(join(dir, 'policy.json'), JSON.stringify({ blockedProviders: ['codex'] }));
      const p = ManagedPolicy.load(policyCandidates(dir, { CONDUCTOR_POLICY_PATH: join(dir, 'policy.json') }));
      expect(p.source).toBe(join(dir, 'policy.json'));
      expect(p.providerBlocked('codex')).toMatch(/blocked/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('provider restrictions', () => {
  it('matches account adapters by their base id and blocks custom agents', () => {
    const p = policy({ allowedProviders: ['claude-code'], blockedProviders: ['claude-code:abcd1234'], disableCustomAgents: true });
    expect(p.providerBlocked('claude-code')).toBeUndefined();
    expect(p.providerBlocked('claude-code:ffff0000')).toBeUndefined();
    expect(p.providerBlocked('claude-code:abcd1234')).toMatch(/blocked/);
    expect(p.providerBlocked('codex')).toMatch(/not allowed/);
    expect(p.providerBlocked('acp-' + '0'.repeat(36))).toMatch(/Custom agents/);
    // The renderer shares the same rule.
    expect(providerBlockReason(p.view(), 'codex')).toBe(p.providerBlocked('codex'));
  });

  it('keeps blocked adapters cataloged but unavailable and refuses to start them', async () => {
    const registry = new Registry();
    const p = policy({ blockedProviders: ['codex'] });
    registry.setPolicy((id) => p.providerBlocked(id));
    const codex = fakeAdapter('codex');
    registry.register(codex);
    registry.register(fakeAdapter('claude-code'));
    expect(registry.has('codex')).toBe(true);
    expect(registry.listAdapters().map((a) => [a.id, a.available])).toEqual([['codex', false], ['claude-code', true]]);
    expect(registry.adaptersSupporting('objective.fulfill.codex')[0]!.available).toBe(false);
    expect(registry.resolve('codex').record.name).toBe('codex');
    await expect(registry.resolve('codex').start({})).rejects.toThrow(/blocked by your organization/);
    expect(codex.started).toBe(0);
    await registry.resolve('claude-code').start({});
  });
});

describe('permission ceiling and locked settings', () => {
  let dir: string;
  let store: SqliteStore;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'conductor-policy-db-'));
    store = new SqliteStore(join(dir, 'app.db'));
    await store.migrate();
  });
  afterEach(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });

  it('caps the global profile and per-thread modes', () => {
    const p = policy({ maxPermissionProfile: 'assisted_execution' });
    const permissions = new PermissionService(store, new AuditLog(store));
    permissions.setPolicyCeiling({ cap: (x) => p.capProfile(x), assert: (x) => p.assertProfileAllowed(x) });
    const orchestrator = { type: 'agent' as const, id: 'orchestrator' };
    permissions.grant({ subject: orchestrator, profile: 'trusted_automation' });
    const global = permissions.grantsFor(orchestrator)[0]!.profile;
    expect(global).toBe('assisted_execution');
    // A consequential write now needs approval, as under assisted execution.
    expect(permissions.allows(orchestrator, { kind: 'filesystem_write' })).toBe(false);
    expect(permissions.requiresApproval(orchestrator, { kind: 'filesystem_write' })).toBe(true);
    expect(() => permissions.assertProfileAllowed('trusted_automation')).toThrow(/Managed by your organization/);
    expect(() => permissions.assertProfileAllowed('read_only')).not.toThrow();
    expect(profileAllowed('trusted_automation', 'assisted_execution')).toBe(false);

    // A thread that chose trusted automation in the composer is held to the ceiling.
    const workspace = new WorkspaceService(store).create({ name: 'W', rootPath: dir });
    const taskId = 'task-1';
    store.db.prepare(`INSERT INTO tasks (id, workspace_id, objective, state, created_at, updated_at, run_options)
      VALUES (?, ?, 'o', 'CREATED', datetime('now'), datetime('now'), ?)`).run(taskId, workspace.id, JSON.stringify({ permissionMode: 'trusted_automation' }));
    const resolver = new RunResolver(store, undefined, undefined);
    expect(resolver.permissionMode({ id: taskId }, global)).toBe('assisted_execution');
  });

  it('forces locked settings and rejects writes to them', () => {
    const p = policy({ lockedSettings: { 'execution.autoApprove': false } });
    const settings = new SettingsService(store, new WorkspaceService(store));
    settings.set({ key: 'execution.autoApprove', value: true, scope: 'global' });
    settings.setPolicy((key) => p.locked(key));
    expect(settings.resolve('execution.autoApprove')).toBe(false);
    expect(() => settings.set({ key: 'execution.autoApprove', value: true, scope: 'global' })).toThrow(/Managed by your organization/);
    settings.set({ key: 'execution.limitAutoResume', value: false, scope: 'global' });
    expect(settings.resolve('execution.limitAutoResume')).toBe(false);
  });

  it('turns off in-app updates', async () => {
    const p = policy({ disableAutoUpdate: true });
    const updates = new UpdateService({ currentVersion: '1.0.0', isPackaged: true, execPath: '/Applications/Conductor.app/Contents/MacOS/Conductor', arch: 'arm64', platform: 'darwin', pid: 1, quit: () => undefined,
      managedBlockReason: () => (p.autoUpdateDisabled ? 'Updates are managed by your organization.' : undefined) });
    await expect(updates.install()).rejects.toThrow(/managed by your organization/);
  });
});
