import type { WebContents } from 'electron';
import {
  MINI_APPS_SCHEMAS,
  type MiniAppChangedEvent,
} from '@shared/mini-apps';
import type { MiniAppRunner } from '../mini-apps/mini-app-runner';
import type { MiniAppService } from '../mini-apps/mini-app-service';
import type { IpcRouter } from './router';

export function registerMiniAppHandlers(
  router: IpcRouter,
  service: MiniAppService,
  runner: MiniAppRunner,
): void {
  router.handle('miniApps.list', MINI_APPS_SCHEMAS['miniApps.list'], () => service.list());

  router.handle('miniApps.get', MINI_APPS_SCHEMAS['miniApps.get'], (_event, { id }) => service.get(id));

  router.handle('miniApps.create', MINI_APPS_SCHEMAS['miniApps.create'], (_event, input) => service.create({
    name: input.name,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.template !== undefined ? { template: input.template } : {}),
    ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    ...(input.files !== undefined ? { files: input.files } : {}),
    ...(input.data !== undefined ? { data: input.data } : {}),
  }));

  router.handle('miniApps.updateMeta', MINI_APPS_SCHEMAS['miniApps.updateMeta'], (_event, input) => service.updateMeta({
    id: input.id,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
  }));

  router.handle('miniApps.updateFiles', MINI_APPS_SCHEMAS['miniApps.updateFiles'], (_event, input) => service.updateFiles({
    id: input.id,
    ...(input.files !== undefined ? { files: input.files } : {}),
    ...(input.deletePaths !== undefined ? { deletePaths: input.deletePaths } : {}),
  }));

  router.handle('miniApps.updateData', MINI_APPS_SCHEMAS['miniApps.updateData'], (_event, input) => service.updateData({
    id: input.id,
    mode: input.mode,
    data: input.data,
  }));

  router.handle('miniApps.delete', MINI_APPS_SCHEMAS['miniApps.delete'], (_event, { id }) => service.delete(id));

  router.handle('miniApps.screenshot', MINI_APPS_SCHEMAS['miniApps.screenshot'], async (_event, input) => {
    const app = service.get(input.id);
    return runner.screenshot({
      appId: app.id,
      url: app.url,
      screenshotsDir: service.screenshotsDir(app.id),
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
      ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
    });
  });

  router.handle('miniApps.interact', MINI_APPS_SCHEMAS['miniApps.interact'], async (_event, input) => {
    const app = service.get(input.id);
    return runner.interact({
      appId: app.id,
      url: app.url,
      screenshotsDir: service.screenshotsDir(app.id),
      actions: input.actions,
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
      ...(input.screenshot !== undefined ? { screenshot: input.screenshot } : {}),
    });
  });
}

export class IpcMiniAppEventEmitter {
  private getWebContents: () => WebContents | null = () => null;

  constructor(private readonly router: IpcRouter) {}

  setWebContentsResolver(resolver: () => WebContents | null): void {
    this.getWebContents = resolver;
  }

  emit(event: MiniAppChangedEvent): void {
    try {
      const target = this.getWebContents();
      if (target && !target.isDestroyed()) this.router.emit(target, 'mini-apps.changed', event);
    } catch { /* A closed renderer cannot fail a mini-app mutation. */ }
  }
}
