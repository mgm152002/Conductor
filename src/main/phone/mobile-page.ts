import { BUILT_IN_THEMES, GRAPHITE_DARK_THEME_COLORS, GRAPHITE_LIGHT_THEME_COLORS, getThemeColorsForAppearance, type ThemeColorRole, type ThemeColors } from '@shared/theme-palettes';
import style from './web/style.css?raw';
import script from './web/app.js?raw';

// The phone's page: one self-contained HTML document (no external requests,
// strict CSP with a per-response nonce). The look is in web/style.css and the
// behaviour in web/app.js. It talks to /api/* with the token it got by
// trading the QR code's one-time pairing code.

/** The phone's CSS tokens and the Mac theme role each one takes (as in the Mac's index.css). */
const TOKEN_ROLES: Readonly<Record<string, ThemeColorRole>> = {
  bg: 'canvas', chrome: 'chrome', card: 'surface', raised: 'surfaceRaised', popover: 'surfaceOverlay',
  fg: 'text', mute: 'mutedForeground', muted: 'muted', accent: 'accentSurface', border: 'border',
  strong: 'input', input: 'input', primary: 'messageAction', 'primary-fg': 'messageActionForeground', ring: 'focus',
  message: 'messageSurface', code: 'codeBackground', bad: 'error', 'bad-fg': 'errorForeground', warn: 'warning',
};
/** Colours the Appearance page draws its previews from. */
const SWATCH_ROLES: readonly ThemeColorRole[] = ['canvas', 'accent', 'messageAction', 'border', 'surfaceOverlay', 'sidebar', 'warning', 'textMuted'];

function look(colors: ThemeColors): { vars: Record<string, string>; sw: Record<string, string> } {
  return {
    vars: Object.fromEntries(Object.entries(TOKEN_ROLES).map(([token, role]) => [token, colors[role]])),
    sw: Object.fromEntries(SWATCH_ROLES.map((role) => [role, colors[role]])),
  };
}

/** Graphite plus the built-in palettes, light and dark, as the phone applies them. */
export const PHONE_THEMES = [
  { id: 'graphite', label: 'Graphite', light: look(GRAPHITE_LIGHT_THEME_COLORS), dark: look(GRAPHITE_DARK_THEME_COLORS) },
  ...BUILT_IN_THEMES.map((theme) => ({
    id: theme.id, label: theme.label,
    light: look(getThemeColorsForAppearance(theme, 'light') ?? theme.colors),
    dark: look(getThemeColorsForAppearance(theme, 'dark') ?? theme.colors),
  })),
];
// Inert data, not a script: `<` is escaped so no value can close the element.
const THEMES_JSON = JSON.stringify(PHONE_THEMES).replace(/</g, '\\u003c');

export function mobilePage(nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">`
    + `<meta name="color-scheme" content="light dark"><meta name="robots" content="noindex">`
    + `<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">`
    + `<meta name="apple-mobile-web-app-status-bar-style" content="default">`
    + `<meta name="theme-color" content="#fcfcfd">`
    + `<title>Conductor</title><style nonce="${nonce}">${style}</style></head>`
    + `<body><div id="app" class="app"></div><script type="application/json" id="themes" nonce="${nonce}">${THEMES_JSON}</script>`
    + `<script nonce="${nonce}">${script.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
}
