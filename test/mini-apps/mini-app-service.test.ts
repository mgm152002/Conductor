import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStore } from '@main/db/store';
import { CONDUCTOR_UI_CSS } from '@main/mini-apps/conductor-ui';
import { MiniAppService } from '@main/mini-apps/mini-app-service';
import { CONDUCTOR_APP_SDK_JS } from '@main/mini-apps/templates';

let dataDir: string;
let store: SqliteStore;
let service: MiniAppService;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'conductor-mini-'));
  store = new SqliteStore(':memory:');
  await store.migrate();
  service = new MiniAppService({ store, dataDir });
});

afterEach(async () => {
  await service.close();
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('MiniAppService', () => {
  it.each(['blank', 'job-tracker', 'analytics-dashboard'] as const)('seeds %s', template => {
    const app = service.create({ name: '<demo>', template });
    expect(app.template).toBe(template);
    expect(app.files.map(f => f.path).sort()).toEqual(['app.js', 'index.html', 'styles.css']);
    const html = app.files.find(f => f.path === 'index.html')!.content;
    expect(html).toContain('&lt;demo&gt;');
    expect(html).toContain('<link rel="stylesheet" href="/sdk/conductor-ui.css">');
    expect(html).toMatch(/<script src="\/sdk\/conductor-app.js"><\/script>\s*<script src="app.js"/);
    const js = app.files.find(f => f.path === 'app.js')!.content;
    expect(() => new Function(js)).not.toThrow();
    expect(js).toContain('app.onDataChange');
    if (template === 'job-tracker') expect(service.readData(app.id, 'jobs.0.company')).toBe('Figma');
    if (template === 'analytics-dashboard') expect(app.data.daily).toHaveLength(180);
    if (template === 'blank') expect(app.data.count).toBe(0);
  });

  it('persists custom files, metadata, data and screenshot directories and emits mutations', () => {
    const listener = vi.fn();
    const unsubscribe = service.onChange(listener);
    const files = [{ path: 'index.html', content: 'Home' }, { path: 'src/a.js', content: '1' }];
    const { id } = service.create({ name: 'Custom', files, data: { a: 1 } });
    const root = join(dataDir, 'mini-apps', id);
    expect(service.get(id).files).toHaveLength(2);
    expect(service.screenshotsDir(id)).toBe(join(root, 'screenshots'));
    expect(existsSync(service.screenshotsDir(id))).toBe(true);
    expect(service.updateMeta({ id, name: 'Notes', description: 'Daily', icon: 'book' }))
      .toMatchObject({ name: 'Notes', description: 'Daily', icon: 'book' });
    const updated = [{ path: 'src/a.js', content: '2' }];
    expect(service.updateFiles({ id, files: updated, deletePaths: ['index.html'] }).files).toEqual(updated);
    expect(readFileSync(join(root, 'files/src/a.js'), 'utf8')).toBe('2');
    expect(service.updateData({ id, mode: 'patch', data: { b: 2 } })).toEqual({ a: 1, b: 2 });
    const reopened = new MiniAppService({ store, dataDir });
    expect(reopened.readData(id)).toEqual({ a: 1, b: 2 });
    expect(reopened.readData(id, 'constructor')).toBeUndefined();
    expect(reopened.list()[0]).toMatchObject({ id, name: 'Notes' });
    expect(service.updateData({ id, mode: 'replace', data: { c: 3 } })).toEqual({ c: 3 });
    expect(JSON.parse(readFileSync(join(root, 'data.json'), 'utf8'))).toEqual({ c: 3 });
    expect(service.delete(id)).toEqual({ deleted: true, id });
    expect(service.delete(id)).toEqual({ deleted: false, id });
    expect(existsSync(root)).toBe(false);
    expect(() => service.get(id)).toThrow(/not found/);
    expect(service.list()).toEqual([]);
    unsubscribe();
    service.create({ name: 'Ignored' });
    expect(listener.mock.calls.map(([event]) => event.kind)).toEqual([
      'created', 'updated', 'files_updated', 'data_updated', 'data_updated', 'deleted',
    ]);
  });

  it('rejects unsafe paths before changing files', () => {
    const app = service.create({ name: 'Safe' });
    const { id } = app;
    for (const path of ['../data.json', 'a/../../b', '/etc/passwd', 'a\\b', 'C:/x', 'a\0b', '.', '']) {
      const files = [{ path, content: 'unsafe' }];
      expect(() => service.create({ name: 'Bad', files })).toThrow(/path/);
      expect(() => service.updateFiles({ id, files, deletePaths: ['app.js'] })).toThrow(/path/);
      expect(() => service.updateFiles({ id, deletePaths: [path] })).toThrow(/path/);
    }
    symlinkSync(dataDir, join(dataDir, 'mini-apps', id, 'files/link'), 'dir');
    expect(() => service.updateFiles({ id, files: [{ path: 'link/x', content: 'x' }] })).toThrow(/link/);
    expect(() => service.delete('../x')).toThrow(/id/);
    expect(() => service.screenshotsDir('/bad')).toThrow(/id/);
    expect(service.get(id)).toEqual(app);
    expect(service.list()).toHaveLength(1);
  });

  it('serves static assets with the SDK injected once and keeps source files intact', async () => {
    expect(service.baseUrl).toBe('');
    const [base, second] = await Promise.all([service.start(), service.start()]);
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(second).toBe(base);
    const files = [
      { path: 'index.html', content: '<head></head><body>Hello</body>' },
      { path: 'assets/main.css', content: 'body{}' },
    ];
    const { url, id } = service.create({ name: 'Example', files });
    for (const path of ['', 'index.html?test']) {
      const response = await fetch(url + path);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(await response.text()).toContain('<script src="/sdk/conductor-app.js"></script></head>');
    }
    expect(service.get(id).files).toContainEqual(files[0]);
    const css = await fetch(url + 'assets/main.css');
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(await css.text()).toBe('body{}');
    expect((await fetch(url + 'missing')).status).toBe(404);
    expect((await fetch(url + '..%2fdata.json')).status).toBe(400);
    const sdk = await fetch(base + '/sdk/conductor-app.js');
    expect(await sdk.text()).toBe(CONDUCTOR_APP_SDK_JS);
    const uiCss = await fetch(base + '/sdk/conductor-ui.css');
    expect(uiCss.headers.get('content-type')).toContain('text/css');
    expect(await uiCss.text()).toBe(CONDUCTOR_UI_CSS);
    const starter = service.create({ name: 'Starter' });
    expect((await (await fetch(starter.url)).text()).match(/conductor-app\.js/g)).toHaveLength(1);
    await Promise.all([service.close(), service.close()]);
    expect(service.baseUrl).toBe('');
    expect(await service.start()).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('handles GET, PUT and PATCH and rejects malformed data', async () => {
    const base = await service.start();
    const { id } = service.create({ name: 'Data', data: { old: true } });
    const url = base + '/api/apps/' + id + '/data';
    const write = (method: string, body: string) => fetch(url, { method, body });
    expect(await (await fetch(url)).json()).toEqual({ old: true });
    expect(await (await write('PUT', '{"x":2}')).json()).toEqual({ x: 2 });
    expect(await (await write('PATCH', '{"y":3}')).json()).toEqual({ x: 2, y: 3 });
    for (const body of ['[]', 'null', '{']) expect((await write('PUT', body)).status).toBe(400);
    expect(await (await fetch(url)).json()).toEqual({ x: 2, y: 3 });
  });

  it('streams data and reload events to the matching app', async () => {
    const base = await service.start();
    const { id } = service.create({ name: 'Live' });
    const response = await fetch(base + '/api/apps/' + id + '/events');
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    try {
      const other = service.create({ name: 'Other' });
      service.updateData({ id: other.id, mode: 'replace', data: { secret: 1 } });
      service.updateData({ id, mode: 'replace', data: { n: 42 } });
      service.updateFiles({ id, files: [{ path: 'app.js', content: '' }] });
      let events = '';
      while (events.split('\n\n').length < 3) {
        const chunk = await reader.read();
        if (chunk.done) break;
        events += Buffer.from(chunk.value).toString();
      }
      expect(events).toBe('event: data\ndata: {"n":42}\n\nevent: reload\ndata: {}\n\n');
    } finally {
      await reader.cancel();
    }
  });

  it('shares one SDK stream and restores default reload after unsubscribe', () => {
    const events = new EventTarget();
    const reload = vi.fn();
    const window = {} as { conductorApp: {
      appId: string;
      onDataChange(fn: () => void): () => void;
      onReload(fn: () => void): () => void;
    } };
    runInNewContext(CONDUCTOR_APP_SDK_JS, {
      window, location: { pathname: '/apps/abc-1/index.html', reload },
      EventSource: class { constructor(url: string) {
        expect(url).toBe('/api/apps/abc-1/events');
        return events;
      } },
    });
    const api = window.conductorApp;
    expect(api.appId).toBe('abc-1');
    const changed = vi.fn(), custom = vi.fn();
    const stop = api.onDataChange(changed);
    const reset = api.onReload(custom);
    const dispatch = () => events.dispatchEvent(Object.assign(new Event('data'), { data: '{"a":1}' }));
    dispatch();
    events.dispatchEvent(new Event('reload'));
    expect(custom).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    stop();
    reset();
    dispatch();
    events.dispatchEvent(new Event('reload'));
    expect(changed).toHaveBeenCalledExactlyOnceWith({ a: 1 });
    expect(reload).toHaveBeenCalledOnce();
  });
});
