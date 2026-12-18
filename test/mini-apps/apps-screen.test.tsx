// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppsScreen } from '../../src/renderer/screens/AppsScreen';
import {
  useMiniAppsStore,
  type MiniAppChangedEvent,
  type MiniAppDetail,
  type MiniAppsBridge,
} from '../../src/renderer/stores/mini-apps-store';
import { useUiStore } from '../../src/renderer/stores/ui-store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeJobTrackerDetail(): MiniAppDetail {
  const now = new Date().toISOString();
  return {
    id: 'app-job-1',
    name: 'Job Tracker',
    description: 'Track roles, stages, salaries & interviews — synced live with agents.',
    icon: 'briefcase',
    template: 'job-tracker',
    workspaceId: null,
    url: 'http://127.0.0.1:43123/apps/app-job-1/index.html',
    createdAt: now,
    updatedAt: now,
    files: [
      { path: 'index.html', content: '<!doctype html><html><body><h1>Job Tracker</h1></body></html>' },
      { path: 'styles.css', content: 'body { font-family: system-ui; }' },
      { path: 'app.js', content: 'console.log("ready");' },
    ],
    data: {
      jobs: [{ company: 'Acme', role: 'Staff Engineer', stage: 'Interview' }],
    },
  };
}

let container: HTMLElement | null = null;
let sidebarHost: HTMLElement | null = null;
let root: Root | null = null;
let eventListeners: Array<(payload: unknown) => void> = [];
let mockMiniApps: MiniAppsBridge;

function buttonByText(el: HTMLElement, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!found) {
    throw new Error(`Button containing "${text}" not found`);
  }
  return found;
}

async function mountScreen(): Promise<HTMLElement> {
  container = document.createElement('div');
  sidebarHost = document.createElement('div');
  document.body.append(sidebarHost, container);
  useUiStore.getState().setSidebarSlot(sidebarHost);

  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(MemoryRouter, null, createElement(AppsScreen)));
  });
  return container;
}

beforeEach(() => {
  eventListeners = [];
  useMiniAppsStore.setState({
    apps: [],
    selectedId: null,
    detail: null,
    loading: false,
    error: null,
    reloadNonce: 0,
  });

  const createdDetail = makeJobTrackerDetail();
  mockMiniApps = {
    list: vi.fn(async () => []),
    get: vi.fn(async () => createdDetail),
    create: vi.fn(async () => createdDetail),
    updateMeta: vi.fn(async () => createdDetail),
    updateFiles: vi.fn(async (input) => ({
      ...createdDetail,
      files: input.files ? [...input.files] : createdDetail.files,
    })),
    updateData: vi.fn(async (input) => input.data),
    delete: vi.fn(async (input) => ({ deleted: true, id: input.id })),
    screenshot: vi.fn(async () => ({
      appId: createdDetail.id,
      url: createdDetail.url,
      title: createdDetail.name,
      screenshotPath: '/tmp/job-tracker.png',
      screenshotDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      width: 1280,
      height: 800,
      consoleErrors: [],
    })),
    interact: vi.fn(async () => ({
      appId: createdDetail.id,
      url: createdDetail.url,
      title: createdDetail.name,
      domText: 'Job Tracker',
      consoleErrors: [],
      actionResults: [],
    })),
  };

  Object.defineProperty(window, 'conductor', {
    configurable: true,
    writable: true,
    value: {
      miniApps: mockMiniApps,
      on: vi.fn((channel: string, listener: (payload: unknown) => void) => {
        if (channel === 'mini-apps.changed') {
          eventListeners.push(listener);
        }
        return () => {
          eventListeners = eventListeners.filter((l) => l !== listener);
        };
      }),
      task: {
        create: vi.fn(async (input: { objective: string; workspaceId?: string }) => ({
          id: 'task-1',
          workspaceId: input.workspaceId ?? '00000000-0000-4000-8000-0000a6e17001',
        })),
      },
      workspace: {
        select: vi.fn(async () => undefined),
      },
    },
  });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  useUiStore.getState().setSidebarSlot(null);
  container?.remove();
  container = null;
  sidebarHost?.remove();
  sidebarHost = null;
});

describe('AppsScreen', () => {
  it('renders the gallery with all 3 starter templates and portals the sidebar list', async () => {
    const el = await mountScreen();

    expect(mockMiniApps.list).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('Mini apps');
    expect(el.textContent).toContain('Build with an agent');
    expect(el.textContent).toContain('Job Tracker');
    expect(el.textContent).toContain('Analytics Dashboard');
    expect(el.textContent).toContain('Blank Canvas');

    expect(sidebarHost?.textContent).toContain('Mini apps');
  });

  it('creates a Job Tracker app, selects it, and renders the Preview iframe', async () => {
    const el = await mountScreen();

    await act(async () => {
      buttonByText(el, 'Job Tracker').click();
    });

    expect(mockMiniApps.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Job Tracker',
        template: 'job-tracker',
      }),
    );

    const iframe = el.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('src')).toBe('http://127.0.0.1:43123/apps/app-job-1/index.html');
    expect(iframe?.getAttribute('title')).toBe('Job Tracker');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms allow-modals');

    // Sidebar reflects the newly created app.
    expect(sidebarHost?.textContent).toContain('Job Tracker');
  });

  it('switches cleanly between Data and Code tabs and handles JSON editing', async () => {
    const el = await mountScreen();

    await act(async () => {
      buttonByText(el, 'Job Tracker').click();
    });

    // Switch to Data tab
    await act(async () => {
      buttonByText(el, 'Data').click();
    });

    const textarea = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="App JSON data"]');
    expect(textarea).not.toBeNull();
    expect(textarea?.value).toContain('Staff Engineer');

    // Switch to Code tab
    await act(async () => {
      buttonByText(el, 'Code').click();
    });

    expect(el.textContent).toContain('index.html');
    expect(el.textContent).toContain('styles.css');
    expect(el.textContent).toContain('app.js');
    expect(el.querySelector('.cm-editor')).not.toBeNull();
  });

  it('bumps reloadNonce when files_updated arrives over mini-apps.changed', async () => {
    const el = await mountScreen();
    await act(async () => { buttonByText(el, 'Job Tracker').click(); });
    const initialNonce = useMiniAppsStore.getState().reloadNonce;

    await act(async () => {
      for (const listener of eventListeners) listener({ kind: 'files_updated', appId: 'another-app' });
    });
    expect(useMiniAppsStore.getState().reloadNonce).toBe(initialNonce);

    await act(async () => {
      const event: MiniAppChangedEvent = { kind: 'files_updated', appId: 'app-job-1' };
      for (const listener of eventListeners) listener(event);
    });

    expect(useMiniAppsStore.getState().reloadNonce).toBe(initialNonce + 1);
  });
});
