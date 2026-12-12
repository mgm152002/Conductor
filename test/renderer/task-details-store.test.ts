import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task, TaskEvent } from '../../src/shared/domain';
import type { TaskDetails } from '../../src/shared/task-view';
import { useTaskStore } from '../../src/renderer/stores/task-store';
import { useTaskDetailsStore } from '../../src/renderer/stores/task-details-store';

const at = '2026-10-25T03:00:00.000Z';

function makeTask(id: string): Task {
  return {
    id,
    state: 'RUNNING',
    workspaceId: 'ws-1',
    objective: 'Build feature',
    acceptanceCriteria: [],
    contextRefs: [],
    createdAt: at,
    updatedAt: at,
  };
}

function makeDetails(id: string, events: TaskEvent[] = []): TaskDetails {
  return {
    task: makeTask(id),
    steps: [],
    events,
    artifacts: [],
    attachments: [],
    approvals: [],
    verification: null,
    plan: null,
    usage: { total: { key: 'total', label: 'Total', inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, sessions: 0 }, byStep: {} },
  };
}

describe('useTaskDetailsStore', () => {
  const detailsMock = vi.fn<(id: string) => Promise<TaskDetails>>();

  beforeEach(() => {
    detailsMock.mockReset();
    vi.stubGlobal('window', { conductor: { task: { details: detailsMock } } });
    useTaskStore.getState().clear();
    useTaskDetailsStore.getState().clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('deduplicates concurrent fetches for the same task into a single IPC call', async () => {
    let resolveFetch!: (d: TaskDetails) => void;
    detailsMock.mockReturnValueOnce(new Promise<TaskDetails>((resolve) => { resolveFetch = resolve; }));

    useTaskDetailsStore.getState().fetch('t1', 'k1');
    useTaskDetailsStore.getState().fetch('t1', 'k1');
    expect(detailsMock).toHaveBeenCalledTimes(1);

    // Resolve first call; a trailing fetch runs once because a second call arrived while in flight.
    detailsMock.mockResolvedValueOnce(makeDetails('t1'));
    resolveFetch(makeDetails('t1'));
    await vi.waitFor(() => {
      expect(useTaskDetailsStore.getState().entries['t1']?.loading).toBe(false);
    });
    expect(useTaskDetailsStore.getState().entries['t1']?.details?.task.id).toBe('t1');

    // Subsequent fetch with the same fetchedKey hits the cache with zero IPC.
    const callsBefore = detailsMock.mock.calls.length;
    useTaskDetailsStore.getState().fetch('t1', 'k1');
    expect(detailsMock).toHaveBeenCalledTimes(callsBefore);
  });

  it('appends live stream events incrementally and deduplicates by event id', async () => {
    const initialEvent: TaskEvent = { id: 'e1', taskId: 't1', kind: 'stream', payload: { kind: 'stdout', data: 'first' }, createdAt: at };
    detailsMock.mockResolvedValueOnce(makeDetails('t1', [initialEvent]));

    useTaskDetailsStore.getState().fetch('t1', 'k1');
    await vi.waitFor(() => {
      expect(useTaskDetailsStore.getState().entries['t1']?.details?.events).toHaveLength(1);
    });

    const dup: TaskEvent = { ...initialEvent };
    const next: TaskEvent = { id: 'e2', taskId: 't1', kind: 'stream', payload: { kind: 'log', data: { kind: 'reply', message: 'streaming...' } }, createdAt: at };
    const appended = useTaskDetailsStore.getState().appendStreamEvents('t1', [dup, next]);
    expect(appended).toBe(true);
    expect(detailsMock).toHaveBeenCalledTimes(1);
    expect(useTaskDetailsStore.getState().entries['t1']?.details?.events.map((e) => e.id)).toEqual(['e1', 'e2']);
  });

  it('evicts cached details when the task is removed from useTaskStore', async () => {
    const task = makeTask('t1');
    useTaskStore.getState().upsert(task);
    detailsMock.mockResolvedValueOnce(makeDetails('t1'));
    useTaskDetailsStore.getState().fetch('t1', 'k1');
    await vi.waitFor(() => {
      expect(useTaskDetailsStore.getState().entries['t1']?.details).not.toBeNull();
    });

    useTaskStore.getState().remove('t1');
    expect(useTaskDetailsStore.getState().entries['t1']).toBeUndefined();
  });
});
