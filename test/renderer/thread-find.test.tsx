// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyThreadHighlights,
  clearThreadHighlights,
  FIND_HIGHLIGHT_ALL,
  FIND_HIGHLIGHT_CURRENT,
  findThreadMatches,
} from '../../src/renderer/lib/thread-find';

class FakeHighlight {
  ranges: AbstractRange[];
  constructor(...ranges: AbstractRange[]) {
    this.ranges = ranges;
  }
}

describe('thread-find highlighting', () => {
  let registry: Map<string, FakeHighlight>;

  beforeEach(() => {
    registry = new Map();
    Object.defineProperty(globalThis, 'Highlight', { value: FakeHighlight, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'CSS', { value: { highlights: registry }, configurable: true, writable: true });
  });

  afterEach(() => {
    clearThreadHighlights();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('finds every case-insensitive occurrence including phrases split across inline elements', () => {
    document.body.innerHTML = `
      <div data-area="conversation">
        <section data-turn="t1">
          <p>Fix the <strong>search</strong> function in work threads.</p>
          <p>Another <code>SEARCH</code> match and a split <em>sea</em><code>rch</code> word.</p>
          <p class="hidden">hidden search should be ignored</p>
        </section>
        <section data-turn="t2">
          <p>Paragraph ending with sea</p>
          <p>rch across blocks should not match.</p>
        </section>
      </div>
    `;
    const container = document.querySelector<HTMLElement>('[data-area="conversation"]')!;
    const matches = findThreadMatches(container, 'search');
    expect(matches).toHaveLength(3);
    expect(matches.map((m) => m.range.toString().toLowerCase())).toEqual(['search', 'search', 'search']);
  });

  it('applies separate CSS highlights for active vs other occurrences and clears them cleanly', () => {
    document.body.innerHTML = `
      <div data-area="conversation">
        <section data-turn="t1">
          <p>alpha beta alpha gamma alpha</p>
        </section>
      </div>
    `;
    const container = document.querySelector<HTMLElement>('[data-area="conversation"]')!;
    const matches = findThreadMatches(container, 'alpha');
    expect(matches).toHaveLength(3);

    applyThreadHighlights(matches, 1);
    expect(registry.get(FIND_HIGHLIGHT_CURRENT)?.ranges).toEqual([matches[1]!.range]);
    expect(registry.get(FIND_HIGHLIGHT_ALL)?.ranges).toEqual([matches[0]!.range, matches[2]!.range]);

    clearThreadHighlights();
    expect(registry.has(FIND_HIGHLIGHT_CURRENT)).toBe(false);
    expect(registry.has(FIND_HIGHLIGHT_ALL)).toBe(false);
  });
});
