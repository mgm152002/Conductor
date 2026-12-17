import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MiniAppDetail } from '@shared/mini-apps';
import { MiniAppMcpServer } from '@main/mini-apps/mini-app-mcp';
import type { MiniAppRunner, MiniAppServiceHandle } from '@main/mini-apps/mini-app-runner';

function makeService(): MiniAppServiceHandle {
  const apps = new Map<string, MiniAppDetail>();
  const baseUrl = 'http://127.0.0.1:3000';
  const get = (id: string): MiniAppDetail => {
    const app = apps.get(id);
    if (!app) throw new Error(`Unknown Mini App: ${id}`);
    return app;
  };

  return {
    baseUrl,
    get,
    list: () => Array.from(apps.values(), ({ files: _files, data: _data, ...summary }) => summary),
    create: ({ name, description = '', icon = '', template = 'blank', workspaceId = null, files = [], data = {} }) => {
      const id = `app-${apps.size + 1}`;
      const now = new Date().toISOString();
      const app = { id, name, description, icon, template, workspaceId, files, data, url: `${baseUrl}/apps/${id}/`, createdAt: now, updatedAt: now };
      apps.set(id, app);
      return app;
    },
    updateMeta: ({ id, ...meta }) => {
      const app = { ...get(id), ...meta };
      apps.set(id, app);
      return app;
    },
    updateFiles: ({ id, files = [], deletePaths = [] }) => {
      const existing = get(id);
      const updated = new Map(existing.files.map((file) => [file.path, file]));
      for (const path of deletePaths) updated.delete(path);
      for (const file of files) updated.set(file.path, file);
      const app = { ...existing, files: [...updated.values()] };
      apps.set(id, app);
      return app;
    },
    readData: (id, path) => path === undefined ? get(id).data : get(id).data[path],
    updateData: ({ id, mode, data }) => {
      const app = get(id);
      const updated = mode === 'patch' ? { ...app.data, ...data } : data;
      apps.set(id, { ...app, data: updated });
      return updated;
    },
    delete: (id) => ({ id, deleted: apps.delete(id) }),
    screenshotsDir: (id) => `/tmp/mini-apps/${id}`,
  };
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jOSsAAAAASUVORK5CYII=';
const imageBlock = { type: 'image', data: png, mimeType: 'image/png' } as const;

function mockScreenshot(screenshotsDir: string) {
  return {
    screenshotPath: `${screenshotsDir}/verify.png`,
    screenshotDataUrl: `data:image/png;base64,${png}`,
  };
}

function makeRunner() {
  return {
    interact: vi.fn<MiniAppRunner['interact']>(async ({ appId, url, actions, screenshotsDir, screenshot }) => ({
      appId, url, title: 'Tracker', domText: 'Ready', consoleErrors: [],
      actionResults: actions.map(({ type }, index) => ({ index, type, ok: true })),
      ...(screenshot ? mockScreenshot(screenshotsDir) : {}),
    })),
    screenshot: vi.fn<MiniAppRunner['screenshot']>(async ({ appId, url, screenshotsDir, width = 1280, height = 800 }) => ({
      appId, url, title: 'Tracker', consoleErrors: [], width, height, ...mockScreenshot(screenshotsDir),
    })),
  };
}

interface ToolResult {
  content: Array<{ type: 'text'; text: string } | typeof imageBlock>;
  isError?: boolean;
}

function toolText(result: ToolResult): unknown {
  const firstBlock = result.content[0];
  if (firstBlock?.type !== 'text') throw new Error('Expected a text block');
  return JSON.parse(firstBlock.text) as unknown;
}

describe('MiniAppMcpServer', () => {
  let service: MiniAppServiceHandle;
  let server: MiniAppMcpServer;
  let runner: ReturnType<typeof makeRunner>;
  let config: Awaited<ReturnType<MiniAppMcpServer['start']>>;

  beforeEach(async () => {
    service = makeService();
    runner = makeRunner();
    server = new MiniAppMcpServer({ service, runner });
    config = await server.start();
  });
  afterEach(async () => {
    await server.close();
  });

  function post(method: string, params?: object, headers = config.headers, id?: number | null) {
    return fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: id === null ? undefined : (id ?? 1), method, params }),
    });
  }

  async function rpc(method: string, params?: object): Promise<unknown> {
    const response = await post(method, params);
    expect(response.status).toBe(200);
    const body = await response.json() as { jsonrpc: string; id: number; result: unknown; error?: unknown };
    expect(body).toMatchObject({ jsonrpc: '2.0', id: 1 });
    expect(body.error).toBeUndefined();
    return body.result;
  }

  async function call(name: string, args: object = {}): Promise<ToolResult> {
    return await rpc('tools/call', { name, arguments: args }) as ToolResult;
  }

  it('initializes over loopback, accepts notifications, and responds to ping', async () => {
    expect(server.getServerConfig()).toEqual(config);
    expect(await server.start()).toEqual(config);
    expect(config.key).toBe('conductor_apps');
    expect(config.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(config.headers['Authorization']).toMatch(/^Bearer [0-9a-f]{48}$/);
    expect(await rpc('initialize', { protocolVersion: '2025-11-25' })).toEqual({
      protocolVersion: '2025-11-25', capabilities: { tools: {} },
      serverInfo: { name: 'conductor_apps', version: '0.1.0' },
    });
    expect((await post('notifications/initialized', undefined, config.headers, null)).status).toBe(202);
    expect(await rpc('ping')).toEqual({});
  });

  it('lists all nine tools and their input schemas', async () => {
    const expectedTools = [
      'mini_app_list', 'mini_app_create', 'mini_app_get', 'mini_app_update_files', 'mini_app_read_data',
      'mini_app_update_data', 'mini_app_interact', 'mini_app_screenshot', 'mini_app_delete',
    ];
    const result = await rpc('tools/list') as { tools: Array<{ name: string; inputSchema: object }> };
    expect(config.tools).toEqual(expectedTools);
    expect(result.tools.map(({ name }) => name)).toEqual(expectedTools);
    expect(result.tools.every(({ inputSchema }) => 'type' in inputSchema && inputSchema.type === 'object')).toBe(true);
    expect(result.tools.find(({ name }) => name === 'mini_app_interact')?.inputSchema).toMatchObject({
      required: ['id', 'actions'],
    });
  });

  it('rejects a missing or incorrect bearer token', async () => {
    expect((await post('ping', undefined, {})).status).toBe(401);
    expect((await post('ping', undefined, { Authorization: 'Bearer invalid' })).status).toBe(401);
  });

  it('creates, lists, and retrieves a Mini App with optional files', async () => {
    const files = [{ path: 'index.html', content: '<h1>Tracker</h1>' }];
    const data = { jobs: [] };
    const created = toolText(await call('mini_app_create', { name: 'Tracker', template: 'job-tracker', files, data }));
    expect(created).toMatchObject({ id: 'app-1', name: 'Tracker', template: 'job-tracker', files, data });
    expect(toolText(await call('mini_app_list'))).toEqual([expect.objectContaining({ id: 'app-1', name: 'Tracker' })]);
    const details = toolText(await call('mini_app_get', { id: 'app-1' }));
    expect(details).toMatchObject({ name: 'Tracker', data });
    expect(details).not.toHaveProperty('files');
    expect(toolText(await call('mini_app_get', { id: 'app-1', includeFiles: true }))).toEqual(created);
  });

  it('writes and deletes Mini App files', async () => {
    const { id } = service.create({ name: 'Tracker', files: [{ path: 'old.html', content: 'old' }] });
    const files = [{ path: 'index.html', content: '<h1>Updated</h1>' }];
    const result = await call('mini_app_update_files', { id, files, deletePaths: ['old.html'] });
    expect(toolText(result)).toMatchObject({ id, files });
    expect(service.get(id).files).toEqual(files);
  });

  it('reads data by path, patches by default, and can replace data', async () => {
    const { id } = service.create({ name: 'Tracker', data: { open: 2, closed: 1 } });
    expect(toolText(await call('mini_app_read_data', { id }))).toEqual({ open: 2, closed: 1 });
    expect(toolText(await call('mini_app_read_data', { id, path: 'closed' }))).toBe(1);
    expect(toolText(await call('mini_app_update_data', { id, data: { closed: 3 } }))).toEqual({ open: 2, closed: 3 });
    expect(toolText(await call('mini_app_update_data', { id, mode: 'replace', data: { open: 0 } }))).toEqual({ open: 0 });
  });

  it('interacts and returns a screenshot by default, with an opt-out', async () => {
    const { id, url } = service.create({ name: 'Tracker' });
    const actions = [{ type: 'click', selector: '#add' }, { type: 'wait', ms: 20 }];
    const result = await call('mini_app_interact', { id, actions, width: 900 });
    expect(runner.interact).toHaveBeenCalledWith({ appId: id, url, screenshotsDir: service.screenshotsDir(id), actions, width: 900, screenshot: true });
    expect(toolText(result)).toEqual({
      appId: id, url, title: 'Tracker', domText: 'Ready', consoleErrors: [],
      actionResults: [{ index: 0, type: 'click', ok: true }, { index: 1, type: 'wait', ok: true }],
      screenshotPath: '/tmp/mini-apps/app-1/verify.png',
      screenshotFileUrl: 'file:///tmp/mini-apps/app-1/verify.png',
    });
    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toEqual(imageBlock);

    const withoutScreenshot = await call('mini_app_interact', { id, actions: [], screenshot: false });
    expect(runner.interact).toHaveBeenLastCalledWith(expect.objectContaining({ screenshot: false }));
    expect(withoutScreenshot.content).toHaveLength(1);
    expect(toolText(withoutScreenshot)).not.toHaveProperty('screenshotFileUrl');
  });

  it('captures a screenshot and returns PNG content plus the file URL', async () => {
    const { id, url } = service.create({ name: 'Tracker' });
    const result = await call('mini_app_screenshot', { id, width: 900, height: 700, waitMs: 10 });
    expect(runner.screenshot).toHaveBeenCalledWith({
      appId: id, url, screenshotsDir: service.screenshotsDir(id), width: 900, height: 700, waitMs: 10,
    });
    expect(toolText(result)).toEqual({
      appId: id, url, title: 'Tracker', width: 900, height: 700, consoleErrors: [],
      screenshotPath: '/tmp/mini-apps/app-1/verify.png',
      screenshotFileUrl: 'file:///tmp/mini-apps/app-1/verify.png',
    });
    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toEqual(imageBlock);
  });

  it('deletes a Mini App', async () => {
    const { id } = service.create({ name: 'Tracker' });
    expect(toolText(await call('mini_app_delete', { id }))).toEqual({ id, deleted: true });
    expect(toolText(await call('mini_app_list'))).toEqual([]);
  });

  it('returns structured errors for unknown tools, invalid arguments, and service failures', async () => {
    const unknown = await call('missing_tool');
    expect(unknown.isError).toBe(true);
    expect(toolText(unknown)).toEqual({ error: 'Unknown tool: missing_tool' });

    const invalid = await call('mini_app_interact', { id: 'app-1', actions: [{ type: 'wait', ms: -1 }] });
    expect(invalid.isError).toBe(true);
    expect(runner.interact).not.toHaveBeenCalled();
    const missing = await call('mini_app_get', { id: 'app-1' });
    expect(missing.isError).toBe(true);
    expect(toolText(missing)).toEqual({ error: 'Unknown Mini App: app-1' });
  });

  it('clears its configuration on close and can start again', async () => {
    await server.close();
    expect(server.getServerConfig()).toBeUndefined();
    config = await server.start();
    expect(await rpc('ping')).toEqual({});
  });
});
