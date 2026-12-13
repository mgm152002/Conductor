import { create } from 'zustand';
import { normalizeIds } from '../lib/project-organization';

// Archived project ids. The authoritative copy is the app's global settings
// (`settings.get/set`, key `projects.archived`), so the archive survives a
// renderer reset and follows the host; localStorage keeps a copy so the
// sidebar hides archived projects on the first paint, before the settings
// round trip. Archiving only hides: no project, thread or file is changed.

export const PROJECT_ARCHIVE_SETTING_KEY = 'projects.archived';
const CACHE_KEY = 'conductor.projects.archived';

interface ProjectArchiveState {
  archived: string[];
  archive: (id: string) => void;
  restore: (id: string) => void;
  /** Pull the stored list from the app (called once at startup). */
  load: () => Promise<void>;
}

function readCache(): string[] {
  try {
    return normalizeIds(JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

function persist(archived: string[]): void {
  try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(archived)); } catch { /* storage can be unavailable */ }
  if (typeof window === 'undefined') return;
  void window.conductor?.settings?.set({ key: PROJECT_ARCHIVE_SETTING_KEY, value: archived, scope: 'global' }).catch(() => undefined);
}

export const useProjectArchiveStore = create<ProjectArchiveState>((set, get) => ({
  archived: typeof window === 'undefined' ? [] : readCache(),
  archive: (id): void => {
    if (get().archived.includes(id)) return;
    const archived = [...get().archived, id];
    set({ archived });
    persist(archived);
  },
  restore: (id): void => {
    if (!get().archived.includes(id)) return;
    const archived = get().archived.filter((item) => item !== id);
    set({ archived });
    persist(archived);
  },
  load: async (): Promise<void> => {
    if (typeof window === 'undefined' || window.conductor?.settings === undefined) return;
    try {
      const stored = await window.conductor.settings.get(PROJECT_ARCHIVE_SETTING_KEY);
      // Nothing stored yet: keep (and upload) whatever this window cached.
      if (stored === undefined || stored === null) {
        if (get().archived.length > 0) persist(get().archived);
        return;
      }
      const archived = normalizeIds(stored);
      if (JSON.stringify(archived) === JSON.stringify(get().archived)) return;
      set({ archived });
      try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(archived)); } catch { /* storage can be unavailable */ }
    } catch {
      // Keep the cached list when the settings bridge is unavailable.
    }
  },
}));
