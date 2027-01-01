import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import { z } from 'zod';
import {
  isInvokeChannel,
  MAX_IPC_PAYLOAD_BYTES,
  type EventChannel,
  type InvokeChannel,
  type IpcError,
  type IpcResult,
} from '@shared/ipc-contract';
import type { AuditSink } from './audit-sink';
import { noopAuditSink } from './audit-sink';
import { redact } from './redaction';

// The validated IPC surface. `withValidation` is the single wrapper every
// handler passes through:
//   1. reject payloads over 1 MiB *before* parsing (cheap DoS guard),
//   2. parse with the channel's Zod schema, returning a typed error on failure
//      without ever running the handler,
//   3. run the handler and wrap its result as IpcSuccess,
//   4. convert thrown handler errors into a typed IpcError.
//
// The router additionally drops any channel outside the allowlist, auditing the
// attempt, and only ever emits redacted payloads to the renderer.

function byteLength(payload: unknown, limit = MAX_IPC_PAYLOAD_BYTES, seen = new Set<object>()): number {
  if (payload === undefined || payload === null) return 0;
  if (payload instanceof Uint8Array) return payload.byteLength;
  if (typeof payload === 'string') return Buffer.byteLength(payload, 'utf8');
  if (typeof payload === 'number' || typeof payload === 'boolean') return 8;
  if (typeof payload !== 'object') return limit + 1;
  // `seen` holds only the ancestors of this value: a true cycle is rejected,
  // but an object referenced twice (structured clone preserves shared
  // references, e.g. plan mode's runOptions.main also sitting in
  // runOptions.agents) is legitimately counted once per use.
  if (seen.has(payload)) return limit + 1;
  seen.add(payload);
  try {
    let total = 0;
    if (Array.isArray(payload)) {
      for (const item of payload) {
        total += byteLength(item, limit - total, seen);
        if (total > limit) return total;
      }
      return total;
    }
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      total += Buffer.byteLength(key, 'utf8') + byteLength(value, limit - total, seen);
      if (total > limit) return total;
    }
    return total;
  } finally {
    seen.delete(payload);
  }
}

function fail(error: IpcError['error']): IpcError {
  return { ok: false, error };
}

export type ValidatedHandler<TIn, TOut> = (
  event: IpcMainInvokeEvent,
  input: TIn,
) => Promise<TOut> | TOut;

/**
 * Wrap a handler with size-limit enforcement and Zod validation. The returned
 * function is what gets registered with `ipcMain.handle`; it always resolves
 * to an `IpcResult` and never throws across the IPC boundary.
 */
export function withValidation<TSchema extends z.ZodTypeAny, TOut>(
  schema: TSchema,
  handler: ValidatedHandler<z.infer<TSchema>, TOut>,
  options: { channel?: string; audit?: AuditSink; maxPayloadBytes?: number } = {},
): (event: IpcMainInvokeEvent, payload: unknown) => Promise<IpcResult<TOut>> {
  const audit = options.audit ?? noopAuditSink;
  const channel = options.channel;
  const maxPayloadBytes = options.maxPayloadBytes ?? MAX_IPC_PAYLOAD_BYTES;

  return async (event, payload): Promise<IpcResult<TOut>> => {
    if (byteLength(payload, maxPayloadBytes) > maxPayloadBytes) {
      audit.append({
        actor: 'orchestrator',
        action: 'ipc.payload_too_large',
        ...(channel !== undefined ? { target: channel } : {}),
        redactedPayload: { bytes: 'over_limit' },
      });
      return fail({
        code: 'payload_too_large',
        message: `Payload exceeds ${maxPayloadBytes} bytes`,
        ...(channel !== undefined ? { channel } : {}),
      });
    }

    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      return fail({
        code: 'validation_failed',
        message: 'Payload failed validation',
        ...(channel !== undefined ? { channel } : {}),
        issues,
      });
    }

    try {
      const value = await handler(event, parsed.data as z.infer<TSchema>);
      return { ok: true, value };
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === 'string' && err.trim().length > 0
            ? err.trim()
            : 'Handler failed';
      return fail({
        code: 'handler_error',
        message,
        ...(channel !== undefined ? { channel } : {}),
      });
    }
  };
}

export interface RouterDeps {
  /** Electron ipcMain, or omitted in headless Node mode. */
  ipcMain?: Pick<IpcMain, 'handle'>;
  audit?: AuditSink;
}

/**
 * Optional remote proxy installed when the desktop app is controlling a
 * remote headless Conductor host. Calls for non-local-only channels are
 * forwarded to the remote host instead of running locally.
 */
export interface RemoteRouterProxy {
  invoke(channel: string, payload: unknown): Promise<IpcResult<unknown>>;
}

/**
 * The IpcRouter registers validated handlers on allowlisted channels only and
 * emits redacted events to a target WebContents. Registering a non-allowlisted
 * channel is refused and audited; the handler is never installed.
 */
export class IpcRouter {
  private readonly ipcMain: Pick<IpcMain, 'handle'> | undefined;
  private readonly audit: AuditSink;
  private readonly registered = new Set<InvokeChannel>();
  private readonly handlers = new Map<string, (event: IpcMainInvokeEvent, payload: unknown) => Promise<IpcResult<unknown>>>();
  private readonly localOnlyChannels = new Set<string>();
  private remoteProxy: RemoteRouterProxy | undefined;

  constructor(deps: RouterDeps = {}) {
    this.ipcMain = deps.ipcMain;
    this.audit = deps.audit ?? noopAuditSink;
  }

  /** Route non-local IPC calls through a connected remote Conductor host. */
  setRemoteProxy(proxy: RemoteRouterProxy | undefined): void {
    this.remoteProxy = proxy;
  }

  /**
   * Register a validated handler for an allowlisted invoke channel. Pass the
   * channel's schema from `INVOKE_SCHEMAS`.
   */
  handle<TSchema extends z.ZodTypeAny, TOut>(
    channel: string,
    schema: TSchema,
    handler: ValidatedHandler<z.infer<TSchema>, TOut>,
    options: { maxPayloadBytes?: number; localOnly?: boolean } = {},
  ): void {
    if (!isInvokeChannel(channel)) {
      this.audit.append({
        actor: 'orchestrator',
        action: 'ipc.channel_rejected',
        target: channel,
        redactedPayload: { reason: 'not_in_allowlist' },
      });
      return;
    }
    this.registered.add(channel);
    if (options.localOnly === true) this.localOnlyChannels.add(channel);
    const wrapped = withValidation(schema, handler, { channel, audit: this.audit, ...options });
    this.handlers.set(channel, wrapped);
    this.ipcMain?.handle(channel, (event, payload) => {
      if (this.remoteProxy !== undefined && !this.localOnlyChannels.has(channel)) {
        return this.remoteProxy.invoke(channel, payload);
      }
      return wrapped(event, payload);
    });
  }

  /**
   * Run a registered handler from the main process (the phone/remote bridge), with
   * the same size limit, validation and error handling as a renderer call.
   * There is no renderer event, so handlers must not rely on one.
   */
  invoke(channel: string, payload: unknown): Promise<IpcResult<unknown>> {
    const handler = this.handlers.get(channel);
    if (handler === undefined) return Promise.resolve(fail({ code: 'handler_error', message: 'Unknown action', channel }));
    return handler({} as IpcMainInvokeEvent, payload);
  }

  /** Emit a redacted event to the renderer over an allowlisted event channel. */
  emit(target: WebContents, channel: EventChannel, payload: unknown): void {
    // While connected to a remote Conductor host, suppress local background
    // events (except theme changes) so they don't mix into the remote view.
    if (this.remoteProxy !== undefined && channel !== 'theme.changed') return;
    target.send(channel, redact(payload));
  }

  /**
   * Emit an already-redacted payload over an allowlisted event channel,
   * avoiding duplicate deep-clone + regex scans on hot streaming paths or
   * multi-window broadcasts.
   */
  emitPreRedacted(target: WebContents, channel: EventChannel, payload: unknown): void {
    if (this.remoteProxy !== undefined && channel !== 'theme.changed') return;
    target.send(channel, payload);
  }

  /** Emit a redacted event forwarded from a connected remote Conductor host. */
  emitRemote(target: WebContents, channel: EventChannel, payload: unknown): void {
    target.send(channel, redact(payload));
  }

  /** Channels that have been successfully registered (for tests/diagnostics). */
  registeredChannels(): InvokeChannel[] {
    return [...this.registered];
  }
}
