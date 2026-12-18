import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  MINI_APPS_MCP_KEY,
  MINI_APPS_MCP_TOOLS,
  MiniAppCreateRequest,
  MiniAppDeleteRequest,
  MiniAppGetRequest,
  MiniAppInteractRequest,
  MiniAppScreenshotRequest,
  MiniAppUpdateDataRequest,
  MiniAppUpdateFilesRequest,
  type MiniAppInteractResult,
  type MiniAppMcpToolName,
  type MiniAppScreenshotResult,
} from '@shared/mini-apps';
import { ElectronMiniAppRunner, type MiniAppRunner, type MiniAppServiceHandle } from './mini-app-runner';

interface ServerConfig {
  key: string;
  url: string;
  headers: Record<string, string>;
  tools: readonly string[];
}

type JsonObject = Record<string, unknown>;
type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' };

const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
// Allow a full batch of files, including JSON escaping of file contents.
const MAX_BODY_BYTES = 160 * 1024 * 1024;

const getRequest = MiniAppGetRequest.extend({ includeFiles: z.boolean().default(false) });
const readDataRequest = MiniAppGetRequest.extend({ path: z.string().optional() });

const tools = {
  mini_app_list: { description: 'List Mini Apps and their URLs.', schema: z.object({}) },
  mini_app_create: { description: 'Create a Mini App from a template or supplied files, with optional initial data.', schema: MiniAppCreateRequest },
  mini_app_get: { description: 'Get Mini App metadata and data. Pass includeFiles: true to retrieve source files.', schema: getRequest },
  mini_app_update_files: { description: 'Write or delete source files in a Mini App.', schema: MiniAppUpdateFilesRequest },
  mini_app_read_data: { description: 'Read a Mini App’s JSON data or a value at the given path.', schema: readDataRequest },
  mini_app_update_data: { description: 'Patch or replace a Mini App’s JSON data. Defaults to patch.', schema: MiniAppUpdateDataRequest },
  mini_app_interact: { description: 'Run actions in a Mini App and inspect the DOM, console, and optional verification screenshot. Captures a screenshot by default.', schema: MiniAppInteractRequest },
  mini_app_screenshot: { description: 'Capture a PNG verification screenshot of a Mini App.', schema: MiniAppScreenshotRequest },
  mini_app_delete: { description: 'Delete a Mini App.', schema: MiniAppDeleteRequest },
} satisfies Record<MiniAppMcpToolName, { description: string; schema: z.ZodObject }>;

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined;
}

// Zod’s optional fields can contain explicit undefined, while service inputs
// use exact optional properties. Forward only the fields with values.
function definedFields<T extends JsonObject>(input: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
  res.end(json);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('Request body is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function textContent(value: unknown): Content {
  return { type: 'text', text: JSON.stringify(value ?? null) };
}

function screenshotContent(result: MiniAppInteractResult | MiniAppScreenshotResult): Content[] {
  const { screenshotDataUrl, ...details } = result;
  const content = [textContent({
    ...details,
    ...(details.screenshotPath === undefined ? {} : { screenshotFileUrl: pathToFileURL(details.screenshotPath).href }),
  })];
  if (screenshotDataUrl !== undefined) {
    content.push({ type: 'image', data: screenshotDataUrl.slice(PNG_DATA_URL_PREFIX.length), mimeType: 'image/png' });
  }
  return content;
}

export class MiniAppMcpServer {
  private readonly service: MiniAppServiceHandle;
  private readonly runner: MiniAppRunner;
  private readonly authorization = `Bearer ${randomBytes(24).toString('hex')}`;
  private config: ServerConfig | undefined;
  private server: Server | undefined;
  private listening: Promise<ServerConfig> | undefined;
  private closing: Promise<void> | undefined;

  constructor({ service, runner = new ElectronMiniAppRunner() }: { service: MiniAppServiceHandle; runner?: MiniAppRunner }) {
    this.service = service;
    this.runner = runner;
  }

  async start(): Promise<ServerConfig> {
    if (this.closing) await this.closing;
    if (this.config) return this.config;
    this.listening ??= new Promise<ServerConfig>((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.route(req, res, server).catch(() => {
          if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
          else res.end();
        });
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address === null || typeof address === 'string') {
          server.close();
          reject(new Error('Mini App MCP server did not bind'));
          return;
        }
        server.unref();
        this.server = server;
        this.config = {
          key: MINI_APPS_MCP_KEY,
          url: `http://127.0.0.1:${address.port}/mcp`,
          headers: { Authorization: this.authorization },
          tools: MINI_APPS_MCP_TOOLS,
        };
        resolve(this.config);
      });
    }).finally(() => { this.listening = undefined; });
    return this.listening;
  }

  getServerConfig(): ServerConfig | undefined {
    return this.config;
  }

  async close(): Promise<void> {
    this.closing ??= Promise.resolve(this.listening).catch(() => undefined).then(async () => {
      const server = this.server;
      this.server = undefined;
      this.config = undefined;
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      }
    }).finally(() => { this.closing = undefined; });
    return this.closing;
  }

  private async route(req: IncomingMessage, res: ServerResponse, server: Server): Promise<void> {
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : undefined;
    if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }
    if (req.url?.split('?')[0] !== '/mcp') {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    if (req.headers.authorization !== this.authorization) {
      res.setHeader('www-authenticate', 'Bearer');
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' });
      res.end();
      return;
    }

    let message: JsonObject | undefined;
    try {
      message = asObject(JSON.parse(await readBody(req)));
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON request body' } });
      return;
    }
    const id = message?.['id'];
    const method = message?.['method'];
    if (message?.['jsonrpc'] !== '2.0' || typeof method !== 'string'
      || (id != null && typeof id !== 'string' && typeof id !== 'number')) {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request' } });
      return;
    }
    if (id == null) {
      res.writeHead(202);
      res.end();
      return;
    }

    const params = asObject(message['params']) ?? {};
    const reply = (result: unknown): void => sendJson(res, 200, { jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize': {
        const requested = params['protocolVersion'];
        reply({
          protocolVersion: typeof requested === 'string' && MCP_VERSIONS.includes(requested) ? requested : MCP_VERSIONS[1],
          capabilities: { tools: {} },
          serverInfo: { name: MINI_APPS_MCP_KEY, version: '0.1.0' },
        });
        return;
      }
      case 'ping':
        reply({});
        return;
      case 'tools/list':
        reply({ tools: MINI_APPS_MCP_TOOLS.map((name) => ({
          name,
          description: tools[name].description,
          inputSchema: z.toJSONSchema(tools[name].schema, { io: 'input' }),
        })) });
        return;
      case 'tools/call':
        try {
          reply({ content: await this.callTool(params['name'], params['arguments'] ?? {}) });
        } catch (error) {
          reply({ content: [textContent({ error: error instanceof Error ? error.message : String(error) })], isError: true });
        }
        return;
      default:
        sendJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  }

  private async callTool(name: unknown, args: unknown): Promise<Content[]> {
    switch (name) {
      case 'mini_app_list':
        return [textContent(this.service.list())];
      case 'mini_app_create':
        return [textContent(this.service.create(definedFields(MiniAppCreateRequest.parse(args))))];
      case 'mini_app_get': {
        const { id, includeFiles } = getRequest.parse(args);
        const { files, ...detail } = this.service.get(id);
        return [textContent(includeFiles ? { ...detail, files } : detail)];
      }
      case 'mini_app_update_files':
        return [textContent(this.service.updateFiles(definedFields(MiniAppUpdateFilesRequest.parse(args))))];
      case 'mini_app_read_data': {
        const { id, path } = readDataRequest.parse(args);
        return [textContent(this.service.readData(id, path))];
      }
      case 'mini_app_update_data':
        return [textContent(this.service.updateData(MiniAppUpdateDataRequest.parse(args)))];
      case 'mini_app_interact': {
        const { id, screenshot = true, ...options } = MiniAppInteractRequest.parse(args);
        const { url } = this.service.get(id);
        return screenshotContent(await this.runner.interact({
          appId: id, url, screenshotsDir: this.service.screenshotsDir(id), screenshot, ...definedFields(options),
        }));
      }
      case 'mini_app_screenshot': {
        const { id, ...options } = MiniAppScreenshotRequest.parse(args);
        const { url } = this.service.get(id);
        return screenshotContent(await this.runner.screenshot({
          appId: id, url, screenshotsDir: this.service.screenshotsDir(id), ...definedFields(options),
        }));
      }
      case 'mini_app_delete':
        return [textContent(this.service.delete(MiniAppDeleteRequest.parse(args).id))];
      default:
        throw new Error(`Unknown tool: ${String(name)}`);
    }
  }
}
