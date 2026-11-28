import { describe, expect, it } from 'vitest';
import { SqliteStore } from '@main/db/store';

const NOW = '2026-11-28T00:00:00.000Z';

describe('migration 047 — working style', () => {
  it('creates working-style tables', async () => {
    const store = new SqliteStore(':memory:');
    await store.migrate();
    try {
      const tables = store.db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name LIKE 'working_style_%'
        ORDER BY name
      `).all();
      expect(tables).toEqual([
        { name: 'working_style_observations' },
        { name: 'working_style_proposals' },
        { name: 'working_style_skills' },
      ]);

      const insertProposal = (status: string) => store.db.prepare(`
        INSERT INTO working_style_proposals (
          id, action, name, preference, scope, origin, reason,
          observation_ids, status, created_at
        ) VALUES ('p1', 'create', 'n', 'pref', 'global', 'answer', 'why',
          '[]', ?, ?)
      `).run(status, NOW);
      expect(() => insertProposal('bogus')).toThrow(/CHECK/);
      expect(() => insertProposal('proposed')).not.toThrow();

      expect(() => store.db.prepare(`
        INSERT INTO working_style_observations (
          id, source, scope_key, thread_id, agent, payload, created_at
        ) VALUES ('o1', 'other', 'global', 't', 'codex', '{}', ?)
      `).run(NOW)).toThrow(/CHECK/);
    } finally {
      store.close();
    }
  });

  it('cascades skill deletion to working_style_skills', async () => {
    const store = new SqliteStore(':memory:');
    await store.migrate();
    try {
      store.db.prepare(`
        INSERT INTO skills (id, name, scope, scope_ref, current_version, created_at, updated_at)
        VALUES ('s1', 'Style', 'global', '', 1, ?, ?)
      `).run(NOW, NOW);
      store.db.prepare(`
        INSERT INTO working_style_skills (skill_id, origin, approved_at)
        VALUES ('s1', 'answer', ?)
      `).run(NOW);
      store.db.prepare(`DELETE FROM skills WHERE id = 's1'`).run();
      expect(store.db.prepare('SELECT COUNT(*) AS n FROM working_style_skills').get())
        .toEqual({ n: 0 });
    } finally {
      store.close();
    }
  });
});
