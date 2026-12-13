import { create } from 'zustand';
import type { PermissionProfile } from '@shared/domain';

// The composer's per-thread permission mode. Unset means the thread follows
// its earlier choice or the global profile (decided in the main process,
// which also caps every choice at the global profile). `NEW_THREAD` holds the
// choice for a thread that has not been created yet.

export const NEW_THREAD = 'new';

interface PermissionModeState {
  modes: Record<string, PermissionProfile>;
  set: (key: string, mode: PermissionProfile | undefined) => void;
}

export const usePermissionModeStore = create<PermissionModeState>((set) => ({
  modes: {},
  set: (key, mode) => {
    set((state) => {
      const modes = { ...state.modes };
      if (mode === undefined) delete modes[key];
      else modes[key] = mode;
      return { modes };
    });
  },
}));
