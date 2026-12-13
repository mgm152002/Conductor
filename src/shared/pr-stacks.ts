// Stacked pull requests: PR B is stacked on PR A when B's base branch is A's
// head branch. A stack is a chain from a bottom PR (whose base is not the
// head of another open PR) up to a top PR. When two PRs share a parent the
// stack forks; each bottom-to-top path is reported as its own stack, so a
// shared lower layer can appear in several stacks.

export interface StackablePr {
  number: number;
  title: string;
  url: string;
  head: string;
  base: string;
  headSha?: string;
}

export interface PrStack<T extends StackablePr = StackablePr> {
  /** Bottom (targets a non-PR branch, e.g. `main`) first, top last. */
  layers: T[];
  /** Branch the bottom layer targets. */
  base: string;
}

/** Stacks of two or more PRs among `prs` (open PRs of one repository). */
export function detectStacks<T extends StackablePr>(prs: readonly T[]): PrStack<T>[] {
  // Several PRs from one head branch cannot be told apart; the lowest number wins.
  const byHead = new Map<string, T>();
  for (const pr of [...prs].sort((a, b) => a.number - b.number)) if (!byHead.has(pr.head)) byHead.set(pr.head, pr);
  const children = new Map<number, T[]>();
  for (const pr of byHead.values()) {
    const parent = byHead.get(pr.base);
    if (parent === undefined || parent.number === pr.number) continue;
    children.set(parent.number, [...(children.get(parent.number) ?? []), pr].sort((a, b) => a.number - b.number));
  }
  const isChild = new Set([...children.values()].flat().map((pr) => pr.number));
  const stacks: PrStack<T>[] = [];
  const walk = (path: T[]): void => {
    const top = path[path.length - 1]!;
    const next = (children.get(top.number) ?? []).filter((c) => !path.includes(c)); // guards cycles
    if (next.length === 0) {
      if (path.length > 1) stacks.push({ layers: path, base: path[0]!.base });
      return;
    }
    for (const child of next) walk([...path, child]);
  };
  for (const pr of [...byHead.values()].sort((a, b) => a.number - b.number)) if (!isChild.has(pr.number)) walk([pr]);
  return stacks;
}
