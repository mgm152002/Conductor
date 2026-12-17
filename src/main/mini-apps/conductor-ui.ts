/**
 * Shared Conductor Mini App UI Kit stylesheet served at `/sdk/conductor-ui.css`.
 * Mirrors Conductor's light/dark design tokens and core UI primitives.
 */
export const CONDUCTOR_UI_CSS = `/* Conductor Mini App UI Kit. Apply .dark to the document element for dark mode. */
:root {
  color-scheme: light;
  --shadow-xs: 0 1px 2px rgb(0 0 0 / 5%);
  --font-sans: -apple-system, BlinkMacSystemFont, 'Inter Variable', 'Segoe UI', system-ui, sans-serif;
  --background: #fcfcfd;
  --foreground: #18181b;
  --card: #ffffff;
  --surface-raised: #ffffff;
  --muted: #f4f4f5;
  --muted-foreground: #71717a;
  --accent: #f4f4f5;
  --border: #e4e4e7;
  --border-strong: #d4d4d8;
  --input: #d4d4d8;
  --primary: oklch(0.488 0.217 264);
  --primary-foreground: #ffffff;
  --ring: oklch(0.488 0.217 264);
  --message: #f4f4f5;
  --message-foreground: #18181b;
  --destructive: oklch(57.7% 0.245 27.325);
  --destructive-foreground: oklch(50.5% 0.213 27.518);
  --success: oklch(59.6% 0.145 163.225);
  --warning: oklch(66.6% 0.179 58.318);
  --info: oklch(54.6% 0.245 262.881);
  --rail: #fafafa;
  --sidebar: #fafafa;
  --sidebar-foreground: #18181b;
  --sidebar-muted-foreground: #71717a;
  --sidebar-border: #e4e4e7;
  --sidebar-row-hover: #f0f0f2;
  --sidebar-row-active: #e9e9ec;
  --code: #f4f4f5;
  --scrollbar-thumb: rgb(0 0 0 / 14%);
  --scrollbar-thumb-hover: rgb(0 0 0 / 26%);
  --shadow-composer-color: rgb(0 0 0 / 10%);
  --shadow-hard-color: transparent;
  --shadow-pop: 0 1px 2px rgb(0 0 0 / 5%), 0 10px 30px -10px rgb(0 0 0 / 18%);
  --shadow-lift: none;
  --popover: #ffffff;
  --chrome: var(--background);
  --secondary: #fafafa;
  --placeholder: var(--muted-foreground);
  --icon-muted: var(--muted-foreground);
  --accent-foreground: var(--foreground);
  --error-surface: color-mix(in srgb, var(--destructive) 8%, transparent);
  --warning-surface: color-mix(in srgb, var(--warning) 8%, transparent);
  --sidebar-control-surface: #f4f4f5;
  --toolbar: var(--background);
  --toolbar-border: var(--border);
  --toolbar-control: var(--popover);
  --toolbar-control-hover: var(--accent);
  --control-radius: 0.5rem;
  --chat-max: 46rem;
  --topbar-height: 52px;
  --bar-height: 52px;
  --header-height: 52px;
  --sidebar-icon-color: color-mix(in srgb, var(--sidebar-muted-foreground) 85%, var(--sidebar));
}

.dark {
  color-scheme: dark;
  /* Standalone equivalents for overlay and secondary theme roles. */
  --popover: var(--surface-raised);
  --secondary: var(--surface-raised);
  --placeholder: var(--muted-foreground);
  --chrome: var(--background);
  --accent-foreground: var(--foreground);
  --icon-muted: var(--muted-foreground);
  --error-surface: color-mix(in srgb, var(--destructive) 8%, transparent);
  --warning-surface: color-mix(in srgb, var(--warning) 8%, transparent);
  --toolbar: var(--background);
  --toolbar-border: var(--border);
  --toolbar-control: var(--popover);
  --toolbar-control-hover: var(--accent);
  --background: #000000;
  --foreground: #f1f3f7;
  --card: #0b0b0c;
  --surface-raised: #141416;
  --muted: rgb(255 255 255 / 4%);
  --muted-foreground: #a1a1aa;
  --accent: rgb(255 255 255 / 6%);
  --border: rgb(255 255 255 / 8%);
  --border-strong: rgb(255 255 255 / 14%);
  --input: rgb(255 255 255 / 13%);
  --primary: oklch(0.6 0.2 264);
  --primary-foreground: #ffffff;
  --ring: oklch(0.6 0.2 264);
  --message: #18181b;
  --message-foreground: #f1f3f7;
  --destructive: oklch(63.7% 0.237 25.331);
  --destructive-foreground: oklch(70.4% 0.191 22.216);
  --success: oklch(76.5% 0.177 163.223);
  --warning: oklch(82.8% 0.189 84.429);
  --info: oklch(70.7% 0.165 254.624);
  --rail: #0a0a0a;
  --sidebar: #0a0a0a;
  --sidebar-foreground: #f1f3f7;
  --sidebar-muted-foreground: #8e8e96;
  --sidebar-border: rgb(255 255 255 / 7%);
  --sidebar-row-hover: rgb(255 255 255 / 5%);
  --sidebar-row-active: rgb(255 255 255 / 9%);
  --code: rgb(255 255 255 / 4%);
  --scrollbar-thumb: rgb(255 255 255 / 14%);
  --scrollbar-thumb-hover: rgb(255 255 255 / 26%);
  --shadow-composer-color: rgb(0 0 0 / 70%);
  --shadow-pop: 0 0 0 1px rgb(255 255 255 / 7%), 0 16px 40px -12px rgb(0 0 0 / 80%);
  --shadow-lift: none;
}

/* Shell and control defaults */
*, *::before, *::after { box-sizing: border-box; }
html, body, #root { height: 100%; margin: 0; }
body, .c-app {
  background: var(--background);
  color: var(--foreground);
  font: 14px/1.5 var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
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
  opacity: .64;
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
  padding-inline: 20px;
  gap: 12px;
  border-bottom: 1px solid var(--border);
}
.c-header-left { flex: 1; gap: 10px; }
.c-header-left > svg { flex: none; color: var(--muted-foreground); }
.c-screen-title { font: 500 13px/1.5 var(--font-sans); }
.c-screen-title, .c-host-badge span, .c-follow-title, .c-follow-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.c-header-actions { flex: none; gap: 6px; max-width: 65%; overflow-x: auto; }
.c-scroll { min-height: 0; flex: 1; overflow: auto; }
.c-container { width: 100%; max-width: 1140px; margin-inline: auto; gap: 24px; padding: 24px 24px 48px; }
.c-toolbar, .c-links-row { flex-wrap: wrap; gap: 8px; }
.c-group-card > .c-toolbar {
  padding: 12px 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
}
.c-links-row:not(:empty) { margin-top: 12px; }
.c-links-row a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--primary);
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}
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
  background: color-mix(in srgb, var(--card) 50%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  border-radius: 999px;
  transition: color 150ms, border-color 150ms;
  -webkit-app-region: no-drag;
}
.c-host-badge:hover { color: var(--foreground); border-color: var(--border); }
.c-status-dot, .c-badge-dot {
  display: inline-block;
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.c-status-dot { background: color-mix(in srgb, var(--muted-foreground) 60%, transparent); }
.c-badge, .c-badge-neutral {
  position: relative;
  height: 20px;
  min-width: 20px;
  gap: 5px;
  padding-inline: 6px;
  border: 1px solid var(--input);
  border-radius: 5px;
  background: var(--background);
  color: var(--foreground);
  font-variant-numeric: tabular-nums;
}
.dark :where(.c-badge,.c-badge-neutral) { background: color-mix(in srgb, var(--input) 32%, transparent); }
.c-badge svg { width: 12px; height: 12px; flex: none; }
.c-badge-primary { --tone: var(--primary); --tint: 10%; }
.c-badge-success { --tone: var(--success); }
.c-badge-warning { --tone: var(--warning); }
.c-badge-destructive { --tone: var(--destructive); --ink: var(--destructive-foreground); }
.c-badge-info { --tone: var(--info); }
:is(.c-badge-primary,.c-badge-success,.c-badge-warning,.c-badge-destructive,.c-badge-info) {
  color: var(--ink, var(--tone));
  border-color: transparent;
  background: color-mix(in srgb, var(--tone) var(--tint, 8%), transparent);
}
.dark .c-badge { --tint: 16%; }

/* Buttons default to small outline. */
.c-btn, .c-btn-sm {
  position: relative;
  height: 28px;
  gap: 6px;
  padding: 0 9px;
  border: 1px solid var(--input);
  border-radius: var(--control-radius);
  color: var(--foreground);
  background: var(--popover) padding-box;
  box-shadow: var(--shadow-xs);
  font-size: 13px;
  line-height: 20px;
  transition: box-shadow 150ms, scale 150ms, background-color 150ms, color 150ms;
}
.c-btn-xs { height: 24px; padding-inline: 7px; gap: 4px; font-size: 12px; line-height: 16px; }
.c-btn-md { height: 32px; padding-inline: 11px; gap: 8px; }
.c-btn-icon-sm { width: 28px; height: 28px; padding: 0; }
.c-btn svg { flex: none; pointer-events: none; width: 15px; height: 15px; margin-inline: -2px; }
:is(.c-btn-xs,.c-btn-icon-sm) svg { width: 14px; height: 14px; margin-inline: 0; }
.c-btn-outline svg { color: var(--muted-foreground); }
.c-btn:hover { background-color: color-mix(in srgb, var(--accent) 50%, transparent); }
.dark :where(.c-btn) { background: color-mix(in srgb, var(--input) 32%, transparent); }
:where(.dark) .c-btn:hover { background-color: color-mix(in srgb, var(--input) 64%, transparent); }
.c-btn-outline:where(:enabled:not(:active))::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: calc(var(--control-radius) - 1px);
  box-shadow: 0 1px rgb(0 0 0 / 4%);
}
.dark .c-btn-outline::before { box-shadow: 0 -1px rgb(255 255 255 / 6%); }
.c-btn-primary { --action: var(--primary); }
.c-btn-destructive { --action: var(--destructive); }
.c-btn-primary, .c-btn-destructive {
  border-color: var(--action);
  background: var(--action);
  color: var(--primary-foreground);
  box-shadow: inset 0 1px rgb(255 255 255 / 16%), 0 1px 2px color-mix(in srgb, var(--action) 24%, transparent);
}
:is(.c-btn-primary,.c-btn-destructive):hover { background-color: color-mix(in srgb, var(--action) 90%, transparent); }
.c-btn-ghost, .c-btn-secondary { border-color: transparent; box-shadow: none; }
.c-btn-ghost { color: var(--muted-foreground); background: transparent; }
.c-btn-ghost:hover { background: var(--accent); color: var(--foreground); }
.c-btn-secondary { background: var(--secondary); }
.c-btn-secondary:hover { background: color-mix(in srgb, var(--secondary) 90%, transparent); }
.c-btn-secondary:active { background: color-mix(in srgb, var(--secondary) 80%, transparent); }
.c-btn-destructive-outline { color: var(--destructive-foreground); }
.c-btn-destructive-outline:hover {
  border-color: color-mix(in srgb, var(--destructive) 32%, transparent);
  background: color-mix(in srgb, var(--destructive) 4%, transparent);
}
.c-btn:is(:active,:disabled) { box-shadow: none; }
.c-btn-primary:active { box-shadow: inset 0 1px rgb(0 0 0 / 8%); }
.c-btn:active:where(:not([aria-haspopup],:disabled,[aria-disabled="true"])) { scale: .97; }
.c-btn:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -3px;
  box-shadow: inset 0 0 0 1px var(--background);
}

/* Shared surfaces */
.c-group-card, .c-metric-card {
  position: relative;
  background: color-mix(in srgb, var(--card) 40%, transparent);
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  border-radius: 0.75rem;
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 5%);
}
/* Conversation bars (thread environment, pinned plan, diagnostics): one
   step brighter than a card so they read as chrome, not as a message. */
.c-bar-card {
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  overflow: hidden;
}
/* SettingsRow: px-4 py-3, rows split by border-border/50. */
.c-group-row {
  display: flex;
  align-items: center;
  gap: 2rem;
  padding: 0.75rem 1rem;
}
.c-group-row + .c-group-row {
  border-top: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
}
/* Segmented ToggleGroup: bg-input/40 p-0.5, pressed item on bg-background. */
.c-seg-control {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--input) 40%, transparent);
}
.c-seg-item {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  height: 1.75rem;
  padding: 0 0.625rem;
  border-radius: 0.375rem;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--muted-foreground);
  cursor: pointer;
  white-space: nowrap;
  transition: color 120ms, background-color 120ms;
}
.c-seg-item:hover { color: var(--foreground); background: color-mix(in srgb, var(--background) 55%, transparent); }
.c-seg-item:is([data-active="true"], [aria-pressed="true"]) {
  background: var(--background);
  color: var(--foreground);
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 10%);
}
.dark .c-seg-item:hover { background: color-mix(in srgb, var(--input) 32%, transparent); }
.dark .c-seg-item:is([data-active="true"], [aria-pressed="true"]) { background: color-mix(in srgb, var(--input) 72%, transparent); }
/* Input: border-input bg-background rounded-lg shadow-xs/5, a 3px ring on focus. */
.c-field {
  background: var(--background);
  background-clip: padding-box;
  border: 1px solid var(--input);
  border-radius: 0.5rem;
  color: var(--foreground);
  outline: none;
  box-shadow: 0 1px 2px 0 rgb(0 0 0 / 5%);
  transition: box-shadow 120ms, border-color 120ms;
}
.c-field::placeholder { color: var(--placeholder); }
.c-field:focus-visible {
  border-color: var(--ring);
  box-shadow: inset 0 0 0 3px color-mix(in srgb, var(--ring) 24%, transparent);
}
.dark .c-field { background: color-mix(in srgb, var(--input) 32%, transparent); }

.c-seg-control { max-width: 100%; overflow-x: auto; }
.c-field { display: block; min-width: 0; width: 100%; height: 32px; padding: 0 10px; font-size: 13px; }
textarea.c-field { height: auto; min-height: 88px; padding-block: 8px; resize: vertical; }
.c-toolbar > .c-field { width: auto; max-width: 100%; }
.c-search-wrap { position: relative; flex: 1 1 200px; min-width: 0; }
.c-search-icon {
  position: absolute;
  inset-inline-start: 10px;
  top: 50%;
  translate: 0 -50%;
  width: 15px;
  height: 15px;
  pointer-events: none;
  color: var(--muted-foreground);
}
.c-search-wrap .c-field { padding-inline-start: 32px; }
.c-label { display: grid; min-width: 0; gap: 6px; font-size: 12px; font-weight: 500; }
.c-label .c-field { font-weight: 400; }

/* Dashboard */
.c-card-header {
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
}
.c-card-title, .c-empty-title { font: 500 14px/20px var(--font-sans); }
.c-card-meta, .c-metric-detail, .c-follow-sub { font-size: 11px; line-height: 16px; color: var(--muted-foreground); }
.c-metrics-grid, .c-workspace-grid, .c-form-grid { display: grid; gap: 12px; }
.c-metrics-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.c-metric-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 14px 16px;
  overflow-wrap: anywhere;
}
.c-metric-label { font-size: 12px; line-height: 16px; font-weight: 500; color: var(--muted-foreground); }
.c-metric-value { margin-top: 4px; font-size: 20px; font-weight: 600; line-height: 28px; font-variant-numeric: tabular-nums; }
.c-metric-detail { margin-top: 2px; }
.c-workspace-grid { grid-template-columns: minmax(0, 1fr) 320px; align-items: start; gap: 20px; }
.c-workspace-grid > *, .c-group-card, .c-form-grid > *, .c-group-row > * { min-width: 0; }
.c-side-stack { gap: 16px; }

/* Tables scroll independently inside the main column. */
.c-table-wrap { overflow-x: auto; border-radius: inherit; }
.c-table { width: 100%; border-collapse: collapse; font-size: 13px; text-align: start; }
.c-table :is(th,td) { text-align: start; vertical-align: middle; padding: 10px 16px; }
.c-table th { font-size: 12px; font-weight: 500; color: var(--muted-foreground); white-space: nowrap; }
.c-table tbody tr + tr { border-block-start: 1px solid color-mix(in srgb, var(--border) 50%, transparent); }
.c-table thead { border-bottom: 1px solid var(--border); }
.c-table tbody tr:hover { background: var(--muted); }
.c-company-cell, .c-follow-item, .c-stage-row { display: flex; align-items: center; gap: 10px; }
td.c-company-cell { display: table-cell; }
td.c-company-cell .c-avatar { float: inline-start; margin-inline-end: 10px; }
.c-avatar {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: var(--control-radius);
  object-fit: cover;
  background: var(--muted);
  border: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  color: var(--foreground);
  font-size: 12px;
  font-weight: 600;
}
.c-company-name, .c-role-name { display: block; overflow-wrap: anywhere; }
.c-company-name, .c-follow-title { font-weight: 500; }
.c-role-name, .c-cell-date { font-size: 12px; color: var(--muted-foreground); }
.c-cell-date, .c-cell-actions { white-space: nowrap; }
.c-table .c-cell-actions { text-align: end; }
.c-cell-actions .c-btn { vertical-align: middle; }

/* Follow-ups and pipeline. Set each fill's width or --progress to a percentage. */
.c-follow-list, .c-pipeline-list { list-style: none; padding: 0; margin: 0; }
.c-follow-item, .c-stage-row {
  width: 100%;
  padding: 12px 16px;
  font-size: 13px;
  text-align: start;
  color: var(--foreground);
  transition: background-color 120ms, color 120ms;
}
.c-follow-list > * + * { border-top: 1px solid color-mix(in srgb, var(--border) 50%, transparent); }
.c-follow-main { min-width: 0; flex: 1; }
.c-follow-title, .c-follow-sub { display: block; }
.c-follow-arrow { flex: none; color: var(--muted-foreground); }
.c-follow-item:hover, .c-stage-row:hover { background: var(--accent); }
.c-follow-item:hover .c-follow-arrow { color: var(--foreground); }
.c-pipeline-list { padding: 6px; }
.c-stage-row { flex-wrap: wrap; gap: 6px; justify-content: space-between; padding: 8px 10px; border-radius: 8px; }
.c-stage-label { font-weight: 500; }
.c-stage-count { font-size: 12px; font-weight: 500; color: var(--muted-foreground); }
.c-stage-row[aria-pressed="true"] { background: color-mix(in srgb, var(--primary) 10%, transparent); color: var(--primary); }
.c-stage-row[aria-pressed="true"] .c-stage-count { color: var(--primary); }
.c-stage-track { display: block; flex: 1 0 100%; height: 6px; overflow: hidden; border-radius: 999px; background: var(--muted); }
.c-stage-fill { display: block; height: 100%; width: var(--progress, 0%); max-width: 100%; border-radius: inherit; background: var(--primary); }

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
  border: 1px solid color-mix(in srgb, var(--alert) 25%, transparent);
  background: color-mix(in srgb, var(--alert) 6%, transparent);
  color: var(--alert-text);
  font-size: 12px;
  line-height: 16px;
  overflow-wrap: anywhere;
}
.c-dialog-body .c-alert { margin-top: 12px; }
.c-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 36px 24px;
  text-align: center;
}
.c-empty-state > svg { margin-bottom: 8px; color: var(--muted-foreground); }
.c-empty-state > :is(.c-links-row,.c-btn) { margin-top: 12px; }
.c-empty-desc, .c-dialog-desc { font-size: 12px; line-height: 16px; color: var(--muted-foreground); }
.c-empty-desc { max-width: 24rem; }
.c-kbd {
  pointer-events: none;
  user-select: none;
  height: 20px;
  min-width: 20px;
  gap: 4px;
  padding-inline: 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--foreground) 7%, transparent);
  color: var(--muted-foreground);
}
dialog.c-dialog, .c-toast {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface-raised);
  color: var(--foreground);
  box-shadow: var(--shadow-pop);
}
dialog.c-dialog {
  width: min(30rem, 100% - 32px);
  max-height: 88vh;
  padding: 16px;
  margin: auto;
  overflow: auto;
}
dialog.c-dialog[open] { display: flex; flex-direction: column; }
dialog.c-dialog > form { display: flex; flex-direction: column; min-height: 0; flex: 1 1 auto; }
dialog.c-dialog::backdrop { background: rgb(0 0 0 / 40%); }
.c-dialog-header { display: flex; flex: none; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 12px; }
.c-dialog-header:has(> .c-dialog-desc) { display: grid; grid-template-columns: 1fr auto; gap: 0 16px; }
.c-dialog-header > .c-dialog-desc { grid-column: 1; }
.c-dialog-header > .c-btn { grid-column: 2; grid-row: 1; }
.c-dialog-title { font: 600 14px/20px var(--font-sans); }
.c-dialog-desc { margin-top: 4px; }
.c-dialog-body { min-height: 0; flex: 1 1 auto; overflow-y: auto; padding-inline-end: 2px; }
.c-dialog-footer { flex: none; display: flex; flex-wrap: wrap; justify-content: flex-end; margin-top: 16px; gap: 8px; }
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
  padding: 10px 14px;
  font-size: 13px;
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
  .c-container { gap: 20px; padding-inline: 20px; }
}
@media (max-width: 600px) {
  .c-header { padding-inline: 12px; gap: 8px; }
  .c-header-left { gap: 6px; }
  .c-host-badge { max-width: 45%; }
  .c-container { padding: 16px 12px 32px; gap: 16px; }
  .c-group-row { flex-wrap: wrap; gap: 8px; padding: 12px; }
  .c-metrics-grid, .c-form-grid { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .c-search-wrap { flex-basis: 100%; }
  .c-table :is(th,td) { padding: 8px; }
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
