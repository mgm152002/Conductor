import { randomUUID } from 'node:crypto';
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, extname, join } from 'node:path';
import type {
  MiniAppChangedEvent, MiniAppDetail, MiniAppFile, MiniAppSummary, MiniAppTemplate,
} from '@shared/mini-apps';
import type { Store } from '../db/types';
import { CONDUCTOR_UI_CSS } from './conductor-ui';
import { buildTemplate, CONDUCTOR_APP_SDK_JS } from './templates';

const columns = `id, name, description, icon, template, workspace_id AS workspaceId,
  created_at AS createdAt, updated_at AS updatedAt`;
type Row = Omit<MiniAppSummary, 'url'>;
type Data = Record<string, unknown>;
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

class RequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function validateId(id: string): void {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new RequestError('Invalid app id');
}

// Check intermediate directories too, including links placed on disk outside this API.
function resolveChild(root: string, path: string): string {
  if (typeof path !== 'string' || /[\\\0:]/.test(path)) throw new RequestError('Invalid file path');
  let current = root;
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..') throw new RequestError('Invalid file path');
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new RequestError('Invalid symbolic link in path');
    }
  }
  return current;
}

function writeAtomic(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), randomUUID() + '.tmp');
  try {
    writeFileSync(temp, content, { flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function checkData(value: unknown): asserts value is Data {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError('Expected a JSON object');
  }
}

function injectSdk(html: string): string {
  if (/<script\b[^>]*\ssrc\s*=\s*["']?\/sdk\/conductor-app\.js(?=[?#"'\s>])/i.test(html)) return html;
  const script = '<script src="/sdk/conductor-app.js"></script>';
  const end = html.search(/<\/head\s*>/i);
  const at = end < 0 ? html.search(/<\/body\s*>/i) : end;
  return at < 0 ? script + html : html.slice(0, at) + script + html.slice(at);
}

export class MiniAppService {
  private readonly store: Store;
  private readonly dataDir: string;
  private readonly listeners = new Set<(event: MiniAppChangedEvent) => void>();
  private readonly streams = new Map<string, Set<ServerResponse>>();
  private server?: Server;
  private starting: Promise<string> | undefined;
  private closing: Promise<void> | undefined;
  private url = '';

  constructor({ store, dataDir }: { store: Store; dataDir: string }) {
    this.store = store;
    this.dataDir = dataDir;
  }

  get baseUrl(): string { return this.url; }

  async start(): Promise<string> {
    if (this.closing) await this.closing;
    if (this.starting) return this.starting;
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      void this.handle(req, res).catch((error: unknown) => {
        if (res.headersSent) return res.end();
        const known = error instanceof RequestError;
        res.writeHead(known ? error.status : 500, { 'Content-Type': mime['.json']! });
        res.end(JSON.stringify({ error: known ? error.message : 'Internal server error' }));
      });
    });
    this.server = server;
    this.starting = new Promise<string>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        const address = server.address();
        if (!address || typeof address === 'string') return reject(new Error('No loopback address'));
        this.url = 'http://127.0.0.1:' + address.port;
        resolve(this.url);
      });
    }).catch((error) => {
      this.starting = undefined;
      throw error;
    });
    return this.starting;
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    if (!this.starting || !this.server) return;
    const server = this.server;
    this.closing = this.starting.then(() => {
      this.starting = undefined;
      this.url = '';
      for (const id of this.streams.keys()) this.endStreams(id);
      return new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    }).finally(() => {
      this.closing = undefined;
    });
    return this.closing;
  }

  private endStreams(id: string): void {
    for (const res of this.streams.get(id) ?? []) res.end();
    this.streams.delete(id);
  }

  onChange(listener: (event: MiniAppChangedEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(event: MiniAppChangedEvent, data?: Data): void {
    const streams = this.streams.get(event.appId);
    if (streams && (event.kind === 'files_updated' || event.kind === 'data_updated')) {
      const message = 'event: ' + (data ? 'data' : 'reload') + '\ndata: ' + JSON.stringify(data ?? {}) + '\n\n';
      for (const res of streams) res.write(message);
    }
    for (const listener of this.listeners) listener(event);
  }

  private dir(id: string): string {
    validateId(id);
    return resolveChild(this.dataDir, 'mini-apps/' + id);
  }

  screenshotsDir(id: string): string {
    this.summary(id);
    const path = resolveChild(this.dir(id), 'screenshots');
    mkdirSync(path, { recursive: true });
    return path;
  }

  private withUrl(row: Row): MiniAppSummary {
    return { ...row, url: this.baseUrl + '/apps/' + row.id + '/' };
  }

  private summary(id: string): MiniAppSummary {
    validateId(id);
    const row = this.store.db.prepare(`SELECT ${columns} FROM mini_apps WHERE id = ?`).get(id) as Row | undefined;
    if (!row) throw new RequestError('Mini app not found', 404);
    return this.withUrl(row);
  }

  list(): MiniAppSummary[] {
    const rows = this.store.db.prepare(`SELECT ${columns} FROM mini_apps ORDER BY updated_at DESC, rowid DESC`).all() as Row[];
    return rows.map(row => this.withUrl(row));
  }

  get(id: string): MiniAppDetail {
    const app = this.summary(id);
    const root = resolveChild(this.dir(id), 'files');
    const files: MiniAppFile[] = [];
    function visit(prefix: string): void {
      for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
        const path = prefix + entry.name;
        if (entry.isDirectory()) visit(path + '/');
        if (entry.isFile()) files.push({ path, content: readFileSync(join(root, path), 'utf8') });
      }
    }
    visit('');
    return { ...app, files, data: this.loadData(id) };
  }

  create(input: {
    name: string; description?: string; icon?: string; template?: MiniAppTemplate;
    workspaceId?: string | null; files?: readonly MiniAppFile[]; data?: Data;
  }): MiniAppDetail {
    const id = randomUUID();
    const template = input.template ?? 'blank';
    const defaults = buildTemplate(template, input.name);
    const data = input.data ?? defaults.data;
    checkData(data);
    const dir = this.dir(id);
    const now = new Date().toISOString();
    mkdirSync(join(dir, 'files'), { recursive: true });
    try {
      this.editFiles(id, input.files ?? defaults.files, []);
      writeAtomic(join(dir, 'data.json'), JSON.stringify(data));
      this.store.db.prepare(`INSERT INTO mini_apps
        (id, name, description, icon, template, workspace_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.name, input.description ?? defaults.description,
        input.icon ?? defaults.icon, template, input.workspaceId ?? null, now, now);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    this.changed({ kind: 'created', appId: id, app: this.summary(id) });
    return this.get(id);
  }

  private touch(id: string, meta: { name?: string; description?: string; icon?: string } = {}): MiniAppSummary {
    this.store.db.prepare(`UPDATE mini_apps SET name = coalesce(?, name),
      description = coalesce(?, description), icon = coalesce(?, icon), updated_at = ? WHERE id = ?`)
      .run(meta.name ?? null, meta.description ?? null, meta.icon ?? null, new Date().toISOString(), id);
    return this.summary(id);
  }

  updateMeta(input: { id: string; name?: string; description?: string; icon?: string }): MiniAppSummary {
    validateId(input.id);
    const app = this.touch(input.id, input);
    this.changed({ kind: 'updated', appId: input.id, app });
    return app;
  }

  private editFiles(id: string, files: readonly MiniAppFile[], deletePaths: readonly string[]): void {
    const root = resolveChild(this.dir(id), 'files');
    // Validate the entire batch before touching existing files.
    const writes = files.map(file => ({ path: resolveChild(root, file.path), content: file.content }));
    const removals = deletePaths.map(path => resolveChild(root, path));
    for (const path of removals) rmSync(path, { force: true });
    for (const { path, content } of writes) writeAtomic(path, content);
  }

  updateFiles(input: { id: string; files?: readonly MiniAppFile[]; deletePaths?: readonly string[] }): MiniAppDetail {
    const { id } = input;
    this.summary(id);
    this.editFiles(id, input.files ?? [], input.deletePaths ?? []);
    this.changed({ kind: 'files_updated', appId: id, app: this.touch(id) });
    return this.get(id);
  }

  private loadData(id: string): Data {
    const data: unknown = JSON.parse(readFileSync(resolveChild(this.dir(id), 'data.json'), 'utf8'));
    checkData(data);
    return data;
  }

  readData(id: string, path?: string): unknown {
    this.summary(id);
    let value: unknown = this.loadData(id);
    if (path) {
      for (const key of path.split('.')) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
        value = (value as Data)[key];
      }
    }
    return value;
  }

  updateData(input: { id: string; mode: 'replace' | 'patch'; data: Data }): Data {
    const { id, mode, data } = input;
    this.summary(id);
    checkData(data);
    const next = mode === 'patch' ? { ...this.loadData(id), ...data } : data;
    writeAtomic(resolveChild(this.dir(id), 'data.json'), JSON.stringify(next));
    this.changed({ kind: 'data_updated', appId: id, app: this.touch(id) }, next);
    return next;
  }

  delete(id: string): { deleted: boolean; id: string } {
    const path = this.dir(id);
    const deleted = this.store.transaction(({ db }) => {
      if (!db.prepare('DELETE FROM mini_apps WHERE id = ?').run(id).changes) return false;
      rmSync(path, { recursive: true, force: true });
      return true;
    });
    if (deleted) {
      this.endStreams(id);
      this.changed({ kind: 'deleted', appId: id });
    }
    return { deleted, id };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if ('http://' + req.headers.host !== this.url || (req.headers.origin && req.headers.origin !== this.url)) {
      throw new RequestError('Forbidden', 403);
    }
    // Preserve dot segments for validation instead of letting URL normalize them.
    let path: string;
    try { path = decodeURIComponent((req.url ?? '').split('?')[0]!); }
    catch { throw new RequestError('Malformed URL'); }
    const get = req.method === 'GET';
    if (get && path === '/sdk/conductor-app.js') {
      res.writeHead(200, { 'Content-Type': mime['.js']! });
      res.end(CONDUCTOR_APP_SDK_JS);
      return;
    }
    if (get && path === '/sdk/conductor-ui.css') {
      res.writeHead(200, { 'Content-Type': mime['.css']! });
      res.end(CONDUCTOR_UI_CSS);
      return;
    }
    const asset = /^\/apps\/([^/]+)\/(.*)$/s.exec(path);
    if (get && asset) {
      const id = asset[1]!;
      this.summary(id);
      const file = resolveChild(resolveChild(this.dir(id), 'files'), asset[2] || 'index.html');
      if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new RequestError('File not found', 404);
      const ext = extname(file).toLowerCase();
      const content = readFileSync(file);
      res.writeHead(200, { 'Content-Type': mime[ext] ?? 'application/octet-stream' });
      res.end(ext === '.html' ? injectSdk(content.toString()) : content);
      return;
    }
    const api = /^\/api\/apps\/([^/]+)\/(data|events)$/.exec(path);
    if (!api) throw new RequestError('Not found', 404);
    const id = api[1]!;
    this.summary(id);
    if (api[2] === 'events') {
      if (!get) throw new RequestError('GET required', 405);
      const streams = this.streams.get(id) ?? new Set<ServerResponse>();
      this.streams.set(id, streams);
      streams.add(res);
      res.on('close', () => {
        streams.delete(res);
        if (!streams.size && this.streams.get(id) === streams) this.streams.delete(id);
      });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.flushHeaders();
      return;
    }
    res.setHeader('Content-Type', mime['.json']!);
    if (get) {
      res.end(JSON.stringify(this.loadData(id)));
      return;
    }
    if (req.method !== 'PUT' && req.method !== 'PATCH') throw new RequestError('Method not allowed', 405);
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 8 * 1024 * 1024) throw new RequestError('Request too large', 413);
    }
    let data: unknown;
    try { data = JSON.parse(body); }
    catch { throw new RequestError('Invalid JSON'); }
    checkData(data);
    res.end(JSON.stringify(this.updateData({ id, mode: req.method === 'PUT' ? 'replace' : 'patch', data })));
  }
}
