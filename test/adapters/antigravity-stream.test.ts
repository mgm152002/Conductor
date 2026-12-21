import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { AntigravityAdapter, agyToolKind, agyToolLabel, classifyAgyTool } from '@main/adapters/antigravity-adapter';
import type { AdapterStreamEvent } from '@shared/adapter';

function fakeChild(): { child: ChildProcessWithoutNullStreams; stdout: PassThrough; stderr: PassThrough; close: (code?: number) => void } {
  const ee = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  Object.assign(ee, { stdin, stdout, stderr, pid: 999_999, kill: () => true });
  return {
    child: ee,
    stdout,
    stderr,
    close: (code = 0) => {
      stdout.end();
      stderr.end();
      ee.emit('close', code, null);
    },
  };
}

describe('AntigravityAdapter stream deduplication, stderr background tasks, and update_steps', () => {
  it('does not repeat prose between tool calls and turns background-wait stderr into a clean activity row', async () => {
    const fake = fakeChild();
    const adapter = new AntigravityAdapter(
      { id: 'antigravity', name: 'Antigravity', command: 'agy', capabilities: [] },
      async () => 'accept',
      {
        pathEntries: ['/usr/bin'],
        isExecutable: () => true,
        isPidAlive: () => false,
        spawn: () => fake.child,
      },
    );

    const handle = await adapter.start({
      objective: 'Release v0.16.27',
      rootPath: '/tmp/repo',
      mode: 'trusted_automation',
    });

    const collected: AdapterStreamEvent[] = [];
    const draining = (async () => {
      for await (const ev of adapter.stream(handle)) collected.push(ev);
    })();

    const send = (obj: Record<string, unknown>): void => {
      fake.stdout.write(`${JSON.stringify(obj)}\n`);
    };

    const cid = 'conv-1';
    send({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, step_type: 'agent_response', text_delta: 'Running the full lint, typecheck, and test suite.' } });
    send({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { args: { CommandLine: 'npm run lint' } } } });
    send({ event: 'step_update', step_update: { conversation_id: cid, step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { response: '0 errors' } } });
    send({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { args: { CommandLine: 'npm test' } } } });
    fake.stderr.write('root agent idle; waiting for 1 background task(s) to finish\n');
    send({ event: 'step_update', step_update: { conversation_id: cid, step_index: 3, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { response: 'all passed' } } });
    send({ event: 'step_update', step_update: { conversation_id: cid, step_index: 4, step_type: 'agent_response', text_delta: 'Pushed the fixes.' } });
    send({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Running the full lint, typecheck, and test suite.\nPushed the fixes.' } });
    fake.close(0);

    await draining;
    const res = await adapter.await(handle);
    expect(res.status).toBe('succeeded');

    // No raw stderr diagnostics for the background-task idle notice.
    expect(collected.filter((e) => e.kind === 'stderr')).toHaveLength(0);

    // Reply snapshots must appear once per prose segment (never re-emitted on tool start/done).
    const replyLogs = collected
      .filter((e) => e.kind === 'log' && typeof e.data === 'object' && e.data !== null && (e.data as Record<string, unknown>)['kind'] === 'reply')
      .map((e) => e.data as Record<string, unknown>);
    expect(replyLogs.map((r) => r['message'])).toEqual([
      'Running the full lint, typecheck, and test suite.',
      'Pushed the fixes.',
    ]);
    expect(replyLogs.map((r) => r['key'])).toEqual(['agy:reply:0', 'agy:reply:1']);

    // Background wait was translated into running -> completed log entries.
    const bgLogs = collected
      .filter((e) => e.kind === 'log' && typeof e.data === 'object' && e.data !== null && (e.data as Record<string, unknown>)['key'] === 'agy:bg-wait')
      .map((e) => e.data as Record<string, unknown>);
    expect(bgLogs).toHaveLength(2);
    expect(bgLogs[0]).toMatchObject({ message: 'Waiting for 1 background task to finish', status: 'running' });
    expect(bgLogs[1]).toMatchObject({ message: 'Background task finished', status: 'completed' });
  });

  it('allows update_steps as a read tool and emits structured agent tasks', async () => {
    expect(classifyAgyTool('update_steps', { steps: [{ title: 'Run tests', status: 'in_progress' }] }, '/tmp/repo', true)).toEqual({ allow: true });
    expect(agyToolKind('update_steps')).toBe('plan');
    expect(agyToolLabel('update_steps', { args: { steps: [{ title: 'One', status: 'done' }, { title: 'Two', status: 'in_progress' }] } })).toBe('Tasks · 1/2 done');
    expect(agyToolLabel('run_command', { args: { toolSummary: 'Unit test execution' } })).toBe('Run Unit test execution');

    const fake = fakeChild();
    const adapter = new AntigravityAdapter(
      { id: 'antigravity', name: 'Antigravity', command: 'agy', capabilities: [] },
      async () => 'accept',
      { pathEntries: ['/usr/bin'], isExecutable: () => true, isPidAlive: () => false, spawn: () => fake.child },
    );
    const handle = await adapter.start({ objective: 'Check tasks', rootPath: '/tmp/repo', mode: 'trusted_automation' });
    const collected: AdapterStreamEvent[] = [];
    const draining = (async () => { for await (const ev of adapter.stream(handle)) collected.push(ev); })();

    const send = (obj: Record<string, unknown>): void => { fake.stdout.write(`${JSON.stringify(obj)}\n`); };
    send({
      event: 'step_update',
      step_update: {
        conversation_id: 'c2',
        step_index: 1,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'update_steps',
        tool_info: {
          args: {
            steps: [
              { title: 'Inspect adapter', status: 'done' },
              { title: 'Render task list', status: 'in_progress' },
              { title: 'Run tests', status: 'pending' },
            ],
          },
        },
      },
    });
    send({ event: 'result', result: { conversation_id: 'c2', status: 'SUCCESS', response: 'Done.' } });
    fake.close(0);
    await draining;
    await adapter.await(handle);

    const planLog = collected
      .filter((e) => e.kind === 'log' && typeof e.data === 'object' && e.data !== null && (e.data as Record<string, unknown>)['kind'] === 'plan')
      .map((e) => e.data as Record<string, unknown>)[0];
    expect(planLog).toBeDefined();
    expect(planLog?.['key']).toBe('agy:tasks');
    expect(planLog?.['tasks']).toEqual([
      { title: 'Inspect adapter', status: 'completed' },
      { title: 'Render task list', status: 'in_progress' },
      { title: 'Run tests', status: 'pending' },
    ]);
  });
});
