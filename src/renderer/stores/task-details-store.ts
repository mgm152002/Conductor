import { create } from 'zustand';
import type { TaskEvent } from '@shared/domain';
import type { TaskDetails } from '@shared/task-view';
import { useTaskStore } from './task-store';

// Shared cache & single-flight fetcher for `task.details(id)`.
// Multiple UI surfaces (Thread, Turn, DetailsPanel, useAgentActivity) observe
// the same running task; sharing one cached entry + one in-flight RPC prevents
// duplicate SQLite queries and lets live `task.stream` events append directly
// into memory without re-fetching 500–3,000 events over IPC on every chunk.

export interface TaskDetailsEntry {
  details: TaskDetails | null;
  loading: boolean;
  error: string | null;
  /** The signature (`updatedAt:state:revision`) of the last completed fetch. */
  fetchedKey?: string;
}

interface TaskDetailsState {
  entries: Record<string, TaskDetailsEntry>;
  /** Fetch (or deduplicate an in-flight fetch of) task details from main. */
  fetch: (id: string, key?: string, force?: boolean) => void;
  /** Append live streamed TaskEvents directly into a cached task's timeline. */
  appendStreamEvents: (taskId: string, incoming: readonly TaskEvent[]) => boolean;
  /** Drop cached details for deleted tasks. */
  evict: (ids: readonly string[]) => void;
  /** Clear all cached details. */
  clear: () => void;
}

const MAX_CACHED_TASKS = 80;
const inFlight = new Map<string, Promise<void>>();
const pendingRefetch = new Map<string, string | undefined>();
const lastStreamAt = new Map<string, number>();
const seenEventIds = new Map<string, Set<string>>();

/** Timestamp of the most recent live stream event appended for `taskId`. */
export function lastTaskStreamAt(taskId: string): number {
  return lastStreamAt.get(taskId) ?? 0;
}

function trimCache(entries: Record<string, TaskDetailsEntry>, keepId?: string): Record<string, TaskDetailsEntry> {
  const keys = Object.keys(entries);
  if (keys.length <= MAX_CACHED_TASKS) return entries;
  const next = { ...entries };
  let excess = keys.length - MAX_CACHED_TASKS;
  for (const key of keys) {
    if (excess <= 0) break;
    if (key === keepId || inFlight.has(key)) continue;
    delete next[key];
    seenEventIds.delete(key);
    lastStreamAt.delete(key);
    excess -= 1;
  }
  return next;
}

export const useTaskDetailsStore = create<TaskDetailsState>((set, get) => ({
  entries: {},

  fetch: (id, key, force = false): void => {
    const existing = get().entries[id];
    if (!force && key !== undefined && existing?.details !== null && existing?.fetchedKey === key && !inFlight.has(id)) {
      return;
    }
    if (inFlight.has(id)) {
      // Coalesce concurrent requests into at most one trailing refresh.
      pendingRefetch.set(id, key);
      return;
    }

    set((state) => {
      const current = state.entries[id];
      if (current?.loading === true && current.error === null) return state;
      return {
        entries: {
          ...state.entries,
          [id]: { details: current?.details ?? null, loading: true, error: null, ...(current?.fetchedKey !== undefined ? { fetchedKey: current.fetchedKey } : {}) },
        },
      };
    });

    const run = window.conductor.task.details(id)
      .then((details) => {
        set((state) => {
          const nextEntries = trimCache({
            ...state.entries,
            [id]: {
              details,
              loading: false,
              error: null,
              ...(key !== undefined ? { fetchedKey: key } : {}),
            },
          }, id);
          return { entries: nextEntries };
        });
        useTaskStore.getState().setTasks([details.task]);
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'Could not load task details';
        set((state) => {
          const current = state.entries[id];
          return {
            entries: {
              ...state.entries,
              [id]: {
                details: current?.details ?? null,
                loading: false,
                error: message,
                ...(current?.fetchedKey !== undefined ? { fetchedKey: current.fetchedKey } : {}),
              },
            },
          };
        });
      })
      .finally(() => {
        inFlight.delete(id);
        if (pendingRefetch.has(id)) {
          const nextKey = pendingRefetch.get(id);
          pendingRefetch.delete(id);
          get().fetch(id, nextKey, true);
        }
      });

    inFlight.set(id, run);
  },

  appendStreamEvents: (taskId, incoming): boolean => {
    if (incoming.length === 0) return false;
    const entry = get().entries[taskId];
    if (entry === undefined || entry.details === null) return false;
    lastStreamAt.set(taskId, Date.now());
    const current = entry.details;
    // Maintain a persistent per-task seen-ID set instead of scanning all
    // 500–3,000 events on every 40 ms stream flush.
    let seen = seenEventIds.get(taskId);
    if (seen === undefined || seen.size < current.events.length) {
      seen = new Set(current.events.map((e) => e.id));
      seenEventIds.set(taskId, seen);
    }
    const additions: TaskEvent[] = [];
    for (const e of incoming) {
      if (!seen.has(e.id)) {
        seen.add(e.id);
        additions.push(e);
      }
    }
    if (additions.length === 0) return true;
    const limit = current.steps.length > 1 ? 3000 : 500;
    const merged = current.events.length + additions.length > limit
      ? [...current.events, ...additions].slice(-limit)
      : [...current.events, ...additions];
    set((state) => {
      const latest = state.entries[taskId];
      if (latest === undefined || latest.details === null) return state;
      return {
        entries: {
          ...state.entries,
          [taskId]: {
            ...latest,
            details: { ...latest.details, events: merged },
          },
        },
      };
    });
    return true;
  },

  evict: (ids): void => {
    if (ids.length === 0) return;
    for (const id of ids) {
      pendingRefetch.delete(id);
      lastStreamAt.delete(id);
      seenEventIds.delete(id);
    }
    set((state) => {
      let changed = false;
      const next = { ...state.entries };
      for (const id of ids) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? { entries: next } : state;
    });
  },

  clear: (): void => {
    inFlight.clear();
    pendingRefetch.clear();
    lastStreamAt.clear();
    seenEventIds.clear();
    set({ entries: {} });
  },
}));

// Keep the details cache in sync when tasks are removed or cleared in useTaskStore.
useTaskStore.subscribe((next, prev) => {
  if (next.tasks === prev.tasks) return;
  if (Object.keys(next.tasks).length === 0 && Object.keys(prev.tasks).length > 0) {
    useTaskDetailsStore.getState().clear();
    return;
  }
  const removed: string[] = [];
  for (const id of Object.keys(prev.tasks)) {
    if (!(id in next.tasks)) removed.push(id);
  }
  if (removed.length > 0) useTaskDetailsStore.getState().evict(removed);
});
