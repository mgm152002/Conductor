import { describe, expect, it } from 'vitest';
import { detectStacks, type StackablePr } from '../../src/shared/pr-stacks';

const pr = (number: number, head: string, base: string): StackablePr => ({ number, head, base, title: `#${number}`, url: `https://github.com/a/b/pull/${number}` });
const numbers = (prs: readonly StackablePr[]) => detectStacks(prs).map((s) => s.layers.map((l) => l.number));

describe('detectStacks', () => {
  it('orders a stack bottom-up regardless of input order', () => {
    const stacks = detectStacks([pr(3, 'c', 'b'), pr(1, 'a', 'main'), pr(2, 'b', 'a')]);
    expect(stacks).toHaveLength(1);
    expect(stacks[0]!.base).toBe('main');
    expect(stacks[0]!.layers.map((l) => l.number)).toEqual([1, 2, 3]);
  });

  it('ignores PRs that are not stacked', () => {
    expect(numbers([pr(1, 'a', 'main'), pr(2, 'b', 'main'), pr(3, 'c', 'develop')])).toEqual([]);
  });

  it('reports each path of a forked stack', () => {
    expect(numbers([pr(1, 'a', 'main'), pr(2, 'b', 'a'), pr(3, 'c', 'a'), pr(4, 'd', 'c')])).toEqual([[1, 2], [1, 3, 4]]);
  });

  it('finds independent stacks and a stack whose bottom targets a non-default branch', () => {
    expect(numbers([pr(5, 'x', 'release'), pr(6, 'y', 'x'), pr(1, 'a', 'main'), pr(2, 'b', 'a')])).toEqual([[1, 2], [5, 6]]);
  });

  it('survives cycles and self-references', () => {
    expect(numbers([pr(1, 'a', 'b'), pr(2, 'b', 'a')])).toEqual([]);
    expect(numbers([pr(1, 'a', 'a'), pr(2, 'b', 'a')])).toEqual([[1, 2]]);
  });

  it('uses the lowest-numbered PR when two share a head branch', () => {
    expect(numbers([pr(9, 'a', 'main'), pr(4, 'a', 'main'), pr(5, 'b', 'a')])).toEqual([[4, 5]]);
  });
});
