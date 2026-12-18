import { z } from 'zod';

/** Built-in loopback MCP server key exposed to agents and work/personal chats. */
export const MINI_APPS_MCP_KEY = 'conductor_apps';

export const MINI_APPS_MCP_TOOLS = [
  'mini_app_list',
  'mini_app_create',
  'mini_app_get',
  'mini_app_update_files',
  'mini_app_read_data',
  'mini_app_update_data',
  'mini_app_interact',
  'mini_app_screenshot',
  'mini_app_delete',
] as const;

export type MiniAppMcpToolName = (typeof MINI_APPS_MCP_TOOLS)[number];

export const MINI_APP_TEMPLATES = ['blank', 'job-tracker', 'analytics-dashboard'] as const;
export type MiniAppTemplate = (typeof MINI_APP_TEMPLATES)[number];

export const MiniAppTemplateSchema = z.enum(MINI_APP_TEMPLATES);

export interface MiniAppSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly template: MiniAppTemplate;
  readonly workspaceId: string | null;
  readonly url: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MiniAppFile {
  readonly path: string;
  readonly content: string;
}

export interface MiniAppDetail extends MiniAppSummary {
  readonly files: readonly MiniAppFile[];
  readonly data: Record<string, unknown>;
}

export type MiniAppAction =
  | { readonly type: 'click'; readonly selector: string }
  | { readonly type: 'fill'; readonly selector: string; readonly value: string }
  | { readonly type: 'select'; readonly selector: string; readonly value: string }
  | { readonly type: 'wait'; readonly ms: number }
  | { readonly type: 'eval'; readonly script: string };

export interface MiniAppActionResult {
  readonly index: number;
  readonly type: MiniAppAction['type'];
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

export interface MiniAppInteractResult {
  readonly appId: string;
  readonly url: string;
  readonly title: string;
  readonly domText: string;
  readonly consoleErrors: readonly string[];
  readonly actionResults: readonly MiniAppActionResult[];
  readonly screenshotPath?: string;
  readonly screenshotDataUrl?: string;
}

export interface MiniAppScreenshotResult {
  readonly appId: string;
  readonly url: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly screenshotPath: string;
  readonly screenshotDataUrl: string;
  readonly consoleErrors: readonly string[];
}

export interface MiniAppChangedEvent {
  readonly kind: 'created' | 'updated' | 'files_updated' | 'data_updated' | 'deleted';
  readonly appId: string;
  readonly app?: MiniAppSummary;
}

const MiniAppIdSchema = z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9_-]+$/);

const MiniAppActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), selector: z.string().min(1).max(500) }),
  z.object({ type: z.literal('fill'), selector: z.string().min(1).max(500), value: z.string().max(20_000) }),
  z.object({ type: z.literal('select'), selector: z.string().min(1).max(500), value: z.string().max(1000) }),
  z.object({ type: z.literal('wait'), ms: z.number().int().min(0).max(15_000) }),
  z.object({ type: z.literal('eval'), script: z.string().min(1).max(20_000) }),
]);

export const MiniAppListRequest = z.void();

export const MiniAppGetRequest = z.object({
  id: MiniAppIdSchema,
});

export const MiniAppCreateRequest = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  icon: z.string().trim().max(40).optional(),
  template: MiniAppTemplateSchema.optional(),
  workspaceId: z.string().uuid().nullable().optional(),
  files: z.array(z.object({
    path: z.string().trim().min(1).max(240),
    content: z.string().max(500_000),
  })).max(50).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const MiniAppUpdateMetaRequest = z.object({
  id: MiniAppIdSchema,
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional(),
  icon: z.string().trim().max(40).optional(),
});

export const MiniAppUpdateFilesRequest = z.object({
  id: MiniAppIdSchema,
  files: z.array(z.object({
    path: z.string().trim().min(1).max(240),
    content: z.string().max(500_000),
  })).max(50).optional(),
  deletePaths: z.array(z.string().trim().min(1).max(240)).max(50).optional(),
});

export const MiniAppUpdateDataRequest = z.object({
  id: MiniAppIdSchema,
  mode: z.enum(['replace', 'patch']).default('patch'),
  data: z.record(z.string(), z.unknown()),
});

export const MiniAppDeleteRequest = z.object({
  id: MiniAppIdSchema,
});

export const MiniAppScreenshotRequest = z.object({
  id: MiniAppIdSchema,
  width: z.number().int().min(320).max(2560).optional(),
  height: z.number().int().min(240).max(2560).optional(),
  waitMs: z.number().int().min(0).max(15_000).optional(),
});

export const MiniAppInteractRequest = z.object({
  id: MiniAppIdSchema,
  actions: z.array(MiniAppActionSchema).max(40),
  width: z.number().int().min(320).max(2560).optional(),
  height: z.number().int().min(240).max(2560).optional(),
  screenshot: z.boolean().optional(),
});

export const MINI_APPS_SCHEMAS = {
  'miniApps.list': MiniAppListRequest,
  'miniApps.get': MiniAppGetRequest,
  'miniApps.create': MiniAppCreateRequest,
  'miniApps.updateMeta': MiniAppUpdateMetaRequest,
  'miniApps.updateFiles': MiniAppUpdateFilesRequest,
  'miniApps.updateData': MiniAppUpdateDataRequest,
  'miniApps.delete': MiniAppDeleteRequest,
  'miniApps.screenshot': MiniAppScreenshotRequest,
  'miniApps.interact': MiniAppInteractRequest,
} as const;

export function miniAppsGuidance(): string {
  return [
    '## Conductor Mini Apps (`conductor_apps`)',
    'You have access to Conductor Mini Apps — interactive local web apps (dashboards, job trackers, analytics views, internal tools) that live inside Conductor and stay synced in real time with the user.',
    '- Use `mini_app_list` and `mini_app_get` to discover existing mini apps, their files (`index.html`, `styles.css`, `app.js`), and live JSON data.',
    '- Use `mini_app_create` to build a new mini app from scratch (passing `files` and optional initial `data`) or from a starter template (`job-tracker`, `analytics-dashboard`, `blank`).',
    '- Mini apps automatically load `/sdk/conductor-app.js` which exposes `window.conductorApp` (`getData()`, `setData(obj)`, `patchData(obj)`, `onDataChange(cb)`, `onReload(cb)`) backed by Conductor\'s live data API & SSE stream.',
    '- Include `<link rel="stylesheet" href="/sdk/conductor-ui.css">` to style Mini Apps with Conductor\'s native light/dark design tokens and UI primitives (`.c-app`, `.c-header`, `.c-container`, `.c-metrics-grid`, `.c-metric-card`, `.c-group-card`, `.c-btn`, `.c-badge`, `.c-seg-control`, `.c-field`, `.c-table`, `.c-dialog`, `.c-alert`, `.c-toast`; toggle `.dark` on `<html>` for dark mode).',
    '- Use `mini_app_update_files` to edit UI/code and `mini_app_read_data` / `mini_app_update_data` to read or mutate the app\'s live JSON state without rewriting UI code.',
    '- After building or modifying a mini app, ALWAYS verify it works by calling `mini_app_interact` (clicking/filling/checking DOM & consoleErrors) and/or `mini_app_screenshot`, and include the saved verification screenshot file path in your reply as a clickable Markdown `file://` link (and image when supported).',
  ].join('\n');
}
