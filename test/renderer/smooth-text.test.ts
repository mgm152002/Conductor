import { describe, expect, it } from 'vitest';
import { nextRevealLength } from '../../src/renderer/hooks/useSmoothText';

describe('nextRevealLength', () => {
  it('reveals at least one character per frame and never overshoots', () => {
    expect(nextRevealLength(0, 10, 1)).toBe(1);
    expect(nextRevealLength(9, 10, 1000)).toBe(10);
    expect(nextRevealLength(10, 10, 16)).toBe(10);
  });
  it('speeds up for a large backlog so a burst clears in about 250 ms', () => {
    let shown = 0;
    for (let t = 0; t < 16; t += 1) shown = nextRevealLength(shown, 2000, 16);
    expect(shown).toBeGreaterThan(1000);
  });
});
