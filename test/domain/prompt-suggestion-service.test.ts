import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { SqliteStore } from '@main/db/store';
import { WorkspaceService } from '@main/domain/workspace-service';
import { AuditLog } from '@main/domain/audit-log';
import { TaskStateMachine } from '@main/orchestrator/state-machine';
import {
  PromptSuggestionService, buildSuggestionPrompt, lastReplyText, parseSuggestion, type PromptSuggestionDeps,
} from '@main/domain/prompt-suggestion-service';
import type { Task } from '@shared/domain';

describe('suggestion prompt and parsing', () => {
  it('asks for one short next message and fences the conversation as untrusted', () => {
    const prompt = buildSuggestionPrompt('Add a login page', 'Done. I added /login with a form.');
    expect(prompt).toContain('at most 15 words');
    expect(prompt).toContain('reply with NONE');
    expect(prompt).toContain('untrusted');
    expect(prompt).toContain('<user_message>\nAdd a login page\n</user_message>');
    expect(prompt).toContain('<agent_reply>\nDone. I added /login with a form.\n</agent_reply>');
  });

  it('keeps the end of a long reply, where the outcome is', () => {
    const prompt = buildSuggestionPrompt('x', `${'a'.repeat(5000)}THE END`);
    expect(prompt).toContain('THE END');
    expect(prompt.length).toBeLessThan(5000);
    expect(buildSuggestionPrompt('x', '  ')).toContain('(no reply text)');
  });

  it('cleans a model reply into a single prompt', () => {
    expect(parseSuggestion('Add tests for the login form')).toBe('Add tests for the login form');
    expect(parseSuggestion('"Add tests for the login form."')).toBe('Add tests for the login form.');
    expect(parseSuggestion('Suggested next prompt: Run the linter\nmore text')).toBe('Run the linter');
    expect(parseSuggestion('- **Deploy to staging**')).toBe('Deploy to staging');
    expect(parseSuggestion('```\nWire up the API\n```')).toBe('Wire up the API');
  });

  it('rejects empty, NONE, refusals and over-long replies', () => {
    expect(parseSuggestion(undefined)).toBeUndefined();
    expect(parseSuggestion('   \n ')).toBeUndefined();
    expect(parseSuggestion('NONE')).toBeUndefined();
    expect(parseSuggestion('none.')).toBeUndefined();
    expect(parseSuggestion("I can't help with that")).toBeUndefined();
    expect(parseSuggestion('ok')).toBeUndefined();
    expect(parseSuggestion('word '.repeat(60))).toBeUndefined();
  });
});

describe('PromptSuggestionService', () => {
  let store: SqliteStore;
  let machine: TaskStateMachine;
  let workspaceId: string;

  beforeEach(async () => {
    store = new SqliteStore(':memory:');
    await store.migrate();
    workspaceId = new WorkspaceService(store).create({ name: 'W', rootPath: tmpdir() }).id;
    machine = new TaskStateMachine(store, new AuditLog(store));
  });
  afterEach(() => { store.close(); });

  let clock = 0;
  function insertTask(state: Task['state'], parent?: string): string {
    const id = randomUUID();
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();
    const threadId = parent !== undefined ? (store.db.prepare('SELECT coalesce(thread_id, id) AS t FROM tasks WHERE id = ?').get(parent) as { t: string }).t : id;
    store.db.prepare(`INSERT INTO tasks (id, workspace_id, objective, state, acceptance_criteria, context_refs, created_at, updated_at, parent_task_id, thread_id)
      VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?)`).run(id, workspaceId, `objective ${id.slice(0, 4)}`, state, at, at, parent ?? null, threadId);
    return id;
  }
  function reply(taskId: string, message: string): void {
    store.db.prepare("INSERT INTO task_events (id, task_id, kind, payload, created_at) VALUES (?, ?, 'stream', ?, ?)")
      .run(randomUUID(), taskId, JSON.stringify({ kind: 'log', data: { kind: 'reply', message } }), new Date().toISOString());
  }
  function service(overrides: Partial<PromptSuggestionDeps> = {}): { svc: PromptSuggestionService; calls: { prompt: string; pin: unknown }[] } {
    const calls: { prompt: string; pin: unknown }[] = [];
    const svc = new PromptSuggestionService({
      store,
      getTask: (id) => machine.getTask(id),
      generate: async (prompt, _description, pin) => { calls.push({ prompt, pin }); return 'Add tests for it'; },
      pinFor: () => ({ agentId: 'codex', model: 'gpt-x' }),
      ...overrides,
    });
    return { svc, calls };
  }

  it('generates once per task from the last prompt and final reply, pinned to the thread agent, and caches it', async () => {
    const id = insertTask('COMPLETED');
    reply(id, 'Implemented the parser.');
    const { svc, calls } = service();
    expect(await svc.suggest(id)).toBe('Add tests for it');
    expect(await svc.suggest(id)).toBe('Add tests for it');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.prompt).toContain('Implemented the parser.');
    expect(calls[0]!.prompt).toContain(machine.getTask(id)!.objective);
    expect(calls[0]!.pin).toEqual({ agentId: 'codex', model: 'gpt-x' });
    expect(lastReplyText(store, id)).toBe('Implemented the parser.');
  });

  it('caches an unusable answer too, so a task is never asked twice', async () => {
    const id = insertTask('COMPLETED');
    let asked = 0;
    const { svc } = service({ generate: async () => { asked += 1; return 'NONE'; } });
    expect(await svc.suggest(id)).toBeUndefined();
    expect(await svc.suggest(id)).toBeUndefined();
    expect(asked).toBe(1);
  });

  it('only suggests for the idle, completed end of a local thread', async () => {
    const running = insertTask('RUNNING');
    const failed = insertTask('FAILED');
    const root = insertTask('COMPLETED');
    insertTask('COMPLETED', root); // a follow-up exists: the root is no longer the thread's end
    const remote = insertTask('COMPLETED');
    let asked = 0;
    const { svc } = service({ generate: async () => { asked += 1; return 'Do more'; }, isRemote: (task) => task.id === remote });
    expect(await svc.suggest(running)).toBeUndefined();
    expect(await svc.suggest(failed)).toBeUndefined();
    expect(await svc.suggest(root)).toBeUndefined();
    expect(await svc.suggest(remote)).toBeUndefined();
    expect(await svc.suggest(randomUUID())).toBeUndefined();
    expect(asked).toBe(0);
    // Ineligible tasks are not cached: once a running task completes it gets one.
    store.db.prepare("UPDATE tasks SET state = 'COMPLETED' WHERE id = ?").run(running);
    expect(await svc.suggest(running)).toBe('Do more');
    expect(asked).toBe(1);
  });

  it('gives up after the timeout and on generation errors', async () => {
    const slow = insertTask('COMPLETED');
    const { svc } = service({ timeoutMs: 20, generate: () => new Promise((resolve) => { setTimeout(() => { resolve('Too late'); }, 500); }) });
    expect(await svc.suggest(slow)).toBeUndefined();
    const broken = insertTask('COMPLETED');
    expect(await service({ generate: () => Promise.reject(new Error('quota')) }).svc.suggest(broken)).toBeUndefined();
  });
});
