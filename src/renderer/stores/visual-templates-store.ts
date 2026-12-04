import { create } from 'zustand';
import {
  BUILT_IN_VISUAL_TEMPLATES,
  VISUAL_TEMPLATES_SETTING_KEY,
  resolveVisualTemplates,
  type VisualTemplateConfig,
} from '@shared/visual';

interface VisualTemplatesState {
  templates: VisualTemplateConfig[];
  loaded: boolean;
  saving: boolean;
  error: string | null;
  load: () => Promise<void>;
  save: (next: VisualTemplateConfig[]) => Promise<void>;
  resetBuiltIn: (id: string) => Promise<void>;
}

export const useVisualTemplatesStore = create<VisualTemplatesState>((set, get) => ({
  templates: resolveVisualTemplates(undefined),
  loaded: false,
  saving: false,
  error: null,

  load: async () => {
    if (get().loaded) return;
    try {
      const saved = await window.conductor.settings.get(VISUAL_TEMPLATES_SETTING_KEY);
      set({ templates: resolveVisualTemplates(saved), loaded: true, error: null });
    } catch (err) {
      set({ loaded: true, error: err instanceof Error ? err.message : String(err) });
    }
  },

  save: async (next) => {
    const resolved = resolveVisualTemplates(next);
    set({ templates: resolved, saving: true, error: null });
    try {
      await window.conductor.settings.set({
        key: VISUAL_TEMPLATES_SETTING_KEY,
        value: resolved,
        scope: 'global',
      });
      set({ saving: false });
    } catch (err) {
      set({ saving: false, error: err instanceof Error ? err.message : String(err) });
    }
  },

  resetBuiltIn: async (id) => {
    const base = BUILT_IN_VISUAL_TEMPLATES.find((t) => t.id === id);
    if (base === undefined) return;
    const next = get().templates.map((t) => (t.id === id ? { ...base, style: base.style !== undefined ? { ...base.style } : undefined } : t));
    await get().save(next);
  },
}));
