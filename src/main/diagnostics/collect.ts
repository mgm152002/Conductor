import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { release, type as osType, arch } from 'node:os';
import { app } from 'electron';
import type { AppServices } from '../bootstrap';
import { processTree, type DiagnosticsInput } from './bundle';

// Gathers the raw material for a diagnostics bundle. Redaction happens in
// diagnosticsEntries, after this.

const LOG_TAIL_BYTES = 256 * 1024;

async function tail(path: string): Promise<string> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally { await file.close(); }
}

/** Recent main-process logs, when Electron's logs folder has any. */
async function recentLogs(): Promise<{ name: string; text: string }[]> {
  let folder: string;
  try { folder = app.getPath('logs'); } catch { return []; }
  const names = await readdir(folder).catch(() => [] as string[]);
  const logs = names.filter((n) => n.endsWith('.log')).slice(0, 8);
  return Promise.all(logs.map(async (name) => ({ name, text: await tail(join(folder, name)).catch((err: unknown) => `Unreadable: ${String(err)}`) })));
}

async function childProcesses(): Promise<DiagnosticsInput['childProcesses']> {
  if (process.platform === 'win32') return [];
  try {
    // `comm` is the executable only; arguments can carry prompts or secrets.
    const { stdout } = await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,rss=,comm='], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
    return processTree(process.pid, stdout);
  } catch { return []; }
}

export async function collectDiagnostics(services: AppServices, health: Record<string, string>): Promise<DiagnosticsInput> {
  const settings: Record<string, unknown> = {};
  const rows = services.store.db.prepare('SELECT scope, workspace_id, key, value_json FROM preferences ORDER BY scope, key').all() as { scope: string; workspace_id: string; key: string; value_json: string }[];
  for (const row of rows) {
    let value: unknown;
    try { value = JSON.parse(row.value_json) as unknown; } catch { value = '[unparseable]'; }
    settings[`${row.scope}${row.workspace_id ? ':' + row.workspace_id : ''}:${row.key}`] = value;
  }
  return {
    createdAt: new Date().toISOString(),
    versions: {
      conductor: globalThis.conductorRuntime?.version ?? app.getVersion(), electron: process.versions.electron ?? '', chrome: process.versions.chrome ?? '', node: process.versions.node,
      os: `${osType()} ${release()}`, arch: arch(), packaged: String(app.isPackaged),
    },
    health,
    appProcesses: app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name ?? '', cpuPercent: m.cpu.percentCPUUsage, memoryKb: m.memory.workingSetSize })),
    childProcesses: await childProcesses(),
    audit: services.audit.recent(500),
    settings,
    adapters: services.registry.listAdapters().map((a) => ({ id: a.id, name: a.name, class: a.class, version: a.version, available: a.available })),
    policy: services.policy.view(),
    logs: await recentLogs(),
  };
}
