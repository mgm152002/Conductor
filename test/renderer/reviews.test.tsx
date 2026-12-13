// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PullRequestRecord } from '@shared/github-contract';
import Reviews, { sortReviewPrs } from '../../src/renderer/components/desk/Reviews';
import { useWorkspaceStore } from '../../src/renderer/stores';

function pr(overrides: Partial<PullRequestRecord> & Pick<PullRequestRecord, 'number' | 'title' | 'state'>): PullRequestRecord {
  return {
    id: `pr-${overrides.number}`,
    workspaceId: 'ws-1',
    threadKey: '',
    url: `https://github.com/acme/repo/pull/${overrides.number}`,
    branch: `branch-${overrides.number}`,
    threadTitle: overrides.title,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

describe('Reviews tab', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.localStorage?.clear?.();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useWorkspaceStore.setState({
      workspaces: [
        { id: 'ws-1', name: 'Conductor', rootPath: '/tmp/conductor', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { id: 'ws-2', name: 'Other', rootPath: '/tmp/other', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('orders current-project open PRs above merged/closed PRs and newest first', () => {
    const mergedNewer = pr({ number: 37, title: 'Old merged PR', state: 'merged', updatedAt: '2026-12-13T12:00:00.000Z' });
    const openOlder = pr({ number: 36, title: 'Older open PR', state: 'open', updatedAt: '2026-12-12T10:00:00.000Z' });
    const openLatest = pr({ number: 38, title: 'Latest open PR', state: 'open', updatedAt: '2026-12-13T13:00:00.000Z' });
    const otherOpen = pr({ number: 99, workspaceId: 'ws-2', title: 'Other project PR', state: 'open', updatedAt: '2026-12-13T14:00:00.000Z' });

    const sorted = sortReviewPrs([mergedNewer, otherOpen, openOlder, openLatest], 'ws-1');
    expect(sorted.map((item) => item.number)).toEqual([38, 36, 37, 99]);
  });

  it('syncs latest open PRs via refreshPrs on mount, tab reactivation, and manual refresh', async () => {
    const cachedPr = pr({ number: 37, title: 'Merged PR #37', state: 'merged', updatedAt: '2026-12-12T09:00:00.000Z' });
    const latestOpenPr = pr({ number: 38, title: 'Fix work thread search & reviews', state: 'open', updatedAt: '2026-12-13T13:50:00.000Z' });
    const newerOpenPr = pr({ number: 39, title: 'Brand new open PR #39', state: 'open', updatedAt: '2026-12-13T14:10:00.000Z' });

    const listPrs = vi.fn(async (wsId: string) => (wsId === 'ws-1' ? [cachedPr] : []));
    const refreshPrs = vi.fn(async (wsId: string) => {
      if (wsId === 'ws-2') throw new Error('GitHub not connected');
      return refreshPrs.mock.calls.filter(([id]) => id === 'ws-1').length >= 2
        ? [newerOpenPr, latestOpenPr, cachedPr]
        : [latestOpenPr, cachedPr];
    });
    const stacks = vi.fn(async () => []);

    (window as unknown as { conductor: unknown }).conductor = {
      github: { listPrs, refreshPrs, stacks },
    };

    const review = vi.fn();
    await act(async () => {
      root.render(<Reviews workspaceId="ws-1" active review={review} />);
    });
    await flush();

    expect(container.textContent).toContain('Fix work thread search & reviews');
    expect(refreshPrs).toHaveBeenCalledWith('ws-1');

    // Switching away and back to Reviews syncs newly opened PRs automatically.
    await act(async () => {
      root.render(<Reviews workspaceId="ws-1" active={false} review={review} />);
    });
    await act(async () => {
      root.render(<Reviews workspaceId="ws-1" active review={review} />);
    });
    await flush();

    expect(container.textContent).toContain('Brand new open PR #39');

    // Clicking Refresh triggers another refreshPrs sync.
    const callsBefore = refreshPrs.mock.calls.length;
    const refreshButton = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh reviews"]');
    expect(refreshButton).not.toBeNull();
    await act(async () => {
      refreshButton!.click();
    });
    await flush();
    expect(refreshPrs.mock.calls.length).toBeGreaterThan(callsBefore);
  });
});
