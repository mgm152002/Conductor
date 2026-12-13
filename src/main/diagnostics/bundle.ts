import type { ZipEntry } from './zip';
import { redactDiagnostics, redactText } from './redact';

// What a diagnostics bundle contains. Every part passes through
// redactDiagnostics, so callers can hand over raw data.

export interface ProcessRow { pid: number; ppid: number; rssKb: number; command: string }

export interface DiagnosticsInput {
  createdAt: string;
  versions: Record<string, string>;
  health: Record<string, string>;
  /** Electron's own processes (app.getAppMetrics). */
  appProcesses: unknown[];
  /** Child processes Conductor started (agents, terminals, servers). */
  childProcesses: ProcessRow[];
  audit: unknown[];
  settings: Record<string, unknown>;
  adapters: unknown[];
  policy: unknown;
  logs: { name: string; text: string }[];
}

/** Descendants of `root` from `ps -axo pid=,ppid=,rss=,comm=` output. */
export function processTree(root: number, ps: string): ProcessRow[] {
  const rows = ps.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), command: match[4]! }] : [];
  });
  const found: ProcessRow[] = [];
  const seen = new Set<number>([root]);
  const pending = [root];
  while (pending.length > 0) {
    const parent = pending.pop()!;
    for (const row of rows) {
      if (row.ppid !== parent || seen.has(row.pid)) continue;
      seen.add(row.pid);
      found.push(row);
      pending.push(row.pid);
    }
  }
  return found.sort((a, b) => a.pid - b.pid);
}

const json = (value: unknown): string => JSON.stringify(redactDiagnostics(value), null, 2) + '\n';

export function diagnosticsEntries(input: DiagnosticsInput): ZipEntry[] {
  return [
    { name: 'conductor-diagnostics/README.txt', data: `Conductor diagnostics, created ${input.createdAt}.\nSecrets, tokens, keys, passwords and email addresses are redacted.\n` },
    { name: 'conductor-diagnostics/versions.json', data: json(input.versions) },
    { name: 'conductor-diagnostics/health.json', data: json(input.health) },
    { name: 'conductor-diagnostics/processes.json', data: json({ app: input.appProcesses, children: input.childProcesses }) },
    { name: 'conductor-diagnostics/audit.json', data: json(input.audit) },
    { name: 'conductor-diagnostics/settings.json', data: json(input.settings) },
    { name: 'conductor-diagnostics/adapters.json', data: json(input.adapters) },
    { name: 'conductor-diagnostics/policy.json', data: json(input.policy) },
    ...input.logs.map((log) => ({ name: `conductor-diagnostics/logs/${log.name.replace(/[^\w.-]/g, '_')}`, data: redactText(log.text) })),
  ];
}
