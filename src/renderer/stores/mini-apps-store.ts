import { create } from 'zustand';
import type {
  MiniAppAction,
  MiniAppChangedEvent,
  MiniAppDetail,
  MiniAppFile,
  MiniAppInteractResult,
  MiniAppScreenshotResult,
  MiniAppSummary,
  MiniAppTemplate,
} from '@shared/mini-apps';

export type {
  MiniAppAction,
  MiniAppChangedEvent,
  MiniAppDetail,
  MiniAppFile,
  MiniAppInteractResult,
  MiniAppScreenshotResult,
  MiniAppSummary,
  MiniAppTemplate,
};

export interface CreateMiniAppInput {
  name: string;
  description?: string;
  icon?: string;
  template?: MiniAppTemplate;
  workspaceId?: string | null;
  files?: readonly MiniAppFile[];
  data?: Record<string, unknown>;
}

export interface UpdateMiniAppFilesInput {
  id: string;
  files?: readonly MiniAppFile[];
  deletePaths?: readonly string[];
}

export interface UpdateMiniAppDataInput {
  id: string;
  mode: 'replace' | 'patch';
  data: Record<string, unknown>;
}

export type MiniAppsBridge = Window['conductor']['miniApps'];

/** Typed accessor for `window.conductor.miniApps`. */
export function getMiniAppsBridge(): MiniAppsBridge {
  const bridge = typeof window !== 'undefined' ? window.conductor?.miniApps : undefined;
  if (!bridge) {
    throw new Error('Mini apps bridge is not available in this environment.');
  }
  return bridge;
}

/** Subscribe to main-process `mini-apps.changed` IPC events. */
export function subscribeMiniAppsChanged(listener: (event: MiniAppChangedEvent) => void): () => void {
  const conductor = typeof window !== 'undefined' ? window.conductor : undefined;
  if (typeof conductor?.on !== 'function') {
    return () => {};
  }
  return conductor.on('mini-apps.changed', (payload: unknown) => {
    if (payload && typeof payload === 'object' && 'kind' in payload && 'appId' in payload) {
      listener(payload as MiniAppChangedEvent);
    }
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toSummary(detail: MiniAppDetail): MiniAppSummary {
  return {
    id: detail.id,
    name: detail.name,
    description: detail.description,
    icon: detail.icon,
    template: detail.template,
    workspaceId: detail.workspaceId,
    url: detail.url,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

function upsertSummary(apps: MiniAppSummary[], summary: MiniAppSummary): MiniAppSummary[] {
  const index = apps.findIndex((item) => item.id === summary.id);
  if (index === -1) {
    return [summary, ...apps];
  }
  const next = apps.slice();
  next[index] = summary;
  return next;
}

export interface MiniAppsState {
  apps: MiniAppSummary[];
  selectedId: string | null;
  detail: MiniAppDetail | null;
  loading: boolean;
  error: string | null;
  reloadNonce: number;
  loadList: () => Promise<MiniAppSummary[]>;
  selectApp: (id: string | null) => Promise<MiniAppDetail | null>;
  createApp: (input: CreateMiniAppInput) => Promise<MiniAppDetail>;
  updateFiles: (input: UpdateMiniAppFilesInput) => Promise<MiniAppDetail>;
  updateData: (input: UpdateMiniAppDataInput) => Promise<Record<string, unknown>>;
  deleteApp: (id: string) => Promise<void>;
  bumpReload: () => void;
  clearError: () => void;
  applyEvent: (event: MiniAppChangedEvent) => void;
}

export const useMiniAppsStore = create<MiniAppsState>((set, get) => ({
  apps: [],
  selectedId: null,
  detail: null,
  loading: false,
  error: null,
  reloadNonce: 0,

  loadList: async (): Promise<MiniAppSummary[]> => {
    set({ loading: true, error: null });
    try {
      const apps = await getMiniAppsBridge().list();
      set((state) => {
        const stillExists = state.selectedId !== null && apps.some((a) => a.id === state.selectedId);
        return {
          apps,
          loading: false,
          selectedId: stillExists ? state.selectedId : null,
          detail: stillExists ? state.detail : null,
        };
      });
      return apps;
    } catch (err) {
      set({ loading: false, error: errorMessage(err) });
      return [];
    }
  },

  selectApp: async (id: string | null): Promise<MiniAppDetail | null> => {
    if (id === null) {
      set({ selectedId: null, detail: null, error: null, loading: false });
      return null;
    }
    set({ selectedId: id, detail: null, loading: true, error: null });
    try {
      const detail = await getMiniAppsBridge().get({ id });
      // Ignore stale responses if the user switched selection while loading.
      if (get().selectedId !== id) return detail;
      set((state) => ({
        detail,
        apps: upsertSummary(state.apps, toSummary(detail)),
        loading: false,
      }));
      return detail;
    } catch (err) {
      if (get().selectedId === id) {
        set({ loading: false, error: errorMessage(err) });
      }
      throw err;
    }
  },

  createApp: async (input: CreateMiniAppInput): Promise<MiniAppDetail> => {
    set({ loading: true, error: null });
    try {
      const detail = await getMiniAppsBridge().create(input);
      set((state) => ({
        apps: upsertSummary(state.apps, toSummary(detail)),
        selectedId: detail.id,
        detail,
        loading: false,
        reloadNonce: state.reloadNonce + 1,
      }));
      return detail;
    } catch (err) {
      set({ loading: false, error: errorMessage(err) });
      throw err;
    }
  },

  updateFiles: async (input: UpdateMiniAppFilesInput): Promise<MiniAppDetail> => {
    set({ error: null });
    try {
      const detail = await getMiniAppsBridge().updateFiles(input);
      set((state) => ({
        apps: upsertSummary(state.apps, toSummary(detail)),
        detail: state.selectedId === detail.id ? detail : state.detail,
        reloadNonce: state.selectedId === detail.id ? state.reloadNonce + 1 : state.reloadNonce,
      }));
      return detail;
    } catch (err) {
      set({ error: errorMessage(err) });
      throw err;
    }
  },

  updateData: async (input: UpdateMiniAppDataInput): Promise<Record<string, unknown>> => {
    set({ error: null });
    try {
      const nextData = await getMiniAppsBridge().updateData(input);
      set((state) => ({
        detail:
          state.detail !== null && state.detail.id === input.id
            ? { ...state.detail, data: nextData, updatedAt: new Date().toISOString() }
            : state.detail,
      }));
      return nextData;
    } catch (err) {
      set({ error: errorMessage(err) });
      throw err;
    }
  },

  deleteApp: async (id: string): Promise<void> => {
    set({ error: null });
    try {
      await getMiniAppsBridge().delete({ id });
      set((state) => {
        const removingSelected = state.selectedId === id;
        return {
          apps: state.apps.filter((app) => app.id !== id),
          selectedId: removingSelected ? null : state.selectedId,
          detail: removingSelected ? null : state.detail,
        };
      });
    } catch (err) {
      set({ error: errorMessage(err) });
      throw err;
    }
  },

  bumpReload: (): void => {
    set((state) => ({ reloadNonce: state.reloadNonce + 1 }));
  },

  clearError: (): void => {
    set({ error: null });
  },

  applyEvent: (event: MiniAppChangedEvent): void => {
    const state = get();
    const id = event.appId;
    if (event.kind === 'deleted') {
      const removingSelected = state.selectedId === id;
      set({
        apps: state.apps.filter((app) => app.id !== id),
        selectedId: removingSelected ? null : state.selectedId,
        detail: removingSelected ? null : state.detail,
      });
      return;
    }

    if (event.app !== undefined) {
      set((current) => ({ apps: upsertSummary(current.apps, event.app!) }));
    } else if (event.kind === 'created') {
      void get().loadList();
    }

    if (event.kind === 'files_updated') {
      if (state.selectedId === id) {
        set((current) => ({ reloadNonce: current.reloadNonce + 1 }));
        void getMiniAppsBridge()
          .get({ id })
          .then((detail) => {
            if (get().selectedId === id) {
              set((current) => ({
                detail,
                apps: upsertSummary(current.apps, toSummary(detail)),
              }));
            }
          })
          .catch(() => {});
      }
      return;
    }

    if (event.kind === 'data_updated') {
      if (state.selectedId === id) {
        void getMiniAppsBridge()
          .get({ id })
          .then((detail) => {
            if (get().selectedId === id) {
              set({ detail });
            }
          })
          .catch(() => {});
      }
      return;
    }

    if (event.kind === 'updated' && state.selectedId === id && event.app !== undefined) {
      set((current) => ({
        detail:
          current.detail !== null && current.detail.id === id
            ? { ...current.detail, ...event.app }
            : current.detail,
      }));
    }
  },
}));
