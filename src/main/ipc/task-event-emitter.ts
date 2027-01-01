import type { WebContents } from 'electron';
import { redact } from './redaction';
import type { IpcRouter } from './router';
import type {
  TaskEventChannel,
  TaskEventEmitter,
} from '../orchestrator/event-emitter';

// The production {@link TaskEventEmitter}: relays the orchestrator's RUNNING
// execution events (`task.updated`, `task.stream`) to the renderer through the
// IPC router, which redacts every payload before it leaves the main process.
//
// The orchestrator is composed at bootstrap, before the BrowserWindow exists,
// so this emitter resolves the target `WebContents` lazily through a settable
// resolver (mirroring the theme relay's `getWebContents` seam). `index.ts`
// installs the resolver once the window is created; until then — and after the
// window is destroyed — emits are silently dropped so execution never depends
// on a live renderer and an emit can never throw back into the execution loop.

export class IpcTaskEventEmitter implements TaskEventEmitter {
  private getWebContents: () => WebContents | null = () => null;
  private readonly listeners = new Set<(channel: TaskEventChannel, payload: unknown) => void>();

  constructor(private readonly router: IpcRouter) {}

  /** Install the resolver that locates the live renderer target. */
  setWebContentsResolver(resolver: () => WebContents | null): void {
    this.getWebContents = resolver;
  }

  /** Hear every event in this process too, whether or not a window is open. */
  subscribe(listener: (channel: TaskEventChannel, payload: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(channel: TaskEventChannel, payload: unknown): void {
    // Redact once per emission so the primary window and every detached
    // listener/window share the same redacted payload without re-scanning.
    // `task.stream` payloads are already redacted in `step-executor.ts`.
    const safePayload = channel === 'task.stream' ? payload : redact(payload);
    for (const listener of this.listeners) {
      try { listener(channel, safePayload); } catch { /* a listener must never fail a step */ }
    }
    const target = this.getWebContents();
    if (target === null || target.isDestroyed()) {
      return;
    }
    try {
      this.router.emitPreRedacted(target, channel, safePayload);
    } catch {
      // A failed transport must never fail a step; drop the emit.
    }
  }
}
