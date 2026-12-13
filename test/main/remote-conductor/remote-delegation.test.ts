import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SqliteStore } from '@main/db/store';
import { DiskManagedStorage } from '@main/storage/managed-storage';
import { AttachmentService } from '@main/attachments/attachment-service';
import { ChatService } from '@main/domain/chat-service';
import { WorkspaceService } from '@main/domain/workspace-service';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import { RemoteDelegationService } from '@main/remote-conductor/remote-delegation';
import { AuditLog } from '@main/domain/audit-log';
import { Orchestrator } from '@main/orchestrator/orchestrator';
import { TaskCanceller } from '@main/orchestrator/cancellation';
import { IpcRouter } from '@main/ipc/router';
import { registerAttachmentHandlers } from '@main/ipc/register-attachments';
import { decodeRpcValue, encodeRpcValue } from '@shared/rpc-codec';
import { Registry } from '@main/registry/registry';

const roots: string[] = [];
const stores: SqliteStore[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'conductor-remote-delegation-'));
  roots.push(root);
  const store = new SqliteStore(join(root, 'conductor.db'));
  stores.push(store);
  await store.migrate();
  const storage = new DiskManagedStorage(join(root, 'blobs'));
  const attachments = new AttachmentService(store, storage);
  const workspaces = new WorkspaceService(store);
  const audit = new AuditLog(store);
  const registry = new Registry();
  const stateMachine = new TaskStateMachine(store, audit);
  const canceller = new TaskCanceller(store, stateMachine, registry, audit);
  const orchestrator = new Orchestrator(store, stateMachine, workspaces, canceller, audit, { registry });
  const chat = new ChatService(
    store,
    registry,
    join(root, 'chat-sandbox'),
    () => undefined,
    { attachments },
  );

  const calls: Array<{ hostId: string; channel: string; payload: unknown }> = [];
  const remoteStore = new SqliteStore(':memory:');
  stores.push(remoteStore);
  await remoteStore.migrate();
  const remote = new AttachmentService(remoteStore, new DiskManagedStorage(join(root, 'remote')));
  const router = new IpcRouter();
  registerAttachmentHandlers(router, remote, { headless: true });
  const uploaded: string[] = [];
  const callHost = vi.fn(async (hostId: string, channel: string, payload?: unknown) => {
    calls.push({ hostId, channel, payload });
    if (channel.startsWith('attachment.')) {
      const result = await router.invoke(channel, decodeRpcValue(encodeRpcValue(payload)));
      if (!result.ok) throw new Error(result.error.message);
      if (channel === 'attachment.ingestBytes') {
        const file = (result.value as Awaited<ReturnType<AttachmentService['ingestBytes']>>).attachments[0];
        if (file) uploaded.push(file.id);
      }
      return result.value;
    }
    if (channel === 'chat.send') {
      return {
        thread: { id: 'remote-thread-1', title: 'Remote', agentId: 'claude', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), spaceId: null },
        messages: [],
      };
    }
    if (channel === 'chat.get') {
      return {
        thread: { id: 'remote-thread-1', title: 'Remote', agentId: 'claude', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), spaceId: null },
        messages: [{ id: 'rm-1', threadId: 'remote-thread-1', role: 'assistant', content: 'Explained!', status: 'complete', createdAt: new Date().toISOString(), attachments: [] }],
      };
    }
    if (channel === 'workspace.list') return [{ id: 'remote-ws-1', name: 'Demo', rootPath: '~/conductor-delegated/projects/ws' }];
    if (channel === 'memory.list') return [];
    if (channel === 'agents.sandbox.list') return [{ id: 'remote-agent-1', name: 'Helper' }];
    if (channel === 'agents.sandbox.update') return { id: 'remote-agent-1', name: 'Helper' };
    if (channel === 'task.create') return { id: 'remote-task-1' };
    if (channel === 'task.details') {
      return {
        task: { id: 'remote-task-1', state: 'COMPLETED' },
        steps: [],
        events: [],
        artifacts: [],
      };
    }
    return undefined;
  });

  const remoteConductor = {
    getCredentials: () => ({ id: 'host-1', name: 'GCP1', url: 'https://gcp1.example', token: 'tok' }),
    status: () => ({ active: null, profiles: [{ id: 'host-1', name: 'GCP1', url: 'https://gcp1.example', createdAt: new Date().toISOString() }] }),
    callHost,
  };

  const sandboxAgents = {
    get: (id: string) => (id === 'sa-1' ? {
      id: 'sa-1',
      name: 'Helper',
      description: 'Test agent',
      instructions: '',
      clis: ['claude'],
      tools: [],
      approval: 'auto',
      color: '#000',
      icon: '',
    } : undefined),
  };

  const service = new RemoteDelegationService({
    dataDir: root,
    store,
    workspaces,
    sandboxAgents: sandboxAgents as never,
    flows: {} as never,
    workflows: {} as never,
    orchestrator,
    stateMachine,
    chat,
    chatEvents: { emit: vi.fn() } as never,
    taskEvents: { emit: vi.fn() } as never,
    mem0: {} as never,
    memory: { list: () => [] } as never,
    attachments,
    storage,
    remoteConductor: remoteConductor as never,
  });

  vi.useFakeTimers();
  return { root, remote, uploaded, attachments, workspaces, chat, service, calls };
}

describe('RemoteDelegationService attachment forwarding', () => {
  it('stops a rejected batch and discards earlier uploads without losing local files', async () => {
    const { attachments, service, calls, uploaded, remote, chat } = await setup();
    const ids = [];
    for (const name of ['a.txt', 'b.txt']) {
      const result = await attachments.ingestBytes({ name, mimeType: 'text/plain', bytes: Buffer.from(name) });
      ids.push(result.attachments[0]!.id);
    }
    const ingest = remote.ingestBytes.bind(remote);
    vi.spyOn(remote, 'ingestBytes').mockImplementation(async (input) => input.name === 'a.txt'
      ? ingest(input)
      : { attachments: [], rejected: [{ fileName: input.name, code: 'unsupported', message: 'Unsupported file' }] });
    const conv = service.runDelegatedChat('host-1', { content: 'Read both', attachments: ids });
    await vi.advanceTimersByTimeAsync(0);
    const messages = chat.get(conv.thread.id).messages;
    expect(messages[0]?.attachments.map(a => a.id)).toEqual(ids);
    expect(messages.at(-1)?.error).toContain('b.txt');
    expect(calls.some(c => c.channel === 'chat.send')).toBe(false);
    expect(uploaded).toHaveLength(1);
    expect(() => remote.read(uploaded[0]!)).toThrow('Attachment not found');
  });

  it('links attachments locally and uploads + forwards them on delegated chat.send', async () => {
    const { attachments, chat, service, calls, uploaded, remote } = await setup();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ingested = await attachments.ingestBytes({
      name: 'screenshot.png',
      mimeType: 'image/png',
      bytes: pngBytes,
    });
    const localId = ingested.attachments[0]!.id;

    const conv = service.runDelegatedChat('host-1', {
      content: 'can you explain this in a simple manner',
      attachments: [localId],
    });

    // Local user message immediately carries the attachment for the local UI.
    const userMsg = conv.messages.find((m) => m.role === 'user');
    expect(userMsg?.attachments.map((a) => a.id)).toEqual([localId]);
    expect(chat.get(conv.thread.id).messages.find((m) => m.role === 'user')?.attachments.map((a) => a.id)).toEqual([localId]);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(chat.get(conv.thread.id).messages.at(-1)?.content).toBe('Explained!');

    const uploadCall = calls.find((c) => c.channel === 'attachment.ingestBytes');
    expect(uploadCall).toBeDefined();
    expect(uploadCall?.payload).toEqual({
      name: 'screenshot.png',
      mimeType: 'image/png',
      bytes: pngBytes,
    });

    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]).not.toBe(localId);
    expect(remote.read(uploaded[0]!).bytes).toEqual(Buffer.from(pngBytes));
    const sendCall = calls.find((c) => c.channel === 'chat.send');
    expect(sendCall?.payload).toMatchObject({
      content: 'can you explain this in a simple manner',
      attachments: uploaded,
    });
  });

  it('sends new files in order to the same remote chat on a follow-up', async () => {
    const { attachments, service, calls, uploaded, remote } = await setup();
    const first = service.runDelegatedChat('host-1', { content: 'Start here' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(uploaded).toHaveLength(0);
    const ids = [];
    for (const name of ['second.txt', 'first.txt']) {
      const result = await attachments.ingestBytes({ name, mimeType: 'text/plain', bytes: Buffer.from(name) });
      ids.push(result.attachments[0]!.id);
    }
    service.runDelegatedChat('host-1', { threadId: first.thread.id, content: 'Compare', attachments: ids });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(uploaded.map(id => remote.read(id).ref.name)).toEqual(['second.txt', 'first.txt']);
    expect(calls.filter(c => c.channel === 'chat.send').at(1)).toMatchObject({
      hostId: 'host-1', payload: { threadId: 'remote-thread-1', content: 'Compare', attachments: uploaded },
    });
  });

  it('links PDF attachments locally and uploads them with allowDocuments on delegated project tasks', async () => {
    const { root, attachments, workspaces, service, calls, uploaded, remote } = await setup();
    const ws = workspaces.create({ name: 'Demo', rootPath: root });
    const pdfBytes = Buffer.from('%PDF-1.4\n%test\n');
    const ingested = await attachments.ingestBytes(
      { name: 'spec.pdf', mimeType: 'application/pdf', bytes: pdfBytes },
      { allowDocuments: true },
    );
    const localId = ingested.attachments[0]!.id;

    const localTask = await service.runDelegatedTask('host-1', {
      workspaceId: ws.id,
      objective: 'Summarize this PDF',
      attachmentIds: [localId],
    });

    expect(attachments.listTask(localTask.id).map((a) => a.id)).toEqual([localId]);

    await vi.waitFor(() => {
      expect(calls.some((c) => c.channel === 'task.create')).toBe(true);
    });

    const uploadCall = calls.find((c) => c.channel === 'attachment.ingestBytes');
    expect(uploadCall?.payload).toEqual({
      name: 'spec.pdf',
      mimeType: 'application/pdf',
      bytes: new Uint8Array(pdfBytes),
      allowDocuments: true,
    });

    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]).not.toBe(localId);
    expect(remote.read(uploaded[0]!).bytes).toEqual(Buffer.from(pdfBytes));
    const createCall = calls.find((c) => c.channel === 'task.create');
    expect(createCall?.payload).toMatchObject({
      workspaceId: 'remote-ws-1',
      objective: 'Summarize this PDF',
      attachmentIds: uploaded,
    });
  });

  it('uploads and forwards attachments on delegated sandbox agent tasks', async () => {
    const { root, attachments, workspaces, service, calls, uploaded, remote } = await setup();
    const ws = workspaces.create({ name: 'Demo', rootPath: root });
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ingested = await attachments.ingestBytes({
      name: 'diagram.png',
      mimeType: 'image/png',
      bytes: pngBytes,
    });
    const localId = ingested.attachments[0]!.id;

    const localTask = await service.runDelegatedTask('host-1', {
      workspaceId: ws.id,
      sandboxAgentId: 'sa-1',
      objective: 'Explain this diagram',
      attachmentIds: [localId],
    });

    expect(attachments.listTask(localTask.id).map((a) => a.id)).toEqual([localId]);

    await vi.waitFor(() => {
      expect(calls.some((c) => c.channel === 'task.create')).toBe(true);
    });

    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]).not.toBe(localId);
    expect(remote.read(uploaded[0]!).bytes).toEqual(Buffer.from(pngBytes));
    const createCall = calls.find((c) => c.channel === 'task.create');
    expect(createCall?.payload).toMatchObject({
      sandboxAgentId: 'remote-agent-1',
      objective: 'Explain this diagram',
      attachmentIds: uploaded,
    });
  });
});
