import { randomUUID } from 'node:crypto';
import type { RunOptions } from '@shared/agent-models';
import { COMPACT_PROMPT, NATIVE_COMPACT_AGENTS, type Restorable, type SessionCommand, type SessionCommandResult } from '@shared/conversation';
import type { Task } from '@shared/domain';
import type { AttachmentService } from '../attachments/attachment-service';
import type { Store } from '../db/types';
import type { TaskEventEmitter } from './event-emitter';
import type { Orchestrator } from './orchestrator';
import { isTerminal } from './state-machine';
import type { TaskRunner } from './task-runner';
import { lastAdapterFor } from './thread-context';

// Conversation controls for Work threads, built on the TaskRunner:
//
// * Edit and rewind: editing an earlier prompt marks that turn and every later
//   one superseded (kept, never deleted; `run_options.supersededBy`) and runs
//   the edited prompt as the next turn. The edited turn sees only the turns
//   before the edited one and never resumes the provider session that saw
//   the superseded turns (thread-context.ts).
// * Session commands: /clear and /compact set a context boundary
//   (`run_options.contextBoundary`) so the next turn starts a fresh provider
//   session; /compact first runs a summary turn that seeds it. /restart stops
//   the agent process working in the thread and runs that message again.

export interface TurnFiles {
  available(task: Task): Promise<Restorable>;
  restore(task: Task): Promise<void>;
}

interface Deps {
  store: Store;
  orchestrator: Pick<Orchestrator, 'getTask' | 'cancelTask'>;
  runner: Pick<TaskRunner, 'create' | 'waitForIdle' | 'isRunning' | 'listQueuedMessages'>;
  emitter: TaskEventEmitter;
  attachments?: Pick<AttachmentService, 'listTask'>;
  files?: TurnFiles;
  /** Remote agents run on another machine; their process cannot be restarted here. */
  isRemote?: (adapterId: string) => boolean;
}

export class ConversationControl {
  constructor(private readonly deps: Deps) {}

  private task(id: string): Task {
    const task = this.deps.orchestrator.getTask(id);
    if (task === undefined) throw new Error('That message was not found.');
    return task;
  }

  private newest(threadId: string): Task {
    const row = this.deps.store.db.prepare('SELECT id FROM tasks WHERE thread_id = ? OR id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(threadId, threadId) as { id: string } | undefined;
    if (row === undefined) throw new Error('That thread was not found.');
    return this.task(row.id);
  }

  private idle(task: Task): boolean {
    return isTerminal(task.state) && !this.deps.runner.isRunning(task.id);
  }

  private requireIdle(threadId: string, action: string): Task {
    const newest = this.newest(threadId);
    if (!this.idle(newest)) throw new Error(`Wait for the agent to finish, or stop it, before you ${action}.`);
    if (this.deps.runner.listQueuedMessages(threadId).length > 0) throw new Error(`Send or remove the queued messages before you ${action}.`);
    return newest;
  }

  private setOption(taskId: string, key: 'supersededBy' | 'contextBoundary', value: string | null): void {
    const path = `$.${key}`;
    if (value === null) this.deps.store.db.prepare('UPDATE tasks SET run_options = json_remove(run_options, ?) WHERE id = ? AND run_options IS NOT NULL').run(path, taskId);
    else this.deps.store.db.prepare("UPDATE tasks SET run_options = json_set(coalesce(run_options, '{}'), ?, ?) WHERE id = ?").run(path, value, taskId);
  }

  private emit(taskIds: readonly string[]): void {
    for (const id of taskIds) {
      try { this.deps.emitter.emit('task.updated', this.deps.orchestrator.getTask(id)); } catch { /* the renderer is optional */ }
    }
  }

  private attachmentIds(taskId: string): string[] {
    return this.deps.attachments?.listTask(taskId).map((ref) => ref.id) ?? [];
  }

  /** Whether "Also restore files" can be offered for this turn. */
  async restorable(taskId: string): Promise<Restorable> {
    const task = this.task(taskId);
    if (this.deps.files === undefined) return { available: false, reason: 'Restoring files is not available here.' };
    return this.deps.files.available(task);
  }

  /** Edit an earlier prompt: supersede it and every later turn, then run the edit as the next turn. */
  async rewind(input: {
    taskId: string; objective: string; restoreFiles: boolean;
    agentId?: string; runOptions?: RunOptions; attachmentIds?: readonly string[];
  }): Promise<Task> {
    const target = this.task(input.taskId);
    if (target.supersededBy !== undefined) throw new Error('That message was already replaced by an edit.');
    const threadId = target.threadId ?? target.id;
    const objective = input.objective.trim();
    if (objective.length < 1 || objective.length > 10_000) throw new Error('Message must be 1–10,000 characters.');
    const newest = this.requireIdle(threadId, 'edit a message');
    const rows = this.deps.store.db.prepare(`SELECT id FROM tasks WHERE (thread_id = ? OR id = ?)
      AND json_extract(run_options, '$.supersededBy') IS NULL ORDER BY created_at ASC, rowid ASC`).all(threadId, threadId) as { id: string }[];
    const from = rows.findIndex((row) => row.id === target.id);
    if (from < 0) throw new Error('Only messages in this thread can be edited.');
    const replaced = rows.slice(from).map((row) => row.id);
    if (input.restoreFiles) {
      if (this.deps.files === undefined) throw new Error('Restoring files is not available here.');
      await this.deps.files.restore(target);
    }
    // Hide the replaced turns from the history the edit runs with before it
    // can start; point them at the new turn once it exists.
    const pending = `edit:${randomUUID()}`;
    for (const id of replaced) this.setOption(id, 'supersededBy', pending);
    let created: Task;
    try {
      created = await this.deps.runner.create({
        workspaceId: target.workspaceId, objective, parentTaskId: newest.id,
        attachmentIds: input.attachmentIds ?? this.attachmentIds(target.id),
        ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
        ...(input.runOptions !== undefined ? { runOptions: input.runOptions } : {}),
      });
    } catch (error) {
      for (const id of replaced) this.setOption(id, 'supersededBy', null);
      throw error;
    }
    this.deps.store.db.prepare("UPDATE tasks SET run_options = json_set(run_options, '$.supersededBy', ?) WHERE json_extract(run_options, '$.supersededBy') = ?")
      .run(created.id, pending);
    this.emit(replaced);
    return this.deps.orchestrator.getTask(created.id) ?? created;
  }

  async session(taskId: string, command: SessionCommand): Promise<SessionCommandResult> {
    const anchor = this.task(taskId);
    const threadId = anchor.threadId ?? anchor.id;
    if (command === 'restart') return this.restart(threadId);
    const newest = this.requireIdle(threadId, `use /${command}`);
    if (command === 'clear') {
      this.setOption(newest.id, 'contextBoundary', 'clear');
      this.emit([newest.id]);
      return { notice: 'The next message starts a fresh agent session. Earlier messages stay here.' };
    }
    // No current adapter keeps a session open between turns, so compaction
    // is a summary turn whose reply seeds the next, fresh session.
    const agent = lastAdapterFor(this.deps.store, newest.id);
    if (agent !== undefined && NATIVE_COMPACT_AGENTS.has(agent)) throw new Error('Native compaction is not connected yet.');
    const created = await this.deps.runner.create({ workspaceId: newest.workspaceId, objective: COMPACT_PROMPT, parentTaskId: newest.id });
    this.setOption(created.id, 'contextBoundary', 'compact');
    this.emit([created.id]);
    return { notice: 'Summarizing the conversation. The next message continues from the summary in a fresh session.', taskId: created.id };
  }

  private async restart(threadId: string): Promise<SessionCommandResult> {
    const newest = this.newest(threadId);
    if (this.idle(newest)) throw new Error('No agent process is running in this thread. Your next message starts a new one.');
    const agent = lastAdapterFor(this.deps.store, newest.id);
    if (agent !== undefined && this.deps.isRemote?.(agent) === true) throw new Error('This agent runs on a remote host; stop the message instead.');
    await this.deps.orchestrator.cancelTask(newest.id);
    await this.deps.runner.waitForIdle(newest.id);
    const created = await this.deps.runner.create({
      workspaceId: newest.workspaceId, objective: newest.objective, parentTaskId: newest.id,
      // A follow-up continues on the same agent when it is still available.
      acceptanceCriteria: newest.acceptanceCriteria, attachmentIds: this.attachmentIds(newest.id),
    });
    return { notice: 'Restarted the agent and sent the message again.', taskId: created.id };
  }
}
