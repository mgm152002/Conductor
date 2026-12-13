import { statSync } from 'node:fs';
import type { Database } from '../db/types';
import type { MaintenanceReport, DatabaseSizes } from '@shared/desk';

// Database upkeep from Settings > Local diagnostics: integrity check,
// `PRAGMA optimize`, and an optional VACUUM. VACUUM rewrites the whole file
// and holds an exclusive lock, so it is refused while agents are working.

const fileSize = (path: string): number => { try { return statSync(path).size; } catch { return 0; } };

export function databaseSizes(db: Database, path: string): DatabaseSizes {
  const pragma = (name: string): number => Number(db.pragma(name, { simple: true }));
  const pageSize = pragma('page_size');
  return {
    fileBytes: fileSize(path),
    walBytes: fileSize(path + '-wal'),
    pageBytes: pageSize * pragma('page_count'),
    freeBytes: pageSize * pragma('freelist_count'),
  };
}

/** Running work that a VACUUM would block: running steps or live agent sessions. */
export function runningWork(db: Database): number {
  const steps = db.prepare("SELECT count(*) AS n FROM task_steps WHERE status='running'").get() as { n: number };
  const sessions = db.prepare("SELECT count(*) AS n FROM agent_sessions WHERE status IN ('starting','live')").get() as { n: number };
  return steps.n + sessions.n;
}

export function runMaintenance(db: Database, path: string, options: { vacuum: boolean; confirmed: boolean }): MaintenanceReport {
  if (options.vacuum) {
    if (!options.confirmed) throw new Error('Confirm compaction first. It locks the database while it runs.');
    const busy = runningWork(db);
    if (busy > 0) throw new Error(`Wait for running work to finish before compacting (${busy} running).`);
  }
  const before = databaseSizes(db, path);
  const integrity = (db.pragma('integrity_check') as { integrity_check: string }[]).map((row) => row.integrity_check);
  db.pragma('optimize');
  if (options.vacuum) {
    db.exec('VACUUM');
    db.pragma('wal_checkpoint(TRUNCATE)');
  }
  return { ok: integrity.length === 1 && integrity[0] === 'ok', integrity: integrity.slice(0, 50), vacuumed: options.vacuum, before, after: databaseSizes(db, path) };
}
