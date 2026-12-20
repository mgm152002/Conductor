import { create } from 'zustand';
import type { Appearance } from '@shared/ipc-contract';
import {
  BUILT_IN_THEMES,
  GRAPHITE_DARK_THEME_COLORS,
  GRAPHITE_LIGHT_THEME_COLORS,
  LEGACY_THEME_IDS,
  getThemeColorsForAppearance,
  type ThemeAppearance,
  type ThemeColors,
} from '@shared/theme-palettes';
import type { CustomThemeDefinition } from '@shared/theme-contract';

// Appearance and theme (Settings > Appearance): a colour scheme (follow macOS,
// or force light or dark) and a theme (the default Graphite pair, one of the
// built-in palettes, or an AI-generated custom theme). The main process
// reports the macOS appearance over `theme.get` / `theme.changed`; `appearance`
// is the one actually shown.

export type ColorScheme = 'system' | 'light' | 'dark';
export type BuiltInOrDefaultThemeId = 'graphite' | (typeof BUILT_IN_THEMES)[number]['id'];
/** "graphite", a built-in palette id, or an AI-generated theme id (`ai-...`). */
export type ThemeId = BuiltInOrDefaultThemeId | (string & {});

export const THEMES: Array<{ id: BuiltInOrDefaultThemeId; label: string }> = [
  { id: 'graphite', label: 'Graphite' },
  ...BUILT_IN_THEMES.map((theme) => ({ id: theme.id as BuiltInOrDefaultThemeId, label: theme.label })),
];

const SCHEME_KEY = 'conductor.colorScheme';
const THEME_KEY = 'conductor.theme';
const CUSTOM_THEMES_KEY = 'conductor.customThemes';

function load<T extends string>(key: string, valid: readonly T[], fallback: T): T {
  try {
    const stored = window.localStorage.getItem(key);
    const raw = stored !== null ? LEGACY_THEME_IDS[stored] ?? stored : null;
    return valid.includes(raw as T) ? (raw as T) : fallback;
  } catch {
    return fallback;
  }
}

function isCustomTheme(value: unknown): value is CustomThemeDefinition {
  if (value === null || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.length === 0) return false;
  if (typeof obj.label !== 'string' || obj.label.length === 0) return false;
  if (typeof obj.prompt !== 'string') return false;
  if (obj.colors === null || typeof obj.colors !== 'object') return false;
  const colors = obj.colors as Record<string, unknown>;
  return (
    colors.light !== null && typeof colors.light === 'object' &&
    colors.dark !== null && typeof colors.dark === 'object'
  );
}

function loadCustomThemes(): CustomThemeDefinition[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_THEMES_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isCustomTheme);
  } catch {
    return [];
  }
}

function save(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* the choice still applies for this session */ }
}

export function resolveThemeColors(
  themeId: ThemeId,
  mode: ThemeAppearance,
  customThemes: readonly CustomThemeDefinition[] = [],
): ThemeColors {
  const custom = customThemes.find((theme) => theme.id === themeId);
  if (custom !== undefined) return custom.colors[mode];
  const palette = BUILT_IN_THEMES.find((theme) => theme.id === themeId);
  if (palette === undefined) return mode === 'dark' ? GRAPHITE_DARK_THEME_COLORS : GRAPHITE_LIGHT_THEME_COLORS;
  return getThemeColorsForAppearance(palette, mode) ?? palette.colors;
}

const resolve = (scheme: ColorScheme, system: Appearance): Appearance => (scheme === 'system' ? system : scheme);

interface ThemeState {
  /** What macOS is set to. */
  system: Appearance;
  scheme: ColorScheme;
  themeId: ThemeId;
  customThemes: CustomThemeDefinition[];
  /** What is shown: the scheme, or macOS's when following it. */
  appearance: Appearance;
  setAppearance: (system: Appearance) => void;
  setScheme: (scheme: ColorScheme) => void;
  setTheme: (themeId: ThemeId) => void;
  addCustomTheme: (theme: CustomThemeDefinition) => void;
  removeCustomTheme: (id: string) => void;
}

const initialScheme = load<ColorScheme>(SCHEME_KEY, ['system', 'light', 'dark'], 'system');
const initialCustomThemes = loadCustomThemes();
const validInitialIds: ThemeId[] = [
  ...THEMES.map((theme) => theme.id),
  ...initialCustomThemes.map((theme) => theme.id),
];

// Match the system on the first frame, before the native theme IPC resolves.
const initialAppearance = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';

export const useThemeStore = create<ThemeState>((set, get) => ({
  system: initialAppearance,
  scheme: initialScheme,
  customThemes: initialCustomThemes,
  themeId: load<ThemeId>(THEME_KEY, validInitialIds, 'graphite'),
  appearance: resolve(initialScheme, initialAppearance),
  setAppearance: (system): void => { set({ system, appearance: resolve(get().scheme, system) }); },
  setScheme: (scheme): void => { save(SCHEME_KEY, scheme); set({ scheme, appearance: resolve(scheme, get().system) }); },
  setTheme: (themeId): void => { save(THEME_KEY, themeId); set({ themeId }); },
  addCustomTheme: (theme): void => {
    const next = [theme, ...get().customThemes.filter((existing) => existing.id !== theme.id)];
    save(CUSTOM_THEMES_KEY, JSON.stringify(next));
    save(THEME_KEY, theme.id);
    set({ customThemes: next, themeId: theme.id });
  },
  removeCustomTheme: (id): void => {
    const next = get().customThemes.filter((existing) => existing.id !== id);
    save(CUSTOM_THEMES_KEY, JSON.stringify(next));
    const nextThemeId = get().themeId === id ? 'graphite' : get().themeId;
    if (nextThemeId !== get().themeId) save(THEME_KEY, nextThemeId);
    set({ customThemes: next, themeId: nextThemeId });
  },
}));
