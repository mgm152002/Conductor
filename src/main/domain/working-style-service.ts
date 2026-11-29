import { randomUUID } from 'node:crypto';
import type { Store } from '../db/types';
import type { SkillVersionBody } from '@shared/domain';
import {
  WORKING_STYLE_LIMITS,
  type WorkingStyleConfig,
  type WorkingStyleProposalView,
  type WorkingStyleScope,
  type WorkingStyleSkillView,
  type WriterItem,
  learnSkillName,
} from '@shared/working-style';
import type { SkillsService } from './skills-service';
import { NO_VALUE, type SettingsService } from './settings-service';

// Proactive mode: owns working-style config, observations, proposals, approval
// into the skill store, and which approved skills apply where. Nothing is
// active until a proposal is approved.

export const WORKING_STYLE_CONFIG_KEY = 'working_style.config';

const DEFAULT_CONFIG: WorkingStyleConfig = { proactiveMode: false, interviewStarted: false };

interface Edits {
  name?: string | undefined;
  preference?: string | undefined;
  scope?: WorkingStyleScope | undefined;
  scopeRef?: string | undefined;
}

interface ProposalRow {
  id: string;
  action: 'create' | 'update';
  skill_id: string | null;
  name: string;
  preference: string;
  scope: WorkingStyleScope;
  scope_ref: string;
  origin: 'answer' | 'noticed';
  reason: string;
  created_at: string;
}

interface WsSkillRow {
  skill_id: string;
  enabled: number;
  applied_count: number;
  origin: 'answer' | 'noticed';
  approved_at: string;
}

function skillBody(preference: string): SkillVersionBody {
  return {
    purpose: preference,
    applicability: 'working style',
    requiredContext: ['how this user likes to work'],
    inputContract: [],
    outputContract: [],
    steps: [{ instruction: preference, constraints: [] }],
    toolRequirements: ['none'],
    failureHandling: 'Skip this preference if it conflicts with an explicit request.',
    verificationCriteria: ['The reply follows this preference.'],
    examples: [{ title: 'Working style', input: 'n/a', expectedOutput: preference }] as SkillVersionBody['examples'],
  };
}

/** Question texts of an answer observation, or the name of a noticed one. */
function observationTopics(payload: unknown): string[] {
  if (payload === null || typeof payload !== 'object') return [];
  const p = payload as { questions?: unknown; name?: unknown; question?: unknown };
  const out: string[] = [];
  if (Array.isArray(p.questions)) {
    for (const q of p.questions) {
      const text = (q as { question?: unknown } | null)?.question;
      if (typeof text === 'string' && text.trim() !== '') out.push(text.trim());
    }
  }
  if (typeof p.question === 'string' && p.question.trim() !== '') out.push(p.question.trim());
  if (typeof p.name === 'string' && p.name.trim() !== '') out.push(p.name.trim());
  return out;
}

export class WorkingStyleService {
  /** Called after an approved skill is added, edited, turned on/off or removed. */
  onSkillsChanged?: () => void;

  constructor(
    private readonly store: Store,
    private readonly skills: SkillsService,
    private readonly settings: Pick<SettingsService, 'resolve' | 'set'>,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  // ---- config ----

  getConfig(): WorkingStyleConfig {
    const raw = this.settings.resolve(WORKING_STYLE_CONFIG_KEY);
    if (raw === NO_VALUE || raw === null || typeof raw !== 'object') return { ...DEFAULT_CONFIG };
    const v = raw as Partial<WorkingStyleConfig>;
    return { proactiveMode: v.proactiveMode === true, interviewStarted: v.interviewStarted === true };
  }

  setConfig(input: Partial<WorkingStyleConfig>): WorkingStyleConfig {
    const current = this.getConfig();
    const next: WorkingStyleConfig = {
      proactiveMode: input.proactiveMode ?? current.proactiveMode,
      interviewStarted: input.interviewStarted ?? current.interviewStarted,
    };
    this.settings.set({ key: WORKING_STYLE_CONFIG_KEY, value: next, scope: 'global' });
    return next;
  }

  // ---- observations ----

  recordObservation(input: {
    source: 'answer' | 'noticed';
    scopeKey: string;
    threadId: string;
    agent: string;
    payload: unknown;
  }): string {
    const id = randomUUID();
    this.store.db
      .prepare(
        `INSERT INTO working_style_observations (id, source, scope_key, thread_id, agent, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.source, input.scopeKey, input.threadId, input.agent, JSON.stringify(input.payload ?? null), this.now());
    return id;
  }

  unprocessed(): Map<string, { id: string; source: string; payload: unknown }[]> {
    const rows = this.store.db
      .prepare(
        `SELECT id, source, scope_key, payload FROM working_style_observations
         WHERE processed_at IS NULL ORDER BY created_at, rowid`,
      )
      .all() as { id: string; source: string; scope_key: string; payload: string }[];
    const out = new Map<string, { id: string; source: string; payload: unknown }[]>();
    for (const row of rows) {
      const list = out.get(row.scope_key) ?? [];
      list.push({ id: row.id, source: row.source, payload: JSON.parse(row.payload) as unknown });
      out.set(row.scope_key, list);
    }
    return out;
  }

  markProcessed(ids: string[]): void {
    const stmt = this.store.db.prepare('UPDATE working_style_observations SET processed_at = ? WHERE id = ?');
    const at = this.now();
    this.store.transaction(() => {
      for (const id of ids) stmt.run(at, id);
    });
  }

  // ---- proposals ----

  addProposals(scopeKey: string, items: WriterItem[], origin: 'answer' | 'noticed', observationIds: string[]): string[] {
    const stmt = this.store.db.prepare(
      `INSERT INTO working_style_proposals
         (id, action, skill_id, name, preference, scope, scope_ref, origin, reason, observation_ids, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)`,
    );
    const ids: string[] = [];
    this.store.transaction(() => {
      for (const it of items) {
        const id = randomUUID();
        const scope: WorkingStyleScope = scopeKey === 'global' ? 'global' : it.scope;
        const scopeRef = scope === 'project' ? scopeKey : '';
        stmt.run(
          id,
          it.action,
          it.skillId ?? null,
          it.name,
          it.preference,
          scope,
          scopeRef,
          origin,
          it.reason,
          JSON.stringify(observationIds),
          this.now(),
        );
        ids.push(id);
      }
    });
    return ids;
  }

  listProposals(): WorkingStyleProposalView[] {
    const rows = this.store.db
      .prepare(`SELECT * FROM working_style_proposals WHERE status = 'proposed' ORDER BY created_at, rowid`)
      .all() as ProposalRow[];
    return rows.map((r) => ({
      id: r.id,
      action: r.action,
      ...(r.skill_id !== null ? { skillId: r.skill_id } : {}),
      name: r.name,
      preference: r.preference,
      scope: r.scope,
      scopeRef: r.scope_ref,
      origin: r.origin,
      reason: r.reason,
      createdAt: r.created_at,
    }));
  }

  approve(id: string, edits: Edits = {}): WorkingStyleSkillView {
    const p = this.store.db
      .prepare(`SELECT * FROM working_style_proposals WHERE id = ? AND status = 'proposed'`)
      .get(id) as ProposalRow | undefined;
    if (p === undefined) throw new Error(`Working-style proposal ${id} not found`);

    const target = this.target(
      edits.name ?? p.name,
      edits.preference ?? p.preference,
      edits.scope ?? p.scope,
      edits.scopeRef ?? p.scope_ref,
    );

    // An update proposal edits the referenced skill when it still exists;
    // otherwise it is treated as a create. A same-named working-style skill in
    // the same scope is updated rather than failing on the unique name.
    let skillId: string | undefined;
    if (p.action === 'update' && p.skill_id !== null && this.isWorkingStyleSkill(p.skill_id)) {
      skillId = p.skill_id;
    } else {
      skillId = this.findByIdentity(target.name, target.scope, target.scopeRef);
      if (skillId !== undefined && !this.isWorkingStyleSkill(skillId)) {
        throw new Error(`A skill named "${target.name}" already exists in this scope`);
      }
    }

    const at = this.now();
    let finalId: string;
    if (skillId !== undefined) {
      this.writeSkill(skillId, target, p.origin);
      finalId = skillId;
      this.store.db
        .prepare('UPDATE working_style_skills SET approved_at = ?, enabled = 1 WHERE skill_id = ?')
        .run(at, skillId);
    } else {
      finalId = this.createSkill(target, p.origin);
      this.store.db
        .prepare(
          `INSERT INTO working_style_skills (skill_id, enabled, applied_count, origin, approved_at)
           VALUES (?, 1, 0, ?, ?)`,
        )
        .run(finalId, p.origin, at);
    }
    this.store.db
      .prepare(`UPDATE working_style_proposals SET status = 'approved', resolved_at = ? WHERE id = ?`)
      .run(at, id);
    const view = this.view(finalId);
    this.changed();
    return view;
  }

  /**
   * `/learn <preference>`: the user stated the preference in their own words,
   * so it is saved and approved at once (no Learning LLM, no review step).
   * Applies everywhere; a same-named working-style skill is updated.
   */
  learn(text: string): WorkingStyleSkillView {
    const preference = text.replace(/\s+/g, ' ').trim().slice(0, WORKING_STYLE_LIMITS.preferenceChars).trim();
    if (preference === '') throw new Error('Say what to learn, for example: /learn Keep explanations short');
    const name = learnSkillName(preference);
    const [id] = this.addProposals('global', [{ action: 'create', name, preference, scope: 'global', reason: 'Saved with /learn' }], 'answer', []);
    return this.approve(id!);
  }

  reject(id: string): void {
    this.store.db
      .prepare(`UPDATE working_style_proposals SET status = 'rejected', resolved_at = ? WHERE id = ? AND status = 'proposed'`)
      .run(this.now(), id);
  }

  // ---- skills ----

  listSkills(): WorkingStyleSkillView[] {
    const rows = this.store.db
      .prepare('SELECT * FROM working_style_skills ORDER BY approved_at DESC, rowid DESC')
      .all() as WsSkillRow[];
    return this.views(rows);
  }

  editSkill(skillId: string, edits: Edits): WorkingStyleSkillView {
    const current = this.view(skillId);
    const target = this.target(
      edits.name ?? current.name,
      edits.preference ?? current.preference,
      edits.scope ?? current.scope,
      edits.scopeRef ?? current.scopeRef,
    );
    this.writeSkill(skillId, target, current.origin);
    const view = this.view(skillId);
    this.changed();
    return view;
  }

  setEnabled(skillId: string, enabled: boolean): void {
    this.store.db.prepare('UPDATE working_style_skills SET enabled = ? WHERE skill_id = ?').run(enabled ? 1 : 0, skillId);
    this.changed();
  }

  remove(skillId: string): void {
    if (!this.isWorkingStyleSkill(skillId)) return;
    this.store.transaction(({ db }) => {
      db.prepare('DELETE FROM working_style_skills WHERE skill_id = ?').run(skillId);
      db.prepare('DELETE FROM skill_versions WHERE skill_id = ?').run(skillId);
      db.prepare('DELETE FROM skills WHERE id = ?').run(skillId);
    });
    this.changed();
  }

  activeFor(workspaceId: string | null): WorkingStyleSkillView[] {
    const rows = this.store.db
      .prepare(
        `SELECT w.* FROM working_style_skills w JOIN skills s ON s.id = w.skill_id
         WHERE w.enabled = 1 AND s.scope = ?
         ORDER BY w.approved_at DESC, w.rowid DESC LIMIT ?`,
      );
    const cap = WORKING_STYLE_LIMITS.activePerScope;
    const global = rows.all('global', cap) as WsSkillRow[];
    const project =
      workspaceId === null
        ? []
        : (this.store.db
            .prepare(
              `SELECT w.* FROM working_style_skills w JOIN skills s ON s.id = w.skill_id
               WHERE w.enabled = 1 AND s.scope = 'project' AND s.scope_ref = ?
               ORDER BY w.approved_at DESC, w.rowid DESC LIMIT ?`,
            )
            .all(workspaceId, cap) as WsSkillRow[]);
    return this.views([...global, ...project]).sort((a, b) =>
      a.approvedAt < b.approvedAt ? 1 : a.approvedAt > b.approvedAt ? -1 : 0,
    );
  }

  /**
   * What agents are told is already known in this scope (alreadyKnown), so
   * they don't ask again: approved skills (including turned-off ones, which
   * the user doesn't want re-asked), pending proposals, and the questions or
   * noticed preferences recorded but not yet turned into proposals.
   */
  coveredNames(workspaceId: string | null): string[] {
    const names = new Set<string>();
    const refs = workspaceId === null ? [''] : ['', workspaceId];
    for (const v of this.listSkills()) {
      if (v.scope === 'global' || (workspaceId !== null && v.scopeRef === workspaceId)) names.add(v.name);
    }
    for (const p of this.listProposals()) {
      if (p.scope === 'global' || refs.includes(p.scopeRef)) names.add(p.name);
    }
    const scopeKeys = workspaceId === null ? ['global'] : ['global', workspaceId];
    for (const [scopeKey, observations] of this.unprocessed()) {
      if (!scopeKeys.includes(scopeKey)) continue;
      for (const o of observations) for (const text of observationTopics(o.payload)) names.add(text);
    }
    return [...names];
  }

  /** Number of recorded observations not yet processed by the writer. */
  pendingCount(): number {
    const row = this.store.db
      .prepare('SELECT COUNT(*) AS n FROM working_style_observations WHERE processed_at IS NULL')
      .get() as { n: number };
    return row.n;
  }

  markApplied(skillIds: string[]): void {
    const stmt = this.store.db.prepare('UPDATE working_style_skills SET applied_count = applied_count + 1 WHERE skill_id = ?');
    this.store.transaction(() => {
      for (const id of skillIds) stmt.run(id);
    });
  }

  // ---- internals ----

  /** A listener problem never fails the skill change itself. */
  private changed(): void {
    try { this.onSkillsChanged?.(); } catch (err) { console.warn('[working-style] skill change listener failed', err); }
  }

  private target(name: string, preference: string, scope: WorkingStyleScope, scopeRef: string) {
    const n = name.trim();
    const pref = preference.trim();
    if (n.length === 0 || n.length > WORKING_STYLE_LIMITS.nameChars) {
      throw new Error(`Name must be 1-${WORKING_STYLE_LIMITS.nameChars} characters`);
    }
    if (pref.length === 0 || pref.length > WORKING_STYLE_LIMITS.preferenceChars) {
      throw new Error(`Preference must be 1-${WORKING_STYLE_LIMITS.preferenceChars} characters`);
    }
    if (scope !== 'global' && scope !== 'project') throw new Error('Invalid scope');
    const ref = scope === 'project' ? scopeRef : '';
    if (scope === 'project' && ref === '') throw new Error('A project skill needs a project');
    return { name: n, preference: pref, scope, scopeRef: ref };
  }

  private findByIdentity(name: string, scope: string, scopeRef: string): string | undefined {
    const row = this.store.db
      .prepare('SELECT id FROM skills WHERE name = ? AND scope = ? AND scope_ref = ?')
      .get(name, scope, scopeRef) as { id: string } | undefined;
    return row?.id;
  }

  private isWorkingStyleSkill(skillId: string): boolean {
    return (
      this.store.db.prepare('SELECT 1 FROM working_style_skills WHERE skill_id = ?').get(skillId) !== undefined &&
      this.skills.get(skillId) !== undefined
    );
  }

  private provenance(origin: 'answer' | 'noticed') {
    return { method: origin === 'answer' ? 'user_authored' : 'inferred', source: 'working-style' } as const;
  }

  private createSkill(t: { name: string; preference: string; scope: WorkingStyleScope; scopeRef: string }, origin: 'answer' | 'noticed'): string {
    const res = this.skills.upsert({
      name: t.name,
      scope: t.scope,
      ...(t.scope === 'project' ? { scopeRef: t.scopeRef } : {}),
      body: skillBody(t.preference),
      provenance: this.provenance(origin),
      confirmed: true,
    });
    return res.skillId;
  }

  /** Writes a new version for an existing skill, moving its identity first when needed. */
  private writeSkill(
    skillId: string,
    t: { name: string; preference: string; scope: WorkingStyleScope; scopeRef: string },
    origin: 'answer' | 'noticed',
  ): void {
    const clash = this.findByIdentity(t.name, t.scope, t.scopeRef);
    if (clash !== undefined && clash !== skillId) {
      throw new Error(`A skill named "${t.name}" already exists in this scope`);
    }
    this.store.db
      .prepare('UPDATE skills SET name = ?, scope = ?, scope_ref = ?, updated_at = ? WHERE id = ?')
      .run(t.name, t.scope, t.scopeRef, this.now(), skillId);
    this.skills.upsert({
      name: t.name,
      scope: t.scope,
      ...(t.scope === 'project' ? { scopeRef: t.scopeRef } : {}),
      body: skillBody(t.preference),
      provenance: this.provenance(origin),
      confirmed: true,
    });
  }

  private view(skillId: string): WorkingStyleSkillView {
    const row = this.store.db.prepare('SELECT * FROM working_style_skills WHERE skill_id = ?').get(skillId) as WsSkillRow | undefined;
    const [v] = row === undefined ? [] : this.views([row]);
    if (v === undefined) throw new Error(`Working-style skill ${skillId} not found`);
    return v;
  }

  private views(rows: WsSkillRow[]): WorkingStyleSkillView[] {
    const out: WorkingStyleSkillView[] = [];
    for (const r of rows) {
      const skill = this.skills.get(r.skill_id);
      if (skill === undefined) continue;
      out.push({
        skillId: r.skill_id,
        name: skill.name,
        preference: skill.body.purpose,
        scope: skill.scope === 'project' ? 'project' : 'global',
        scopeRef: skill.scopeRef ?? '',
        enabled: r.enabled === 1,
        appliedCount: r.applied_count,
        origin: r.origin,
        approvedAt: r.approved_at,
      });
    }
    return out;
  }
}
