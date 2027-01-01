import type { AttachmentService } from '../attachments/attachment-service';
import type { Store } from '../db/types';
import type { Orchestrator } from './orchestrator';
import type { PermissionService } from '../domain/permission-service';
import type { ManagedStorage } from '../storage/managed-storage';
import { MAX_VIEWABLE_BYTES, type FileBytes } from '@shared/file-preview';
import { fileMimeType } from '../artifacts/file-preview';
import type { ArtifactPreview, ArtifactSummary, ContextUsage, LimitWait, TaskDetails, TaskVerification } from '@shared/task-view';
import { contextFromEvent, knownContextWindow } from '@shared/context-usage';
import type { Task, TaskEvent, TaskStep } from '@shared/domain';
import { redact } from '../ipc/redaction';
import { taskUsage } from '../usage/usage';
import type { ContextWindowLookup, PriceLookup } from '../usage/pricing';
import type { TaskPlanView } from '@shared/plan';
import { rowToTask, TASK_SELECT, type TaskRow } from './task-rows';
import { sinceContextBoundary } from './thread-context';

/** The model/effort a step's agent ran with, from its stored execution input. */
function stepRun(raw: unknown, adapterId: unknown): { run: NonNullable<TaskStep['run']> } | Record<string, never> {
  if (typeof raw !== 'string' || typeof adapterId !== 'string') return {};
  try {
    const input = JSON.parse(raw) as { runs?: Record<string, NonNullable<TaskStep['run']>>; models?: Record<string, string>; efforts?: Record<string, string>; difficulty?: string };
    const key = adapterId.startsWith('remote:') ? 'codex' : adapterId;
    const run = input.runs?.[key];
    if (run !== undefined) return { run };
    const model = input.models?.[key];
    const effort = input.efforts?.[key];
    return model !== undefined || effort !== undefined ? { run: { ...(model ? { model } : {}), ...(effort ? { effort } : {}), source: 'settings' } } : {};
  } catch { return {}; }
}

export class TaskQueries {
  constructor(private readonly store:Store,private readonly orchestrator:Orchestrator,
    private readonly permissions:PermissionService,private readonly storage:ManagedStorage,
    /** Plan-mode view of a task (null for a single-agent task). */
    private readonly planView?: (taskId: string) => TaskPlanView | null,
    private readonly attachments?: AttachmentService,
    /** Public model prices for token-cost estimates in usage totals. */
    private readonly pricing?: PriceLookup,
    /** The usage-limit wait a task is parked on, if any. */
    private readonly limitWait?: (taskId: string) => LimitWait | undefined,
    /** Published model context windows (tokens) when a CLI omits window size. */
    private readonly contextWindow?: ContextWindowLookup) {}

  list(input: {workspaceId?:string;limit?:number} = {}): Task[] {
    const rows = this.store.db.prepare(`${TASK_SELECT} ${input.workspaceId ? 'WHERE workspace_id = ?' : ''}
      ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...(input.workspaceId ? [input.workspaceId] : []), input.limit ?? 100) as TaskRow[];
    return rows.map(rowToTask);
  }

  /** Every task in a conversation thread, oldest first. */
  thread(threadId: string): Task[] {
    const rows = this.store.db.prepare(`${TASK_SELECT} WHERE thread_id = ? OR id = ?
      ORDER BY created_at ASC, rowid ASC LIMIT 200`).all(threadId, threadId) as TaskRow[];
    return rows.map(rowToTask).filter((t) => (t.threadId ?? t.id) === threadId);
  }

  details(id: string): TaskDetails {
    const task = this.orchestrator.getTask(id);
    if (!task) throw new Error(`Task ${id} not found`);
    const rows = this.store.db.prepare('SELECT * FROM task_steps WHERE task_id = ? ORDER BY ordinal').all(id) as Record<string,unknown>[];
    const steps:TaskStep[] = rows.map((r)=>({id:r['id'] as string,taskId:id,ordinal:r['ordinal'] as number,
      description:r['description'] as string,dependsOn:JSON.parse(r['depends_on'] as string) as string[],
      status:r['status'] as TaskStep['status'],
      ...(r['assigned_adapter_id'] ? {assignedAdapterId:r['assigned_adapter_id'] as string}:{}),
      ...(r['started_at'] ? {startedAt:r['started_at'] as string}:{}),
      ...(r['ended_at'] ? {endedAt:r['ended_at'] as string}:{}),
      ...stepRun(r['execution_input'], r['assigned_adapter_id']),
    }));
    // Several agents stream into a plan task at once, so keep more history.
    const eventLimit = steps.length > 1 ? 3000 : 500;
    const eventRows = this.store.db.prepare('SELECT * FROM (SELECT rowid,* FROM task_events WHERE task_id=? ORDER BY rowid DESC LIMIT ?) ORDER BY rowid').all(id, eventLimit) as Record<string,unknown>[];
    const events:TaskEvent[] = eventRows.map((r)=>({id:r['id'] as string,taskId:id,
      ...(r['step_id'] ? {stepId:r['step_id'] as string}:{}),kind:r['kind'] as TaskEvent['kind'],
      payload:redact(JSON.parse(r['payload'] as string)),createdAt:r['created_at'] as string}));
    const artifacts = new Map<string,ArtifactSummary>();
    // Query artifact references separately so old outputs stay visible even after long streams.
    // Check explicit kind='artifact' rows (indexed on (task_id, kind)) plus any stream events
    // carrying an artifactId via fast substring pre-filter before json_extract.
    const artifactRows = this.store.db.prepare(
      `SELECT step_id,payload,created_at FROM task_events WHERE task_id=? AND kind='artifact'
       UNION ALL
       SELECT step_id,payload,created_at FROM task_events WHERE task_id=? AND kind='stream' AND instr(payload,'"artifactId"')>0 AND json_extract(payload,'$.artifactId') IS NOT NULL`,
    ).all(id, id) as {step_id:string|null;payload:string;created_at:string}[];
    for (const row of artifactRows) {
      const payload = JSON.parse(row.payload) as Record<string,unknown>;
      if (typeof payload['artifactId'] !== 'string') continue;
      artifacts.set(payload['artifactId'],{id:payload['artifactId'],createdAt:row.created_at,
        ...(row.step_id ? {stepId:row.step_id}:{}),
        ...(typeof payload['name']==='string' ? {name:payload['name']}:{}),
        ...(typeof payload['contentType']==='string' ? {mimeType:payload['contentType']}:{}),
        ...(typeof payload['byteLength']==='number' ? {sizeBytes:payload['byteLength']}:{}),
        ...(payload['delivered']===true ? {delivered:true}:{}),
      });
    }
    // Verification checkpoints are written on non-RUNNING transitions; excluding
    // RUNNING skips hundreds/thousands of per-stream execution checkpoints.
    const checkpoint = this.store.db.prepare(`SELECT * FROM checkpoints WHERE task_id=? AND state != 'RUNNING'
      AND (json_type(snapshot,'$.criteria')='array' OR json_extract(snapshot,'$.verificationFinished')=0)
      ORDER BY rowid DESC LIMIT 1`).get(id) as {id:string;verified:number;snapshot:string}|undefined;
    let verification:TaskVerification|null = null;
    if (checkpoint) {
      const snap = JSON.parse(checkpoint.snapshot) as Record<string,unknown>;
      verification = {checkpointId:checkpoint.id,verified:checkpoint.verified===1,finished:snap['verificationFinished']!==false,
        criteria:(snap['criteria'] ?? []) as TaskVerification['criteria'],
        ...(typeof snap['verifiedAt']==='string' ? {verifiedAt:snap['verifiedAt']}:{}),
      };
    }
    const approvalIds = this.store.db.prepare('SELECT id, status FROM approval_requests WHERE task_id=? ORDER BY rowid').all(id) as {id:string;status:string}[];
    if (approvalIds.some((r) => r.status === 'pending')) this.permissions.expireTimedOut();
    const approvals = approvalIds.map((r)=>this.permissions.getApproval(r.id)!);
    const plan = this.planView?.(id) ?? null;
    const usage = taskUsage(this.store, id, this.pricing);
    const limitWait = this.limitWait?.(id);
    const context = this.contextUsage(task, steps);
    // `events` are already redacted above; avoid walking & regex-scanning all
    // 500–3,000 events a second time on every details read.
    const redactedMeta = redact({task,steps,artifacts:[...artifacts.values()],attachments:this.attachments?.listTask(id) ?? [],approvals,verification,plan,usage,
      ...(limitWait !== undefined ? { limitWait } : {}), ...(context !== undefined ? { context } : {})}) as Omit<TaskDetails, 'events'>;
    return { ...redactedMeta, events };
  }

  /**
   * The latest context-window report for this turn or an earlier turn in the
   * same thread (since the last `/clear` or `/compact`), read outside the event
   * page so long runs keep it. Falls back to recorded `agent_usage` when an
   * adapter only emits token usage, and fills missing `windowTokens` from the
   * model catalogue when known.
   */
  private contextUsage(task: Task, steps: TaskStep[]): ContextUsage | undefined {
    const threadId = task.threadId ?? task.id;
    const rawTurns = this.store.db.prepare(
      `SELECT id, json_extract(run_options, '$.contextBoundary') AS boundary FROM tasks
       WHERE (thread_id = ? OR id = ?)
         AND (json_extract(run_options, '$.supersededBy') IS NULL OR id = ?)
       ORDER BY created_at ASC, rowid ASC`,
    ).all(threadId, threadId, task.id) as { id: string; boundary: string | null }[];
    const currentIndex = rawTurns.findIndex((row) => row.id === task.id);
    const upToCurrent = currentIndex >= 0 ? rawTurns.slice(0, currentIndex + 1) : [{ id: task.id, boundary: null }];
    const activeIds = sinceContextBoundary(upToCurrent).map((row) => row.id);
    if (activeIds.length === 0) return undefined;

    let latest: ContextUsage | undefined;
    let latestTaskId: string | undefined;
    let latestModel: string | undefined;

    for (let index = activeIds.length - 1; index >= 0; index -= 1) {
      const turnId = activeIds[index]!;
      const rows = this.store.db.prepare(
        `SELECT step_id, payload, created_at FROM task_events WHERE task_id=? AND kind='stream' AND instr(payload,'"context"')>0
         ORDER BY rowid DESC LIMIT 20`,
      ).all(turnId) as { step_id: string | null; payload: string; created_at: string }[];
      for (const row of rows) {
        let usage: ContextUsage | undefined;
        try { usage = contextFromEvent({ kind: 'stream', payload: JSON.parse(row.payload) as unknown, createdAt: row.created_at }); } catch { continue; }
        if (usage === undefined) continue;
        if (latest === undefined) {
          const step = turnId === task.id ? steps.find((s) => s.id === row.step_id) : undefined;
          let adapterId = step?.assignedAdapterId;
          let model = step?.run?.model;
          if (adapterId === undefined && row.step_id !== null) {
            const stepRow = this.store.db.prepare('SELECT assigned_adapter_id, execution_input FROM task_steps WHERE id = ?')
              .get(row.step_id) as { assigned_adapter_id: string | null; execution_input: string | null } | undefined;
            adapterId = stepRow?.assigned_adapter_id ?? undefined;
            model = stepRun(stepRow?.execution_input, adapterId).run?.model;
          }
          latest = { ...usage, ...(adapterId !== undefined ? { adapterId } : {}) };
          latestTaskId = turnId;
          latestModel = model;
        }
        if (latest.windowTokens !== undefined) break;
        if (usage.windowTokens !== undefined) { latest = { ...latest, windowTokens: usage.windowTokens }; break; }
      }
      if (latest?.windowTokens !== undefined) break;
    }

    if (latest !== undefined && latest.windowTokens === undefined) {
      if (latestModel === undefined && latestTaskId !== undefined) {
        const usageRow = this.store.db.prepare(
          'SELECT model, adapter_id FROM agent_usage WHERE task_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1',
        ).get(latestTaskId) as { model: string | null; adapter_id: string } | undefined;
        latestModel = usageRow?.model ?? undefined;
        if (latest.adapterId === undefined && usageRow?.adapter_id) {
          latest = { ...latest, adapterId: usageRow.adapter_id };
        }
      }
      const windowTokens = this.contextWindow?.(latestModel, latest.adapterId) ?? knownContextWindow(latestModel, latest.adapterId);
      if (windowTokens !== undefined && windowTokens > 0) {
        latest = { ...latest, windowTokens };
      }
    }

    return latest;
  }

  /** Direct artifact lookup for a single task without loading/redacting full task details. */
  private findArtifact(taskId: string, artifactId: string): ArtifactSummary | undefined {
    const rows = this.store.db.prepare(
      `SELECT step_id, payload, created_at FROM task_events
       WHERE task_id = ? AND kind IN ('artifact', 'stream') AND instr(payload, ?) > 0`,
    ).all(taskId, artifactId) as { step_id: string | null; payload: string; created_at: string }[];
    for (const row of rows) {
      let payload: Record<string, unknown>;
      try { payload = JSON.parse(row.payload) as Record<string, unknown>; } catch { continue; }
      if (payload['artifactId'] !== artifactId) continue;
      return {
        id: artifactId,
        createdAt: row.created_at,
        ...(row.step_id ? { stepId: row.step_id } : {}),
        ...(typeof payload['name'] === 'string' ? { name: payload['name'] } : {}),
        ...(typeof payload['contentType'] === 'string' ? { mimeType: payload['contentType'] } : {}),
        ...(typeof payload['byteLength'] === 'number' ? { sizeBytes: payload['byteLength'] } : {}),
        ...(payload['delivered'] === true ? { delivered: true } : {}),
      };
    }
    return undefined;
  }

  /** A task output's bytes, for the in-app viewer and Download. */
  artifactFile(input:{taskId:string;artifactId:string}):FileBytes {
    const artifact = this.findArtifact(input.taskId, input.artifactId);
    if (artifact === undefined) throw new Error('Artifact does not belong to this task');
    const buffer = this.storage.get(input.artifactId);
    if (buffer.length > MAX_VIEWABLE_BYTES) throw new Error('This file is too large to open here');
    const fileName = artifact.name ?? 'output.txt';
    return {fileName,mimeType:artifact.mimeType ?? fileMimeType(fileName,buffer),sizeBytes:buffer.length,dataBase64:buffer.toString('base64')};
  }

  readArtifact(input:{taskId:string;artifactId:string}):ArtifactPreview {
    if (this.findArtifact(input.taskId, input.artifactId) === undefined) throw new Error('Artifact does not belong to this task');
    const buffer = this.storage.get(input.artifactId);
    if (buffer.subarray(0,4096).includes(0)) throw new Error('Binary artifact cannot be previewed as text');
    const limit=128*1024;
    return {text:redact(buffer.subarray(0,limit).toString('utf8')) as string,truncated:buffer.length>limit};
  }
}
