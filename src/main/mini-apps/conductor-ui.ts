/**
 * Shared Conductor Mini App UI Kit stylesheet served at `/sdk/conductor-ui.css`.
 * Mirrors Conductor's monochrome compact desktop light/dark design tokens and core UI primitives.
 */
export const CONDUCTOR_UI_CSS = `/* Conductor Mini App UI Kit. Honors prefers-color-scheme (inherited via iframe color-scheme) and explicit .dark / .light classes on :root. */
:root {
  color-scheme: light dark;
  --font-sans: -apple-system, BlinkMacSystemFont, 'Inter Variable', 'Segoe UI', system-ui, sans-serif;
  --font-mono: ui-monospace, 'SF Mono', 'SFMono-Regular', Menlo, Consolas, monospace;

  /* Monochrome light tokens (Graphite) */
  --background: #ffffff;
  --foreground: #18181b;
  --card: #fafafa;
  --card-bg: #fafafa;
  --surface-raised: #ffffff;
  --popover: #ffffff;
  --chrome: #ffffff;
  --secondary: #f4f4f5;
  --muted: #f4f4f5;
  --muted-foreground: #666666;
  --placeholder: #727272;
  --icon-muted: #71717a;
  --accent: #f2f2f3;
  --accent-foreground: #18181b;
  --border: #eaeaea;
  --border-strong: #d4d4d8;
  --hairline: #efefef;
  --input: #dfdfdf;
  --primary: #18181b;
  --primary-hover: #27272a;
  --primary-foreground: #ffffff;
  --ring: #18181b;
  --message: #f2f2f2;
  --message-foreground: #18181b;

  /* Restrained semantic status tokens */
  --destructive: #dc2626;
  --destructive-foreground: #b91c1c;
  --success: #15803d;
  --warning: #b45309;
  --info: #3b69d1;
  --error-surface: color-mix(in srgb, var(--destructive) 8%, transparent);
  --warning-surface: color-mix(in srgb, var(--warning) 8%, transparent);

  /* Surface & control roles */
  --control-bg: #ffffff;
  --control-hover: #f4f4f5;
  --control-sheen: inset 0 1px rgb(255 255 255 / 70%);
  --primary-sheen: inset 0 1px rgb(255 255 255 / 14%);
  --seg-track: #f3f3f4;
  --seg-hover: rgb(255 255 255 / 60%);
  --seg-active: #ffffff;
  --seg-active-border: rgb(0 0 0 / 8%);
  --seg-active-shadow: 0 1px 2px rgb(0 0 0 / 6%);
  --field-bg: #ffffff;
  --badge-bg: #ffffff;
  --badge-tint: 9%;
  --card-shadow: 0 1px 2px rgb(0 0 0 / 3%);
  --rail: #fafafa;
  --sidebar: #fafafa;
  --sidebar-foreground: #18181b;
  --sidebar-muted-foreground: #666666;
  --sidebar-border: #ebebeb;
  --sidebar-row-hover: #f2f2f2;
  --sidebar-row-active: #eaeaea;
  --sidebar-control-surface: #f4f4f5;
  --sidebar-icon-color: color-mix(in srgb, var(--sidebar-muted-foreground) 85%, var(--sidebar));
  --toolbar: var(--background);
  --toolbar-border: var(--border);
  --toolbar-control: var(--popover);
  --toolbar-control-hover: var(--accent);
  --code: #f4f4f5;
  --scrollbar-thumb: rgb(0 0 0 / 14%);
  --scrollbar-thumb-hover: rgb(0 0 0 / 26%);
  --shadow-xs: 0 1px 2px rgb(0 0 0 / 4%);
  --shadow-composer-color: rgb(0 0 0 / 10%);
  --shadow-hard-color: transparent;
  --shadow-pop: 0 1px 2px rgb(0 0 0 / 6%), 0 12px 32px -12px rgb(0 0 0 / 18%);
  --shadow-lift: none;

  /* Compact desktop geometry */
  --control-radius: 7px;
  --chat-max: 46rem;
  --topbar-height: 44px;
  --bar-height: 44px;
  --header-height: 44px;
}

:root.light, .light {
  color-scheme: light;
}

@media (prefers-color-scheme: dark) {
  :root:not(.light) {
    color-scheme: dark;
    --background: #000000;
    --foreground: #f3f3f3;
    --card: #0c0c0d;
    --card-bg: #0c0c0d;
    --surface-raised: #131315;
    --popover: #161618;
    --chrome: #000000;
    --secondary: #161618;
    --muted: #141416;
    --muted-foreground: #8e8e96;
    --placeholder: #7c7c85;
    --icon-muted: #8e8e96;
    --accent: rgb(255 255 255 / 7%);
    --accent-foreground: #f3f3f3;
    --border: #1e1e21;
    --border-strong: #2d2d32;
    --hairline: #18181b;
    --input: #26262a;
    --primary: #f3f3f3;
    --primary-hover: #e4e4e7;
    --primary-foreground: #09090b;
    --ring: #d4d4d8;
    --message: #1c1c1e;
    --message-foreground: #f3f3f3;
    --destructive: #ef4444;
    --destructive-foreground: #f87171;
    --success: #4ade80;
    --warning: #eab308;
    --info: #60a5fa;
    --error-surface: color-mix(in srgb, var(--destructive) 10%, transparent);
    --warning-surface: color-mix(in srgb, var(--warning) 10%, transparent);
    --control-bg: #141416;
    --control-hover: #1d1d20;
    --control-sheen: inset 0 1px rgb(255 255 255 / 5%);
    --primary-sheen: inset 0 1px rgb(255 255 255 / 30%);
    --seg-track: #101012;
    --seg-hover: rgb(255 255 255 / 5%);
    --seg-active: #1f1f23;
    --seg-active-border: rgb(255 255 255 / 9%);
    --seg-active-shadow: 0 1px 2px rgb(0 0 0 / 45%);
    --field-bg: #101012;
    --badge-bg: #141416;
    --badge-tint: 14%;
    --card-shadow: none;
    --rail: #050505;
    --sidebar: #050505;
    --sidebar-foreground: #efefef;
    --sidebar-muted-foreground: #8e8e96;
    --sidebar-border: #191919;
    --sidebar-row-hover: #131313;
    --sidebar-row-active: #1e1e1e;
    --sidebar-control-surface: #101010;
    --code: #101010;
    --scrollbar-thumb: rgb(255 255 255 / 14%);
    --scrollbar-thumb-hover: rgb(255 255 255 / 26%);
    --shadow-xs: none;
    --shadow-composer-color: rgb(0 0 0 / 70%);
    --shadow-pop: 0 0 0 1px rgb(255 255 255 / 8%), 0 18px 44px -12px rgb(0 0 0 / 85%);
  }
}

:root.dark, .dark {
  color-scheme: dark;
  --background: #000000;
  --foreground: #f3f3f3;
  --card: #0c0c0d;
  --card-bg: #0c0c0d;
  --surface-raised: #131315;
  --popover: #161618;
  --chrome: #000000;
  --secondary: #161618;
  --muted: #141416;
  --muted-foreground: #8e8e96;
  --placeholder: #7c7c85;
  --icon-muted: #8e8e96;
  --accent: rgb(255 255 255 / 7%);
  --accent-foreground: #f3f3f3;
  --border: #1e1e21;
  --border-strong: #2d2d32;
  --hairline: #18181b;
  --input: #26262a;
  --primary: #f3f3f3;
  --primary-hover: #e4e4e7;
  --primary-foreground: #09090b;
  --ring: #d4d4d8;
  --message: #1c1c1e;
  --message-foreground: #f3f3f3;
  --destructive: #ef4444;
  --destructive-foreground: #f87171;
  --success: #4ade80;
  --warning: #eab308;
  --info: #60a5fa;
  --error-surface: color-mix(in srgb, var(--destructive) 10%, transparent);
  --warning-surface: color-mix(in srgb, var(--warning) 10%, transparent);
  --control-bg: #141416;
  --control-hover: #1d1d20;
  --control-sheen: inset 0 1px rgb(255 255 255 / 5%);
  --primary-sheen: inset 0 1px rgb(255 255 255 / 30%);
  --seg-track: #101012;
  --seg-hover: rgb(255 255 255 / 5%);
  --seg-active: #1f1f23;
  --seg-active-border: rgb(255 255 255 / 9%);
  --seg-active-shadow: 0 1px 2px rgb(0 0 0 / 45%);
  --field-bg: #101012;
  --badge-bg: #141416;
  --badge-tint: 14%;
  --card-shadow: none;
  --rail: #050505;
  --sidebar: #050505;
  --sidebar-foreground: #efefef;
  --sidebar-muted-foreground: #8e8e96;
  --sidebar-border: #191919;
  --sidebar-row-hover: #131313;
  --sidebar-row-active: #1e1e1e;
  --sidebar-control-surface: #101010;
  --code: #101010;
  --scrollbar-thumb: rgb(255 255 255 / 14%);
  --scrollbar-thumb-hover: rgb(255 255 255 / 26%);
  --shadow-xs: none;
  --shadow-composer-color: rgb(0 0 0 / 70%);
  --shadow-pop: 0 0 0 1px rgb(255 255 255 / 8%), 0 18px 44px -12px rgb(0 0 0 / 85%);
}

/* Shell and control defaults */
*, *::before, *::after { box-sizing: border-box; }
html, body, #root { height: 100%; margin: 0; }
body, .c-app {
  background: var(--background);
  color: var(--foreground);
  font: 13px/1.45 var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 999px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); background-clip: padding-box; }

:where(h1,h2,h3,h4,p,dl,dd,ul,ol) { margin: 0; }
:where(button,input,textarea,select) { font: inherit; color: inherit; margin: 0; }
:where(button,.c-btn,.c-follow-item,.c-stage-row,.c-seg-item,.c-host-badge) {
  border: 0;
  padding: 0;
  background: transparent;
  text-decoration: none;
}
:where(button,.c-btn,[role="button"],select) { cursor: pointer; }
:where(a,button,[tabindex],.c-btn):focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
:where(button,input,select,textarea,.c-btn):is(:disabled,[aria-disabled="true"]) {
  opacity: .56;
  cursor: not-allowed;
}
button:disabled { pointer-events: none; }
.c-app, .c-container, .c-side-stack { display: flex; flex-direction: column; min-height: 0; }
.c-app { height: 100%; }
.c-header, .c-header-left, .c-header-actions, .c-toolbar, .c-links-row, .c-card-header {
  display: flex;
  align-items: center;
  min-width: 0;
}
.c-header {
  flex: none;
  height: var(--topbar-height);
  padding-inline: 16px;
  gap: 12px;
  background: var(--chrome);
  border-bottom: 1px solid var(--border);
}
.c-header-left { flex: 1; gap: 8px; }
.c-header-left > svg { flex: none; color: var(--muted-foreground); }
.c-screen-title {
  font: 500 13px/18px var(--font-sans);
  letter-spacing: -0.01em;
}
.c-screen-title, .c-host-badge span, .c-follow-title, .c-follow-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.c-header-actions { flex: none; gap: 6px; max-width: 65%; overflow-x: auto; }
.c-scroll { min-height: 0; flex: 1; overflow: auto; }
.c-container { width: 100%; max-width: 1180px; margin-inline: auto; gap: 14px; padding: 16px 20px 32px; }
.c-toolbar, .c-links-row { flex-wrap: wrap; gap: 8px; }
.c-group-card > .c-toolbar {
  padding: 10px 12px;
  border-bottom: 1px solid var(--hairline);
}
.c-links-row:not(:empty) { margin-top: 10px; }
.c-links-row a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--foreground);
  text-decoration: underline;
  text-decoration-color: var(--border-strong);
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}
.c-links-row a:hover { text-decoration-color: var(--foreground); }
.c-metric-card, .c-card-meta, .c-table, .c-cell-date, .c-stage-row, .c-follow-sub, time {
  font-variant-numeric: tabular-nums;
}

/* Host and status */
.c-host-badge, .c-badge, .c-kbd, .c-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  font: 500 12px/16px var(--font-sans);
}
.c-host-badge {
  max-width: min(180px, 100%);
  gap: 6px;
  padding: 2px 8px;
  color: var(--muted-foreground);
  font-size: 11px;
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 999px;
  transition: color 120ms, border-color 120ms;
  -webkit-app-region: no-drag;
}
.c-host-badge:hover { color: var(--foreground); border-color: var(--border-strong); }
.c-status-dot, .c-badge-dot {
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.c-status-dot { background: color-mix(in srgb, var(--muted-foreground) 65%, transparent); }
.c-badge, .c-badge-neutral {
  position: relative;
  height: 20px;
  min-width: 20px;
  gap: 5px;
  padding-inline: 6px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--badge-bg);
  color: var(--foreground);
  font-size: 11px;
  line-height: 14px;
  font-variant-numeric: tabular-nums;
}
.c-badge svg { width: 12px; height: 12px; flex: none; }
.c-badge-primary { --tone: var(--primary); }
.c-badge-success { --tone: var(--success); }
.c-badge-warning { --tone: var(--warning); }
.c-badge-destructive { --tone: var(--destructive); --ink: var(--destructive-foreground); }
.c-badge-info { --tone: var(--info); }
:is(.c-badge-primary,.c-badge-success,.c-badge-warning,.c-badge-destructive,.c-badge-info) {
  color: var(--ink, var(--tone));
  border-color: transparent;
  background: color-mix(in srgb, var(--tone) var(--badge-tint), transparent);
}

/* Buttons default to compact desktop outline. */
.c-btn, .c-btn-sm {
  position: relative;
  height: 28px;
  gap: 5px;
  padding: 0 10px;
  border: 1px solid var(--input);
  border-radius: var(--control-radius);
  color: var(--foreground);
  background: var(--control-bg);
  box-shadow: var(--control-sheen), var(--shadow-xs);
  font-size: 12px;
  line-height: 16px;
  transition: background-color 120ms, border-color 120ms, color 120ms, scale 120ms;
}
.c-btn-xs { height: 24px; padding-inline: 7px; gap: 4px; font-size: 11.5px; line-height: 15px; }
.c-btn-md { height: 32px; padding-inline: 12px; gap: 7px; font-size: 13px; }
.c-btn-icon-sm { width: 26px; height: 26px; padding: 0; }
.c-btn svg { flex: none; pointer-events: none; width: 14px; height: 14px; margin-inline: -1px; }
:is(.c-btn-xs,.c-btn-icon-sm) svg { width: 13px; height: 13px; margin-inline: 0; }
.c-btn-outline svg { color: var(--muted-foreground); }
.c-btn:hover { background-color: var(--control-hover); border-color: var(--border-strong); }
.c-btn-primary {
  border-color: var(--primary);
  background: var(--primary);
  color: var(--primary-foreground);
  box-shadow: var(--primary-sheen), var(--shadow-xs);
}
.c-btn-primary:hover {
  background: var(--primary-hover);
  border-color: var(--primary-hover);
}
.c-btn-destructive {
  border-color: var(--destructive);
  background: var(--destructive);
  color: #ffffff;
  box-shadow: inset 0 1px rgb(255 255 255 / 16%), var(--shadow-xs);
}
.c-btn-destructive:hover {
  background: color-mix(in srgb, var(--destructive) 88%, var(--background));
  border-color: color-mix(in srgb, var(--destructive) 88%, var(--background));
}
.c-btn-ghost, .c-btn-secondary { border-color: transparent; box-shadow: none; }
.c-btn-ghost { color: var(--muted-foreground); background: transparent; }
.c-btn-ghost:hover { background: var(--accent); border-color: transparent; color: var(--foreground); }
.c-btn-secondary { background: var(--secondary); }
.c-btn-secondary:hover { background: var(--control-hover); border-color: transparent; }
.c-btn-destructive-outline { color: var(--destructive-foreground); }
.c-btn-destructive-outline:hover {
  border-color: color-mix(in srgb, var(--destructive) 36%, transparent);
  background: color-mix(in srgb, var(--destructive) 8%, transparent);
}
.c-btn:is(:active,:disabled) { box-shadow: none; }
.c-btn:active:where(:not([aria-haspopup],:disabled,[aria-disabled="true"])) { scale: .98; }
.c-btn:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

/* Shared monochrome surfaces */
.c-group-card, .c-metric-card {
  position: relative;
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--card-shadow);
}
.c-bar-card {
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
.c-group-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 14px;
}
.c-group-row + .c-group-row {
  border-top: 1px solid var(--hairline);
}

/* Segmented control */
.c-seg-control {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--seg-track);
  border: 1px solid var(--border);
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.c-seg-control::-webkit-scrollbar { display: none; }
.c-seg-item {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted-foreground);
  cursor: pointer;
  white-space: nowrap;
  transition: color 120ms, background-color 120ms, border-color 120ms;
}
.c-seg-item:hover { color: var(--foreground); background: var(--seg-hover); }
.c-seg-item:is([data-active="true"], [aria-pressed="true"]) {
  background: var(--seg-active);
  color: var(--foreground);
  border-color: var(--seg-active-border);
  box-shadow: var(--seg-active-shadow);
}

/* Fields & compact selects */
.c-field {
  display: block;
  min-width: 0;
  width: 100%;
  height: 28px;
  padding: 0 9px;
  font-size: 12px;
  background: var(--field-bg);
  background-clip: padding-box;
  border: 1px solid var(--input);
  border-radius: var(--control-radius);
  color: var(--foreground);
  outline: none;
  box-shadow: var(--shadow-xs);
  transition: box-shadow 120ms, border-color 120ms, background-color 120ms;
}
.c-field::placeholder { color: var(--placeholder); }
.c-field:hover:not(:focus-visible):not(:disabled) { border-color: var(--border-strong); }
.c-field:focus-visible {
  border-color: var(--ring);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--ring) 16%, transparent);
}
select.c-field {
  appearance: none;
  -webkit-appearance: none;
  padding-inline-end: 24px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%238e8e96' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 7px center;
  background-size: 12px 12px;
}
textarea.c-field { height: auto; min-height: 76px; padding-block: 7px; resize: vertical; }
.c-toolbar > .c-field { width: auto; max-width: 100%; }
.c-search-wrap { position: relative; flex: 1 1 180px; min-width: 0; }
.c-search-icon {
  position: absolute;
  inset-inline-start: 9px;
  top: 50%;
  translate: 0 -50%;
  width: 13px;
  height: 13px;
  pointer-events: none;
  color: var(--muted-foreground);
}
.c-search-wrap .c-field { padding-inline-start: 28px; }
.c-label { display: grid; min-width: 0; gap: 5px; font-size: 11.5px; font-weight: 500; color: var(--muted-foreground); }
.c-label .c-field { font-weight: 400; color: var(--foreground); }

/* Dashboard */
.c-card-header {
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--hairline);
}
.c-card-title, .c-empty-title {
  font: 500 13px/18px var(--font-sans);
  letter-spacing: -0.01em;
}
.c-card-meta, .c-metric-detail, .c-follow-sub { font-size: 11px; line-height: 15px; color: var(--muted-foreground); }
.c-metrics-grid, .c-workspace-grid, .c-form-grid { display: grid; gap: 10px; }
.c-metrics-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.c-metric-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 11px 14px;
  overflow-wrap: anywhere;
}
.c-metric-label { font-size: 11px; line-height: 15px; font-weight: 500; color: var(--muted-foreground); }
.c-metric-value {
  margin-top: 4px;
  font-size: 20px;
  font-weight: 600;
  line-height: 24px;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}
.c-metric-detail { margin-top: 3px; }
.c-workspace-grid { grid-template-columns: minmax(0, 1fr) 300px; align-items: start; gap: 16px; }
.c-workspace-grid > *, .c-group-card, .c-form-grid > *, .c-group-row > * { min-width: 0; }
.c-side-stack { gap: 12px; }

/* Tables */
.c-table-wrap { overflow-x: auto; border-radius: inherit; }
.c-table { width: 100%; border-collapse: collapse; font-size: 12.5px; text-align: start; }
.c-table :is(th,td) { text-align: start; vertical-align: middle; padding: 8px 14px; }
.c-table th {
  font-size: 11px;
  font-weight: 500;
  color: var(--muted-foreground);
  white-space: nowrap;
}
.c-table tbody tr + tr { border-block-start: 1px solid var(--hairline); }
.c-table thead { border-bottom: 1px solid var(--border); }
.c-table tbody tr:hover { background: var(--accent); }
.c-company-cell, .c-follow-item, .c-stage-row { display: flex; align-items: center; gap: 10px; }
td.c-company-cell { display: table-cell; }
td.c-company-cell .c-avatar { float: inline-start; margin-inline-end: 10px; }
.c-avatar {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: var(--control-radius);
  object-fit: cover;
  background: var(--muted);
  border: 1px solid var(--border);
  color: var(--foreground);
  font-size: 11.5px;
  font-weight: 600;
}
.c-company-name, .c-role-name { display: block; overflow-wrap: anywhere; }
.c-company-name, .c-follow-title { font-weight: 500; color: var(--foreground); }
.c-role-name, .c-cell-date { font-size: 11.5px; color: var(--muted-foreground); }
.c-cell-date, .c-cell-actions { white-space: nowrap; }
.c-table .c-cell-actions { text-align: end; }
.c-cell-actions .c-btn { vertical-align: middle; }

/* Follow-ups and pipeline */
.c-follow-list, .c-pipeline-list { list-style: none; padding: 0; margin: 0; }
.c-follow-item, .c-stage-row {
  width: 100%;
  padding: 10px 14px;
  font-size: 12.5px;
  text-align: start;
  color: var(--foreground);
  transition: background-color 120ms, color 120ms;
}
.c-follow-list > * + * { border-top: 1px solid var(--hairline); }
.c-follow-main { min-width: 0; flex: 1; }
.c-follow-title, .c-follow-sub { display: block; }
.c-follow-arrow { flex: none; color: var(--muted-foreground); }
.c-follow-item:hover, .c-stage-row:hover { background: var(--accent); }
.c-follow-item:hover .c-follow-arrow { color: var(--foreground); }
.c-pipeline-list { padding: 6px; }
.c-stage-row { flex-wrap: wrap; gap: 6px; justify-content: space-between; padding: 7px 10px; border-radius: 7px; }
.c-stage-label { font-weight: 500; }
.c-stage-count { font-size: 11.5px; font-weight: 500; color: var(--muted-foreground); }
.c-stage-row[aria-pressed="true"] { background: var(--accent); color: var(--foreground); }
.c-stage-row[aria-pressed="true"] .c-stage-count { color: var(--foreground); }
.c-stage-track { display: block; flex: 1 0 100%; height: 4px; overflow: hidden; border-radius: 999px; background: var(--muted); }
.c-stage-fill {
  display: block;
  height: 100%;
  width: var(--progress, 0%);
  max-width: 100%;
  border-radius: inherit;
  background: color-mix(in srgb, var(--foreground) 72%, transparent);
}

/* Feedback */
.c-alert, .c-alert-destructive { --alert: var(--destructive); --alert-text: var(--destructive-foreground); }
.c-alert-info { --alert: var(--info); --alert-text: var(--info); }
.c-alert {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--alert) 28%, transparent);
  background: color-mix(in srgb, var(--alert) 8%, transparent);
  color: var(--alert-text);
  font-size: 12px;
  line-height: 16px;
  overflow-wrap: anywhere;
}
.c-dialog-body .c-alert { margin-top: 10px; }
.c-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 32px 20px;
  text-align: center;
}
.c-empty-state > svg { margin-bottom: 8px; color: var(--muted-foreground); }
.c-empty-state > :is(.c-links-row,.c-btn) { margin-top: 10px; }
.c-empty-desc, .c-dialog-desc { font-size: 12px; line-height: 16px; color: var(--muted-foreground); }
.c-empty-desc { max-width: 24rem; }
.c-kbd {
  pointer-events: none;
  user-select: none;
  height: 19px;
  min-width: 19px;
  gap: 4px;
  padding-inline: 4px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--muted);
  color: var(--muted-foreground);
  font-size: 11px;
}
dialog.c-dialog, .c-toast {
  border: 1px solid var(--border-strong);
  border-radius: 11px;
  background: var(--surface-raised);
  color: var(--foreground);
  box-shadow: var(--shadow-pop);
}
dialog.c-dialog {
  width: min(29rem, 100% - 28px);
  max-height: 88vh;
  padding: 16px;
  margin: auto;
  overflow: auto;
}
dialog.c-dialog[open] { display: flex; flex-direction: column; }
dialog.c-dialog > form { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
dialog.c-dialog::backdrop { background: rgb(0 0 0 / 55%); backdrop-filter: blur(2px); }
.c-dialog-header { display: flex; flex: none; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.c-dialog-header:has(> .c-dialog-desc) { display: grid; grid-template-columns: 1fr auto; gap: 0 12px; }
.c-dialog-header > .c-dialog-desc { grid-column: 1; }
.c-dialog-header > .c-btn { grid-column: 2; grid-row: 1; }
.c-dialog-title { font: 600 13.5px/18px var(--font-sans); letter-spacing: -0.01em; }
.c-dialog-desc { margin-top: 3px; }
.c-dialog-body { min-height: 0; flex: 1 1 auto; overflow-y: auto; padding-inline-end: 2px; }
.c-dialog-footer {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--hairline);
  gap: 8px;
}
.c-form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.c-form-wide { grid-column: 1 / -1; }
.c-toast {
  position: fixed;
  z-index: 60;
  bottom: max(16px, env(safe-area-inset-bottom));
  left: 50%;
  translate: -50% 0;
  width: max-content;
  max-width: min(28rem, 100% - 32px);
  padding: 9px 13px;
  font-size: 12.5px;
  overflow-wrap: anywhere;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
[hidden] { display: none !important; }

@media (max-width: 900px) {
  .c-metrics-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .c-workspace-grid { grid-template-columns: minmax(0, 1fr); }
  .c-container { gap: 14px; padding: 14px 16px 28px; }
}
@media (max-width: 640px) {
  .c-header { padding-inline: 12px; gap: 8px; }
  .c-header-left { gap: 6px; }
  .c-host-badge { max-width: min(160px, 100%); }
  .c-seg-item { padding: 0 7px; font-size: 11.5px; }
  .c-container { padding: 12px 12px 24px; gap: 12px; }
  .c-group-row { flex-wrap: wrap; gap: 8px; padding: 10px 12px; }
  .c-metrics-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .c-metric-card { padding: 10px 12px; }
  .c-metric-value { font-size: 18px; line-height: 22px; }
  .c-form-grid { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .c-search-wrap { flex-basis: 100%; }
  .c-table :is(th,td) { padding: 8px 10px; }
}
@keyframes c-fade { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: no-preference) {
  dialog.c-dialog[open], .c-toast { animation: c-fade 100ms ease-out both; }
}
@media (prefers-reduced-motion: reduce) {
  .c-app *, .c-dialog * { transition: none !important; }
  .c-btn:active { scale: 1; }
}
`;
