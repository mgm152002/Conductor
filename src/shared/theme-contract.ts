import { z } from 'zod';
import {
  GRAPHITE_DARK_THEME_COLORS,
  GRAPHITE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColors,
} from './theme-palettes';

// AI-generated themes. A model produces a compact core color seed for both
// light and dark appearances; `expandThemeSeed` derives all 60 semantic roles
// deterministically so surfaces, borders, text, chat bubbles, and terminals
// stay legible and harmonious.

export const ThemeGenerateRequest = z.object({
  prompt: z.string().trim().min(1).max(500),
  agentId: z.string().trim().regex(/^[\w:.-]{1,200}$/).optional(),
  model: z.string().regex(/^[\w./:@-]{1,100}$/).optional(),
}).strict();

export type ThemeGenerateInput = z.infer<typeof ThemeGenerateRequest>;

export interface GeneratedThemePayload {
  label: string;
  light: ThemeColors;
  dark: ThemeColors;
}

export interface CustomThemeDefinition {
  id: string;
  label: string;
  prompt: string;
  createdAt: string;
  colors: Record<ThemeAppearance, ThemeColors>;
}

export const THEME_SCHEMAS = {
  'theme.generate': ThemeGenerateRequest,
} as const;

export interface ThemeSeedMode {
  canvas: string;
  surface?: string;
  sidebar?: string;
  text: string;
  textMuted?: string;
  border?: string;
  accent: string;
  accentForeground?: string;
  error?: string;
  warning?: string;
}

const HEX6 = /^#([0-9a-f]{6})$/i;
const HEX3 = /^#([0-9a-f]{3})$/i;

/** Normalize `#rgb` or `#rrggbb` to lowercase `#rrggbb`, or return undefined. */
export function normalizeHex(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const m6 = HEX6.exec(trimmed);
  if (m6 !== null) return `#${m6[1]!.toLowerCase()}`;
  const m3 = HEX3.exec(trimmed);
  if (m3 !== null) {
    const [r, g, b] = m3[1]!.toLowerCase().split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return undefined;
}

function parseRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

/** Linearly blend `a` toward `b` by `weight` in `[0, 1]`. */
export function mixHex(a: string, b: string, weight: number): string {
  const [ar, ag, ab] = parseRgb(a);
  const [br, bg, bb] = parseRgb(b);
  const t = Math.max(0, Math.min(1, weight));
  return toHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Pick dark or light ink with the higher WCAG contrast against `background`. */
export function contrastInk(background: string, lightInk = '#ffffff', darkInk = '#141417'): string {
  const bg = relativeLuminance(background);
  const lightRatio = (Math.max(bg, relativeLuminance(lightInk)) + 0.05) / (Math.min(bg, relativeLuminance(lightInk)) + 0.05);
  const darkRatio = (Math.max(bg, relativeLuminance(darkInk)) + 0.05) / (Math.min(bg, relativeLuminance(darkInk)) + 0.05);
  return lightRatio >= darkRatio ? lightInk : darkInk;
}

/** Expand a compact seed into all 60 semantic roles for one appearance. */
export function expandThemeSeed(seed: ThemeSeedMode, mode: ThemeAppearance): ThemeColors {
  const base = mode === 'dark' ? GRAPHITE_DARK_THEME_COLORS : GRAPHITE_LIGHT_THEME_COLORS;
  const isDark = mode === 'dark';

  const canvas = normalizeHex(seed.canvas) ?? base.canvas;
  const text = normalizeHex(seed.text) ?? base.text;
  const accent = normalizeHex(seed.accent) ?? base.accent;
  const accentForeground = normalizeHex(seed.accentForeground) ?? contrastInk(accent);
  const surface = normalizeHex(seed.surface) ?? mixHex(canvas, text, isDark ? 0.055 : 0.025);
  const sidebar = normalizeHex(seed.sidebar) ?? mixHex(canvas, text, isDark ? 0.03 : 0.035);
  const textMuted = normalizeHex(seed.textMuted) ?? mixHex(text, canvas, 0.38);
  const border = normalizeHex(seed.border) ?? mixHex(canvas, text, isDark ? 0.14 : 0.11);
  const error = normalizeHex(seed.error) ?? base.error;
  const warning = normalizeHex(seed.warning) ?? base.warning;

  const surfaceRaised = mixHex(surface, isDark ? '#ffffff' : '#ffffff', isDark ? 0.03 : 0.35);
  const surfaceOverlay = isDark ? mixHex(surface, text, 0.045) : mixHex(canvas, '#ffffff', 0.5);
  const input = mixHex(border, text, isDark ? 0.08 : 0.06);
  const secondary = mixHex(canvas, text, isDark ? 0.09 : 0.04);
  const muted = mixHex(canvas, text, isDark ? 0.085 : 0.045);
  const accentSurface = mixHex(canvas, accent, isDark ? 0.16 : 0.1);
  const accentHover = mixHex(accent, isDark ? '#ffffff' : '#000000', 0.1);
  const messageSurface = mixHex(canvas, accent, isDark ? 0.12 : 0.07);
  const codeBackground = mixHex(canvas, text, isDark ? 0.06 : 0.03);
  const sidebarRowHover = mixHex(sidebar, text, isDark ? 0.06 : 0.04);
  const sidebarRowSelected = mixHex(sidebar, accent, isDark ? 0.16 : 0.11);
  const sidebarControlSurface = mixHex(sidebar, text, isDark ? 0.05 : 0.035);
  const sidebarBorder = mixHex(sidebar, text, isDark ? 0.12 : 0.09);

  return {
    canvas,
    chrome: canvas,
    toolbar: canvas,
    toolbarForeground: text,
    toolbarBorder: border,
    toolbarControl: surface,
    toolbarControlForeground: text,
    toolbarControlHover: secondary,
    surface,
    surfaceRaised,
    surfaceOverlay,
    text,
    textMuted,
    border,
    input,
    focus: accent,
    accent,
    accentForeground,
    secondary,
    secondaryForeground: text,
    muted,
    mutedForeground: textMuted,
    placeholder: mixHex(textMuted, canvas, 0.18),
    secondaryLabel: textMuted,
    iconMuted: textMuted,
    error,
    errorForeground: isDark ? mixHex(error, '#ffffff', 0.25) : mixHex(error, '#000000', 0.25),
    errorSurface: mixHex(canvas, error, isDark ? 0.18 : 0.1),
    warning,
    warningForeground: isDark ? mixHex(warning, '#ffffff', 0.2) : mixHex(warning, '#000000', 0.3),
    warningSurface: mixHex(canvas, warning, isDark ? 0.18 : 0.1),
    update: accent,
    updateForeground: isDark ? mixHex(accent, '#ffffff', 0.25) : accent,
    updateSurface: accentSurface,
    accentSurface,
    accentSurfaceForeground: text,
    messageSurface,
    messageForeground: text,
    messageAction: accent,
    messageActionForeground: accentForeground,
    messageActionHover: accentHover,
    codeBackground,
    codeForeground: text,
    searchMatchBackground: base.searchMatchBackground,
    searchMatchForeground: base.searchMatchForeground,
    searchMatchActiveBackground: base.searchMatchActiveBackground,
    searchMatchActiveForeground: base.searchMatchActiveForeground,
    sidebar,
    sidebarForeground: text,
    sidebarMutedForeground: textMuted,
    sidebarControlSurface,
    sidebarRowHover,
    sidebarRowActive: sidebarRowSelected,
    sidebarRowSelected,
    sidebarBorder,
    terminalBackground: isDark ? mixHex(canvas, '#000000', 0.2) : surface,
    terminalForeground: text,
    terminalCursor: accent,
    terminalSelection: mixHex(canvas, accent, isDark ? 0.32 : 0.22),
    terminalScrollbar: border,
    terminalScrollbarHover: textMuted,
  };
}
